// In-memory sliding-window rate limiter (no deps).
// Guards the free AI + auth endpoints from abuse so quota survives real use.
//
// Memory bound and eviction policy (corrected 2026-11-29): the bucket map
// is strictly capped, but capacity pressure must never reset an active
// protection. The earlier design evicted the least recently used bucket
// when the cap was hit, which silently cleared a still-active key's hit
// history and let an attacker (or a flood of unique keys) reset limits.
// Now:
// - Expired buckets (window fully elapsed) may be pruned, on access and in
//   a throttled sweep. Pruning an expired bucket loses nothing: its window
//   had already reset.
// - A bucket whose window is still active is NEVER evicted to make room,
//   whether or not it is currently over its limit.
// - When the map is at the hard cap and no expired bucket can be pruned,
//   a NEW key is refused fail-closed (reported as limited, with a retry
//   hint) instead of displacing an active bucket. Existing keys are
//   unaffected. Capacity refusals are counted and can be observed via
//   rateLimitCapacityRejections() and an optional log hook.
// State is per-process: on serverless/multi-instance deployments each
// instance enforces its own cap; the bound is about memory safety and
// protection integrity, not a globally shared limit.

type Bucket = { hits: number[]; resetAt: number };

const DEFAULT_MAX_ENTRIES = 10_000;

function maxEntriesFromEnv(): number {
  const raw = Number(process.env.RATE_LIMIT_MAX_ENTRIES);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_MAX_ENTRIES;
}

let maxEntries = maxEntriesFromEnv();
const buckets = new Map<string, Bucket>();
const PRUNE_INTERVAL = 60_000;
let lastPrune = Date.now();

let capacityRejections = 0;
let capacityHook: ((key: string, size: number, cap: number) => void) | null = null;

function pruneExpired(now: number): void {
  for (const [k, v] of buckets) {
    if (v.resetAt < now) buckets.delete(k);
  }
}

function prune(): void {
  const now = Date.now();
  if (now - lastPrune < PRUNE_INTERVAL) return;
  lastPrune = now;
  pruneExpired(now);
}

// Ensure there is room for one new key WITHOUT evicting an active bucket.
// Returns false when the cap is reached and nothing is prunable: the new
// key must be refused fail-closed by the caller.
function ensureCapacity(now: number): boolean {
  if (buckets.size < maxEntries) return true;
  pruneExpired(now);
  return buckets.size < maxEntries;
}

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; remaining: number; retryAfterMs: number } {
  prune();
  const now = Date.now();
  let b = buckets.get(key);
  if (!b) {
    if (!ensureCapacity(now)) {
      capacityRejections += 1;
      if (capacityHook) {
        try {
          capacityHook(key, buckets.size, maxEntries);
        } catch {
          // A broken observability hook must never break rate limiting.
        }
      } else if (capacityRejections === 1 || capacityRejections % 100 === 0) {
        console.warn(`[rate-limit] store at capacity (${maxEntries}); refusing new key fail-closed (total refusals: ${capacityRejections})`);
      }
      return { ok: false, remaining: 0, retryAfterMs: windowMs };
    }
    b = { hits: [], resetAt: now + windowMs };
    buckets.set(key, b);
  }
  if (b.resetAt < now) {
    b.hits = [];
    b.resetAt = now + windowMs;
  }
  b.hits = b.hits.filter(t => t > now - windowMs);
  b.hits.push(now);
  // allow exactly `limit` requests per window; reject the one after
  const over = b.hits.length > limit;
  return { ok: !over, remaining: Math.max(0, limit - b.hits.length), retryAfterMs: b.resetAt - now };
}

export function rateLimitHeaders(lim: { remaining: number; retryAfterMs: number }): Record<string, string> {
  return {
    'X-RateLimit-Remaining': String(lim.remaining),
    'X-RateLimit-Reset': String(Math.ceil(lim.retryAfterMs / 1000)),
  };
}

export function pruneRateLimit(): void {
  lastPrune = 0;
  prune();
}

// Test/introspection helpers.
export function rateLimitStoreSize(): number {
  return buckets.size;
}

export function rateLimitMaxEntries(): number {
  return maxEntries;
}

/** New keys refused because the store was at capacity with nothing prunable. */
export function rateLimitCapacityRejections(): number {
  return capacityRejections;
}

/** Optional observability hook, called on every capacity refusal. */
export function setRateLimitCapacityHook(hook: ((key: string, size: number, cap: number) => void) | null): void {
  capacityHook = hook;
}

export function setRateLimitMaxEntriesForTest(n: number): void {
  maxEntries = Math.max(1, Math.floor(n));
  // Shrinking the cap never evicts active buckets; expired ones may go.
  pruneExpired(Date.now());
}

export function resetRateLimitForTest(): void {
  buckets.clear();
  maxEntries = maxEntriesFromEnv();
  lastPrune = Date.now();
  capacityRejections = 0;
  capacityHook = null;
}
