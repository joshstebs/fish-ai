// Durable Object quota accounting core for FishAI (Cloudflare branch).
//
// Provenance: adapted from Freebuff's SportsEdge PR #65 durable quota
// architecture (one Durable Object per provider account, authoritative
// limits held by the object, atomic serialized reservations, idempotent
// request ids, bounded storage, fail-closed corrupt-state handling).
// Re-implemented here for FishAI's Gemini accounts; no SportsEdge code is
// copied and there is no runtime dependency on the SportsEdge service.
//
// Why a Durable Object solves what the in-memory store cannot: every
// FishAI instance, isolate and region resolves the SAME account identity
// to the SAME object (idFromName(accountId)). The object is
// single-threaded and its storage write is awaited before the decision is
// returned, so the per-account budget is genuinely authoritative across
// instances, not per-process.
//
// This module is deliberately dependency-free and storage-agnostic: it
// runs against a minimal async key-value adapter with the same shape as
// Durable Object storage (get/put), so the accounting logic is unit
// tested in plain Node with an in-memory shim (quotaCore.test.ts). The DO
// class in quotaObject.ts is a thin shell over this core.
//
// The semantics mirror server/utils/providerQuota.ts (same reservation
// decision, replay tombstones tied to the accounting day, corrupt state
// fails closed, bounded replay/seen storage). The day is computed by the
// object from its own clock, never taken from the caller: a caller that
// could choose the day could reset its own budget.

export interface QuotaCoreLimits {
  /** Max provider requests per UTC day for this account. null = explicitly unlimited. */
  dailyRequests: number | null;
}

export interface QuotaCoreResult {
  allowed: boolean;
  code?: 'quota_exhausted' | 'guard_blocked';
  degraded?: boolean;
  replayed?: boolean;
  message?: string;
  day: string;
  requests: number;
  remainingRequests: number | null;
}

export interface QuotaStorageAdapter {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

interface StoredState {
  usage: { day: string; requests: number } | null;
  cooldownUntil: number;
  replay: [string, { result: QuotaCoreResult; day: string }][];
  seen: [string, string][];
}

const STATE_KEY = 'fishai-quota-account-v1';
const REPLAY_CACHE_MAX = 200;
const SEEN_IDS_MAX = 10_000;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const isIsoDay = (v: unknown): v is string =>
  typeof v === 'string' && ISO_DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function validateLimits(limits: QuotaCoreLimits): void {
  const v = limits.dailyRequests;
  if (v === null) return;
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v) || v <= 0) {
    throw new Error(`invalid dailyRequests limit: ${String(v)}`);
  }
}

function validateStoredState(raw: unknown): StoredState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('stored quota state is not an object');
  }
  const s = raw as Partial<StoredState>;
  if (s.usage !== null && s.usage !== undefined) {
    if (typeof s.usage !== 'object' || Array.isArray(s.usage)) throw new Error('stored usage is not an object');
    if (!isIsoDay(s.usage.day)) throw new Error('stored usage day is invalid');
    if (typeof s.usage.requests !== 'number' || !Number.isInteger(s.usage.requests) || s.usage.requests < 0) {
      throw new Error('stored usage count is invalid');
    }
  }
  if (typeof s.cooldownUntil !== 'number' || !Number.isFinite(s.cooldownUntil) || s.cooldownUntil < 0) {
    throw new Error('stored cooldown is invalid');
  }
  if (!Array.isArray(s.replay) || !Array.isArray(s.seen)) throw new Error('stored replay state is invalid');
  return {
    usage: s.usage ?? null,
    cooldownUntil: s.cooldownUntil,
    replay: s.replay as StoredState['replay'],
    seen: s.seen as StoredState['seen'],
  };
}

const emptyState = (): StoredState => ({ usage: null, cooldownUntil: 0, replay: [], seen: [] });

/**
 * One provider account's quota, backed by durable storage. Method calls
 * are serialized on an internal chain (and, in production, by the Durable
 * Object's own single-threaded execution), so check-and-charge is atomic.
 */
export class QuotaAccountCore {
  private chain: Promise<unknown> = Promise.resolve();
  private loaded: StoredState | null = null;
  private loadError: string | null = null;

  constructor(
    private storage: QuotaStorageAdapter,
    private limits: QuotaCoreLimits,
    private cooldownMs: number,
  ) {
    validateLimits(limits);
  }

  private async load(): Promise<StoredState> {
    if (this.loaded) return this.loaded;
    const raw = await this.storage.get(STATE_KEY);
    if (raw === undefined || raw === null) {
      this.loaded = emptyState();
      return this.loaded;
    }
    try {
      this.loaded = validateStoredState(raw);
    } catch (error) {
      // Corrupt durable state fails closed and is never overwritten: the
      // object refuses to spend until an operator inspects it.
      this.loadError = (error as Error).message;
      this.loaded = emptyState();
    }
    return this.loaded;
  }

  private blocked(now: number, message: string): QuotaCoreResult {
    return {
      allowed: false,
      code: 'guard_blocked',
      degraded: true,
      message,
      day: utcDay(now),
      requests: 0,
      remainingRequests: null,
    };
  }

  reserve(requestId: string, now: number): Promise<QuotaCoreResult> {
    const run = async (): Promise<QuotaCoreResult> => {
      try {
        const state = await this.load();
        if (this.loadError) return this.blocked(now, `stored quota state is corrupt, refusing (${this.loadError})`);
        const day = utcDay(now);
        const replay = new Map(state.replay);
        const seen = new Map(state.seen);
        for (const [id, d] of seen) if (d !== day) seen.delete(id);
        for (const [id, e] of replay) if (e.day !== day) replay.delete(id);
        if (state.cooldownUntil > now) {
          return { allowed: false, code: 'guard_blocked', message: 'provider quota cooldown is open for this account', day, requests: state.usage?.requests ?? 0, remainingRequests: null };
        }
        const prior = replay.get(requestId);
        if (prior) return { ...prior.result, replayed: true };
        if (seen.has(requestId)) {
          return this.blocked(now, 'replay of an already-charged request id (cached decision evicted), refusing to reserve twice');
        }
        if (seen.size >= SEEN_IDS_MAX) return this.blocked(now, 'request-id tombstone store is full for this window, refusing');
        const current = state.usage && state.usage.day === day ? state.usage.requests : 0;
        if (this.limits.dailyRequests !== null && current + 1 > this.limits.dailyRequests) {
          const result: QuotaCoreResult = {
            allowed: false,
            code: 'quota_exhausted',
            message: `daily request budget exhausted (${current}/${this.limits.dailyRequests})`,
            day,
            requests: current,
            remainingRequests: Math.max(0, this.limits.dailyRequests - current),
          };
          seen.set(requestId, day);
          replay.set(requestId, { result, day });
          state.seen = [...seen.entries()];
          state.replay = [...replay.entries()].slice(-REPLAY_CACHE_MAX);
          await this.storage.put(STATE_KEY, state);
          return result;
        }
        const next = current + 1;
        const result: QuotaCoreResult = {
          allowed: true,
          day,
          requests: next,
          remainingRequests: this.limits.dailyRequests === null ? null : Math.max(0, this.limits.dailyRequests - next),
        };
        state.usage = { day, requests: next };
        seen.set(requestId, day);
        replay.set(requestId, { result, day });
        state.seen = [...seen.entries()];
        state.replay = [...replay.entries()].slice(-REPLAY_CACHE_MAX);
        await this.storage.put(STATE_KEY, state);
        return result;
      } catch (error) {
        return this.blocked(now, `quota store failed, refusing (${(error as Error).message})`);
      }
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }

  async recordQuotaFailure(now: number): Promise<void> {
    const run = async () => {
      const state = await this.load();
      if (this.loadError) return;
      state.cooldownUntil = now + this.cooldownMs;
      await this.storage.put(STATE_KEY, state);
    };
    const done = this.chain.then(run, run);
    this.chain = done.catch(() => undefined);
    await done;
  }

  /** Current charged count for the given instant's day (tests/ops). */
  async usageRequests(now: number): Promise<number> {
    const state = await this.load();
    if (this.loadError) return -1;
    return state.usage && state.usage.day === utcDay(now) ? state.usage.requests : 0;
  }
}
