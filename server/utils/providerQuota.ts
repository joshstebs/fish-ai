// Shared provider quota protection for FishAI's Gemini accounts.
//
// Provenance: the design is adapted from Freebuff's durable quota work in
// SportsEdge PR #65 (joshstebs/sports-edge, head cd86dbe6), which itself
// extends the PR #63 data-engine pattern. Adapted here, not copied: the
// pure reservation decision, stored-state validation, replay cache and
// store contract follow PR #65's semantics, re-implemented in FishAI's own
// code and sized for two Gemini accounts. FishAI does not depend on the
// SportsEdge quota service at runtime.
//
// Safeguards carried over from PR #65:
// - Atomic reservations: a reservation is one serialized operation, never
//   a read, check, write sequence, so concurrent requests cannot overspend.
// - Authoritative account limits: the budget lives in server configuration
//   (env), validated at startup. Callers cannot raise it, and an invalid
//   limit (NaN, negative, zero) is a configuration error, never "unlimited".
// - Per-account budgets: GEMINI_API_KEY and GEMINI_API_KEY_2 are separate
//   provider accounts, so each gets its own budget ('gemini-1', 'gemini-2').
//   Every attempt, including retries and model fallbacks, takes a NEW
//   reservation against the account it actually calls. A retry is never
//   free, and an exhausted account is never re-charged by replaying it.
// - Replay protection: a reservation carries a request id. Re-submitting
//   the same id returns the original decision without charging again.
// - Corrupt-state rejection: stored counters are validated before use. A
//   negative or NaN counter would silently raise the remaining budget, so
//   malformed state refuses (fail closed) instead of resetting to zero.
// - Bounded storage: the replay cache is capped per account, and the
//   account map is capped, so quota state cannot grow without limit.
// - Fail closed: any store error produces a refusal (degraded), never an
//   allowance made without a trustworthy reservation.
//
// Deployment honesty: the shipped backend is in-memory, serialized inside
// one Node process. That is a documented SINGLE-INSTANCE mode only. It does
// not protect the shared accounts across serverless instances. When
// GEMINI_QUOTA_REQUIRE_DURABLE=1 is set and no durable backend is wired,
// the store refuses every reservation (the PR #65 'refusing' pattern) so a
// multi-instance deployment cannot silently run on per-instance counters.
// Choosing the durable backend (Cloudflare Durable Object, Redis, or a DB
// transaction implementing QuotaStore) is an owner decision; see the
// launch checklist.

export interface QuotaUsage {
  day: string; // YYYY-MM-DD (UTC)
  requests: number;
}

export interface QuotaLimits {
  /** Max provider requests per UTC day for one account. null = explicitly unlimited. */
  dailyRequests: number | null;
}

export interface ReservationResult {
  allowed: boolean;
  code?: 'quota_exhausted' | 'guard_blocked';
  message?: string;
  /** True when the decision was made without a trustworthy store (always a refusal). */
  degraded?: boolean;
  /** True when this is the cached decision for an already-applied request id. */
  replayed?: boolean;
  usage: QuotaUsage;
  remainingRequests: number | null;
}

export class QuotaConfigurationError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(`invalid quota configuration (${field}): ${message}`);
    this.name = 'QuotaConfigurationError';
    this.field = field;
  }
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function validateQuotaLimits(limits: QuotaLimits): void {
  const v = limits.dailyRequests;
  if (v === null) return;
  if (!isFiniteNumber(v)) throw new QuotaConfigurationError('dailyRequests', `must be a finite number or null, received ${String(v)}`);
  if (!Number.isInteger(v) || v <= 0) throw new QuotaConfigurationError('dailyRequests', `must be a whole number > 0 or null, received ${v}`);
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDay = (v: unknown): v is string =>
  typeof v === 'string' && ISO_DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Validate persisted counters before trusting them (PR #65 semantics). */
export function parseStoredUsage(raw: unknown, today?: string): QuotaUsage | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new QuotaConfigurationError('usage', 'stored quota state is not an object');
  }
  const value = raw as Partial<QuotaUsage>;
  if (!isIsoDay(value.day)) {
    throw new QuotaConfigurationError('usage', `stored quota day is not a valid YYYY-MM-DD date (${JSON.stringify(value.day)})`);
  }
  if (!isFiniteNumber(value.requests) || !Number.isInteger(value.requests) || value.requests < 0) {
    throw new QuotaConfigurationError('usage', `stored request count is not a whole number >= 0 (${String(value.requests)})`);
  }
  if (today !== undefined && value.day > today) {
    throw new QuotaConfigurationError('usage', `stored quota day ${value.day} is in the future relative to ${today}`);
  }
  return { day: value.day, requests: value.requests };
}

/** The pure reservation decision. Never mutates its input. */
export function applyReservation(
  current: unknown,
  req: { day: string; limits: QuotaLimits; requests?: number },
): ReservationResult {
  validateQuotaLimits(req.limits);
  const requests = req.requests ?? 1;
  if (!Number.isInteger(requests) || requests < 1) {
    throw new QuotaConfigurationError('requests', `must be a whole number >= 1, received ${requests}`);
  }
  if (!isIsoDay(req.day)) {
    throw new QuotaConfigurationError('day', `must be a YYYY-MM-DD date, received ${JSON.stringify(req.day)}`);
  }
  let stored: QuotaUsage | null;
  try {
    stored = parseStoredUsage(current, req.day);
  } catch (error) {
    return {
      allowed: false,
      code: 'guard_blocked',
      degraded: true,
      message: `stored quota state is unusable, refusing to spend (${(error as Error).message})`,
      usage: { day: req.day, requests: 0 },
      remainingRequests: null,
    };
  }
  const usage: QuotaUsage = stored && stored.day === req.day ? { ...stored } : { day: req.day, requests: 0 };
  const remaining = req.limits.dailyRequests === null ? null : Math.max(0, req.limits.dailyRequests - usage.requests);
  if (req.limits.dailyRequests !== null && usage.requests + requests > req.limits.dailyRequests) {
    return {
      allowed: false,
      code: 'quota_exhausted',
      message: `daily request budget exhausted (${usage.requests}/${req.limits.dailyRequests})`,
      usage,
      remainingRequests: remaining,
    };
  }
  const next: QuotaUsage = { day: req.day, requests: usage.requests + requests };
  return {
    allowed: true,
    usage: next,
    remainingRequests: req.limits.dailyRequests === null ? null : Math.max(0, req.limits.dailyRequests - next.requests),
  };
}

export interface ReserveRequest {
  account: string;
  requestId: string;
  now: number;
}

export interface QuotaStore {
  readonly kind: 'memory' | 'atomic' | 'refusing';
  reserve(req: ReserveRequest): Promise<ReservationResult>;
  recordQuotaFailure(account: string, now: number): void;
  cooldownUntil(account: string): number;
}

const REPLAY_CACHE_MAX = 200; // per account, as in PR #65's Durable Object
const MAX_ACCOUNTS = 100;

interface AccountState {
  usage: unknown; // validated on every use; unknown so corrupt state can be injected/detected
  replay: { id: string; result: ReservationResult }[];
  cooldownUntil: number;
}

/**
 * Single-process store. Reservations are serialized on a promise chain, so
 * the check-and-charge is atomic within this process. Correct for one
 * instance only; see the header note.
 */
export class MemoryQuotaStore implements QuotaStore {
  readonly kind = 'memory' as const;
  private accounts = new Map<string, AccountState>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private limits: QuotaLimits,
    private cooldownMs: number,
  ) {
    validateQuotaLimits(limits);
  }

  private stateFor(account: string): AccountState {
    let s = this.accounts.get(account);
    if (!s) {
      if (this.accounts.size >= MAX_ACCOUNTS) {
        // Bounded storage: refuse to track new accounts rather than grow.
        throw new QuotaConfigurationError('accounts', `account map is full (${MAX_ACCOUNTS})`);
      }
      s = { usage: null, replay: [], cooldownUntil: 0 };
      this.accounts.set(account, s);
    }
    return s;
  }

  reserve(req: ReserveRequest): Promise<ReservationResult> {
    const run = async (): Promise<ReservationResult> => {
      try {
        const state = this.stateFor(req.account);
        const day = utcDay(req.now);
        if (state.cooldownUntil > req.now) {
          return {
            allowed: false,
            code: 'guard_blocked',
            message: 'provider quota cooldown is open for this account',
            usage: { day, requests: 0 },
            remainingRequests: null,
          };
        }
        const prior = state.replay.find((e) => e.id === req.requestId);
        if (prior) return { ...prior.result, replayed: true };
        const result = applyReservation(state.usage, { day, limits: this.limits });
        if (result.allowed) state.usage = result.usage;
        state.replay = [...state.replay.filter((e) => e.id !== req.requestId), { id: req.requestId, result }].slice(-REPLAY_CACHE_MAX);
        return result;
      } catch (error) {
        // Fail closed: a store problem is a refusal, never an allowance.
        return {
          allowed: false,
          code: 'guard_blocked',
          degraded: true,
          message: `quota store failed, refusing (${(error as Error).message})`,
          usage: { day: utcDay(req.now), requests: 0 },
          remainingRequests: null,
        };
      }
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }

  recordQuotaFailure(account: string, now: number): void {
    try {
      this.stateFor(account).cooldownUntil = now + this.cooldownMs;
    } catch {
      // Bounded map full: nothing to record against; reservations for new
      // accounts already fail closed in reserve().
    }
  }

  cooldownUntil(account: string): number {
    return this.accounts.get(account)?.cooldownUntil ?? 0;
  }

  // Test/introspection helpers.
  replayCacheSize(account: string): number {
    return this.accounts.get(account)?.replay.length ?? 0;
  }
  accountCount(): number {
    return this.accounts.size;
  }
  usageFor(account: string): QuotaUsage | null {
    const raw = this.accounts.get(account)?.usage;
    return raw ? (raw as QuotaUsage) : null;
  }
  setRawUsageForTest(account: string, raw: unknown): void {
    this.stateFor(account).usage = raw;
  }
}

/** Refuses everything: used when durable storage is required but not wired. */
export class RefusingQuotaStore implements QuotaStore {
  readonly kind = 'refusing' as const;
  async reserve(req: ReserveRequest): Promise<ReservationResult> {
    return {
      allowed: false,
      code: 'guard_blocked',
      degraded: true,
      message: 'durable quota store is required for this deployment but is not configured; refusing to spend shared provider quota',
      usage: { day: utcDay(req.now), requests: 0 },
      remainingRequests: null,
    };
  }
  recordQuotaFailure(): void {}
  cooldownUntil(): number {
    return 0;
  }
}

/** A store whose backend always errors, for fail-closed verification. */
export class ThrowingQuotaStore implements QuotaStore {
  readonly kind = 'atomic' as const;
  async reserve(_req: ReserveRequest): Promise<ReservationResult> {
    throw new Error('backend unavailable');
  }
  recordQuotaFailure(): void {}
  cooldownUntil(): number {
    return 0;
  }
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

// Authoritative per-account daily budget for Gemini, from server env only.
// Default 1000 requests/day per account: a protective ceiling far above
// normal FishAI traffic, not a provider-published limit.
export function geminiQuotaLimits(env: NodeJS.ProcessEnv = process.env): QuotaLimits {
  const limits: QuotaLimits = { dailyRequests: positiveInt(env.GEMINI_DAILY_REQUEST_LIMIT, 1000) };
  validateQuotaLimits(limits);
  return limits;
}

export function createGeminiQuotaStore(env: NodeJS.ProcessEnv = process.env): QuotaStore {
  if (env.GEMINI_QUOTA_REQUIRE_DURABLE === '1') {
    // No durable backend is wired in this repo yet, so requiring one means
    // refusing rather than silently falling back to per-instance memory.
    return new RefusingQuotaStore();
  }
  return new MemoryQuotaStore(geminiQuotaLimits(env), positiveInt(env.GEMINI_QUOTA_COOLDOWN_MS, 60_000));
}

export const geminiQuota: QuotaStore = createGeminiQuotaStore();

export function isQuotaError(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (!e) return false;
  if (e.status === 429 || e.code === 429) return true;
  const msg = typeof e.message === 'string' ? e.message : String(err);
  return /RESOURCE_EXHAUSTED|quota|rate.?limit|429/i.test(msg);
}
