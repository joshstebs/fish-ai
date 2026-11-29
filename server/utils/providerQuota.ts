// Shared provider quota protection for FishAI's Gemini accounts.
//
// Provenance: the design is adapted from Freebuff's durable quota work in
// SportsEdge PR #65 (joshstebs/sports-edge, head cd86dbe6), which itself
// extends the PR #63 data-engine pattern. Adapted here, not copied: the
// pure reservation decision, stored-state validation, replay cache and
// store contract follow PR #65's semantics, re-implemented in FishAI's own
// code. FishAI does not depend on the SportsEdge quota service at runtime.
//
// Safeguards carried over from PR #65:
// - Atomic reservations: a reservation is one serialized operation, never
//   a read, check, write sequence, so concurrent requests cannot overspend.
// - Authoritative account limits: the budget lives in server configuration
//   (env), validated at startup. Callers cannot raise it, and an invalid
//   limit (NaN, negative, zero) is a configuration error, never "unlimited".
// - Replay protection: a reservation carries a request id. Re-submitting
//   the same id returns the original decision without charging again. The
//   cached-decision cache is bounded, but eviction never re-opens the
//   spend: a separate bounded tombstone set remembers every request id for
//   the whole accounting window (UTC day), and a replay whose cached
//   decision was evicted is refused fail-closed instead of re-reserving.
// - Corrupt-state rejection: stored counters are validated before use. A
//   negative or NaN counter would silently raise the remaining budget, so
//   malformed state refuses (fail closed) instead of resetting to zero.
// - Bounded storage: the replay decision cache is capped per account, the
//   request-id tombstone set is capped per account, and the account map
//   is capped, so quota state cannot grow without limit.
// - Fail closed: any store error produces a refusal (degraded), never an
//   allowance made without a trustworthy reservation.
//
// Provider-account identity (correction, 2026-11-29): a budget belongs to a
// provider ACCOUNT, not to an API key slot. A key slot is just a credential;
// two keys issued for the same Google Cloud project share that project's
// quota, so keying budgets by slot would double the effective allowance and
// let a fallback key bypass an exhausted account. Accounts are therefore
// resolved explicitly:
//   GEMINI_KEY_1_ACCOUNT_ID / GEMINI_KEY_2_ACCOUNT_ID  (per-key override)
//   GEMINI_ACCOUNT_ID                                  (shared, both keys)
// When neither is set, BOTH keys fall back to ONE shared identity
// ('gemini-shared'). That fallback is deliberate: Josh's keys are issued to
// one owner and most often belong to one project, so sharing is the
// fail-safe direction (it can only under-spend a truly separate second
// account, never overspend a shared one). Operators with keys from two
// genuinely different projects set the per-key ids to get separate budgets.
// Every reservation, retry, model fallback, cooldown and quota-exhaustion
// decision keys off the resolved account identity, never the slot.
//
// Backends behind the QuotaStore interface:
// - MemoryQuotaStore: single-process, serialized in memory. SINGLE-INSTANCE
//   mode only; it does not protect shared accounts across instances.
// - FileQuotaStore: same serialized logic, persisted to a JSON file with
//   atomic temp-file-plus-rename writes. Suitable for a single host (e.g.
//   the Oracle deployment) and survives restarts. Still single-host: two
//   processes must not share one file concurrently.
// - RefusingQuotaStore: refuses everything. Used when
//   GEMINI_QUOTA_REQUIRE_DURABLE=1 is set and no durable backend is wired,
//   so a multi-instance deployment cannot silently run on per-instance
//   counters (the PR #65 'refusing' pattern). A file store configured via
//   GEMINI_QUOTA_STORE_FILE satisfies REQUIRE_DURABLE for single-host
//   deployments. The multi-instance durable backend is the Cloudflare
//   Durable Object implementation on the feat/cloudflare-compat branch.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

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

// ---------------------------------------------------------------------------
// Provider-account identity mapping
// ---------------------------------------------------------------------------

export const DEFAULT_GEMINI_ACCOUNT_ID = 'gemini-shared';
const ACCOUNT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function cleanAccountId(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const v = raw.trim();
  return ACCOUNT_ID_RE.test(v) ? v : null;
}

/**
 * Resolve the provider-account identity for a Gemini key slot (1 or 2).
 * Per-key env wins, then the shared GEMINI_ACCOUNT_ID, then the single
 * shared default. The slot itself is never used as an account identity.
 */
export function geminiAccountForSlot(slot: 1 | 2, env: NodeJS.ProcessEnv = process.env): string {
  const perKey = cleanAccountId(slot === 1 ? env.GEMINI_KEY_1_ACCOUNT_ID : env.GEMINI_KEY_2_ACCOUNT_ID);
  if (perKey) return perKey;
  const shared = cleanAccountId(env.GEMINI_ACCOUNT_ID);
  if (shared) return shared;
  return DEFAULT_GEMINI_ACCOUNT_ID;
}

/** Both slots' resolved identities, and whether they share one budget. */
export function geminiAccountIdentities(env: NodeJS.ProcessEnv = process.env): {
  slot1: string;
  slot2: string;
  shared: boolean;
} {
  const slot1 = geminiAccountForSlot(1, env);
  const slot2 = geminiAccountForSlot(2, env);
  return { slot1, slot2, shared: slot1 === slot2 };
}

// ---------------------------------------------------------------------------
// Stores
// ---------------------------------------------------------------------------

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

const REPLAY_CACHE_MAX = 200; // cached decisions per account, as in PR #65's Durable Object
const SEEN_IDS_MAX = 10_000; // request-id tombstones per account per day
const MAX_ACCOUNTS = 100;

interface ReplayEntry {
  result: ReservationResult;
  day: string;
}

interface AccountState {
  usage: unknown; // validated on every use; unknown so corrupt state can be injected/detected
  replay: Map<string, ReplayEntry>;
  seen: Map<string, string>; // request id -> accounting day it was charged in
  cooldownUntil: number;
}

function refused(req: ReserveRequest, message: string): ReservationResult {
  return {
    allowed: false,
    code: 'guard_blocked',
    degraded: true,
    message,
    usage: { day: utcDay(req.now), requests: 0 },
    remainingRequests: null,
  };
}

/**
 * Serialized reservation logic shared by the memory and file backends.
 * Reservations run on a promise chain, so check-and-charge is atomic
 * within the process. Subclasses only add persistence.
 */
abstract class SerializedQuotaStore implements QuotaStore {
  abstract readonly kind: 'memory' | 'atomic';
  protected accounts = new Map<string, AccountState>();
  private chain: Promise<unknown> = Promise.resolve();
  /** Set when persisted state could not be trusted at load: fail closed. */
  protected loadError: string | null = null;

  constructor(
    protected limits: QuotaLimits,
    protected cooldownMs: number,
  ) {
    validateQuotaLimits(limits);
  }

  protected persist(): void {}

  protected stateFor(account: string): AccountState {
    let s = this.accounts.get(account);
    if (!s) {
      if (this.accounts.size >= MAX_ACCOUNTS) {
        // Bounded storage: refuse to track new accounts rather than grow.
        throw new QuotaConfigurationError('accounts', `account map is full (${MAX_ACCOUNTS})`);
      }
      s = { usage: null, replay: new Map(), seen: new Map(), cooldownUntil: 0 };
      this.accounts.set(account, s);
    }
    return s;
  }

  reserve(req: ReserveRequest): Promise<ReservationResult> {
    const run = async (): Promise<ReservationResult> => {
      try {
        if (this.loadError) {
          return refused(req, `quota store state is corrupt, refusing to spend (${this.loadError})`);
        }
        const state = this.stateFor(req.account);
        const day = utcDay(req.now);
        // Replay records are tied to the accounting window: ids charged in
        // an earlier day can no longer double-spend (the budget they were
        // charged against has rolled over), so they are pruned here.
        for (const [id, d] of state.seen) if (d !== day) state.seen.delete(id);
        for (const [id, e] of state.replay) if (e.day !== day) state.replay.delete(id);
        if (state.cooldownUntil > req.now) {
          return {
            allowed: false,
            code: 'guard_blocked',
            message: 'provider quota cooldown is open for this account',
            usage: { day, requests: 0 },
            remainingRequests: null,
          };
        }
        const prior = state.replay.get(req.requestId);
        if (prior) return { ...prior.result, replayed: true };
        if (state.seen.has(req.requestId)) {
          // This id was already charged in this window, but its cached
          // decision was evicted. Re-reserving would double-spend, so the
          // replay is refused fail-closed; the caller may retry with a
          // fresh request id for a genuinely new request.
          return refused(req, 'replay of an already-charged request id (cached decision evicted), refusing to reserve twice');
        }
        if (state.seen.size >= SEEN_IDS_MAX) {
          return refused(req, 'request-id tombstone store is full for this account and window, refusing');
        }
        const result = applyReservation(state.usage, { day, limits: this.limits });
        if (result.allowed) state.usage = result.usage;
        state.seen.set(req.requestId, day);
        state.replay.set(req.requestId, { result, day });
        if (state.replay.size > REPLAY_CACHE_MAX) {
          // Evict the oldest cached decision only; its tombstone stays, so
          // a later replay of that id still cannot double-spend.
          const oldest = state.replay.keys().next();
          if (!oldest.done) state.replay.delete(oldest.value);
        }
        this.persist();
        return result;
      } catch (error) {
        // Fail closed: a store problem is a refusal, never an allowance.
        return refused(req, `quota store failed, refusing (${(error as Error).message})`);
      }
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }

  recordQuotaFailure(account: string, now: number): void {
    try {
      this.stateFor(account).cooldownUntil = now + this.cooldownMs;
      this.persist();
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
    return this.accounts.get(account)?.replay.size ?? 0;
  }
  seenCount(account: string): number {
    return this.accounts.get(account)?.seen.size ?? 0;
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

/** Single-process in-memory backend. Single-instance mode only. */
export class MemoryQuotaStore extends SerializedQuotaStore {
  readonly kind = 'memory' as const;
}

// ---------------------------------------------------------------------------
// File-backed backend (restart recovery, single host)
// ---------------------------------------------------------------------------

interface PersistedAccount {
  usage: unknown;
  cooldownUntil: number;
  replay: [string, ReplayEntry][];
  seen: [string, string][];
}

function validatePersistedState(raw: unknown): Map<string, AccountState> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new QuotaConfigurationError('store', 'quota store file is not an object');
  }
  const doc = raw as { version?: unknown; accounts?: unknown };
  if (doc.version !== 1) throw new QuotaConfigurationError('store', `unsupported quota store version ${String(doc.version)}`);
  if (typeof doc.accounts !== 'object' || doc.accounts === null || Array.isArray(doc.accounts)) {
    throw new QuotaConfigurationError('store', 'quota store accounts are not an object');
  }
  const accounts = new Map<string, AccountState>();
  for (const [name, value] of Object.entries(doc.accounts as Record<string, PersistedAccount>)) {
    if (accounts.size >= MAX_ACCOUNTS) throw new QuotaConfigurationError('store', 'quota store file exceeds the account cap');
    if (typeof value !== 'object' || value === null) throw new QuotaConfigurationError('store', `account ${name} is not an object`);
    // Counters are validated strictly: corrupt usage poisons the file.
    parseStoredUsage(value.usage);
    if (!isFiniteNumber(value.cooldownUntil) || value.cooldownUntil < 0) {
      throw new QuotaConfigurationError('store', `account ${name} has an invalid cooldown`);
    }
    if (!Array.isArray(value.replay) || !Array.isArray(value.seen)) {
      throw new QuotaConfigurationError('store', `account ${name} has invalid replay state`);
    }
    const replay = new Map<string, ReplayEntry>();
    for (const entry of value.replay) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'object' || entry[1] === null) continue;
      if (typeof (entry[1] as ReplayEntry).result?.allowed !== 'boolean' || !isIsoDay((entry[1] as ReplayEntry).day)) continue;
      replay.set(entry[0], entry[1] as ReplayEntry);
    }
    const seen = new Map<string, string>();
    for (const entry of value.seen) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && isIsoDay(entry[1])) seen.set(entry[0], entry[1]);
    }
    accounts.set(name, { usage: value.usage ?? null, replay, seen, cooldownUntil: value.cooldownUntil });
  }
  return accounts;
}

/**
 * File-backed backend: accounting survives a restart on a single host.
 * Writes are atomic (temp file in the same directory, then rename), so a
 * crash mid-write cannot leave a torn file. A corrupt file is rejected
 * fail-closed: every reservation is refused and the file is left untouched
 * for inspection, rather than being silently reset to a fresh budget.
 */
export class FileQuotaStore extends SerializedQuotaStore {
  readonly kind = 'atomic' as const;

  constructor(
    limits: QuotaLimits,
    cooldownMs: number,
    private filePath: string,
  ) {
    super(limits, cooldownMs);
    if (existsSync(filePath)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
        this.accounts = validatePersistedState(parsed);
      } catch (error) {
        this.loadError = (error as Error).message;
      }
    }
  }

  protected override persist(): void {
    if (this.loadError) return; // never overwrite a corrupt file we refused
    const accounts: Record<string, PersistedAccount> = {};
    for (const [name, s] of this.accounts) {
      accounts[name] = {
        usage: s.usage,
        cooldownUntil: s.cooldownUntil,
        replay: [...s.replay.entries()],
        seen: [...s.seen.entries()],
      };
    }
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify({ version: 1, accounts }), 'utf8');
    renameSync(tmp, this.filePath);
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
  const limits = geminiQuotaLimits(env);
  const cooldownMs = positiveInt(env.GEMINI_QUOTA_COOLDOWN_MS, 60_000);
  if (env.GEMINI_QUOTA_STORE_FILE) {
    // A configured file store is the durable backend for a single host; it
    // satisfies GEMINI_QUOTA_REQUIRE_DURABLE in that topology.
    return new FileQuotaStore(limits, cooldownMs, env.GEMINI_QUOTA_STORE_FILE);
  }
  if (env.GEMINI_QUOTA_REQUIRE_DURABLE === '1') {
    // No durable backend is wired, so requiring one means refusing rather
    // than silently falling back to per-instance memory.
    return new RefusingQuotaStore();
  }
  return new MemoryQuotaStore(limits, cooldownMs);
}

export const geminiQuota: QuotaStore = createGeminiQuotaStore();

export function isQuotaError(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (!e) return false;
  if (e.status === 429 || e.code === 429) return true;
  const msg = typeof e.message === 'string' ? e.message : String(err);
  return /RESOURCE_EXHAUSTED|quota|rate.?limit|429/i.test(msg);
}
