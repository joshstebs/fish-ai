// In-memory sliding-window rate limiter (no deps).
// Guards the free AI + auth endpoints from abuse so quota survives real use.
//
// Memory bound: the bucket map is strictly capped. Expired buckets are
// pruned on access (throttled sweep), and when a new key would exceed the
// cap, expired buckets are evicted first and then the least recently used
// bucket, so the map can never grow past MAX_ENTRIES no matter how many
// unique keys arrive. Recently active keys survive preferentially because
// every access refreshes a bucket's position in the map's insertion order.
// State is per-process: on serverless/multi-instance deployments each
// instance enforces its own cap; the bound is about memory safety, not a
// globally shared limit.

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

// Make room for one new key: expired buckets first, then least recently
// used (front of the map), until there is space. Deterministic.
function enforceCap(): void {
  if (buckets.size < maxEntries) return;
  pruneExpired(Date.now());
  while (buckets.size >= maxEntries) {
    const oldest = buckets.keys().next();
    if (oldest.done) break;
    buckets.delete(oldest.value);
  }
}

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; remaining: number; retryAfterMs: number } {
  prune();
  const now = Date.now();
  let b = buckets.get(key);
  if (!b) {
    enforceCap();
    b = { hits: [], resetAt: now + windowMs };
  } else {
    // Refresh LRU position so active keys are evicted last.
    buckets.delete(key);
  }
  if (b.resetAt < now) {
    b.hits = [];
    b.resetAt = now + windowMs;
  }
  b.hits = b.hits.filter(t => t > now - windowMs);
  b.hits.push(now);
  buckets.set(key, b);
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

export function setRateLimitMaxEntriesForTest(n: number): void {
  maxEntries = Math.max(1, Math.floor(n));
  enforceCap();
}

export function resetRateLimitForTest(): void {
  buckets.clear();
  maxEntries = maxEntriesFromEnv();
  lastPrune = Date.now();
}
