import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MemoryQuotaStore,
  QuotaConfigurationError,
  RefusingQuotaStore,
  ThrowingQuotaStore,
  applyReservation,
  isQuotaError,
  validateQuotaLimits,
} from './providerQuota.js';

const NOW = Date.parse('2026-11-29T12:00:00Z');
let seq = 0;
const rid = () => `req-${++seq}`;

test('atomic reservation under concurrency: the account limit is never overspent', async () => {
  const store = new MemoryQuotaStore({ dailyRequests: 10 }, 60_000);
  const results = await Promise.all(
    Array.from({ length: 50 }, () => store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW })),
  );
  assert.equal(results.filter((r) => r.allowed).length, 10);
  assert.equal(store.usageFor('gemini-1')?.requests, 10);
});

test('replay protection: the same request id cannot reserve twice', async () => {
  const store = new MemoryQuotaStore({ dailyRequests: 10 }, 60_000);
  const first = await store.reserve({ account: 'gemini-1', requestId: 'fixed-id', now: NOW });
  const second = await store.reserve({ account: 'gemini-1', requestId: 'fixed-id', now: NOW });
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.equal(second.replayed, true);
  assert.equal(store.usageFor('gemini-1')?.requests, 1, 'budget charged once');
});

test('corrupt stored state fails closed instead of resetting the budget', async () => {
  const store = new MemoryQuotaStore({ dailyRequests: 10 }, 60_000);
  store.setRawUsageForTest('gemini-1', { day: '2026-11-29', requests: -40 });
  const res = await store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW });
  assert.equal(res.allowed, false);
  assert.equal(res.degraded, true);
  assert.equal(res.code, 'guard_blocked');
  store.setRawUsageForTest('gemini-1', { day: '2026-11-29', requests: Number.NaN });
  const res2 = await store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW });
  assert.equal(res2.allowed, false);
  assert.equal(res2.degraded, true);
});

test('bounded storage: replay cache and account map are capped', async () => {
  const store = new MemoryQuotaStore({ dailyRequests: null }, 60_000);
  for (let i = 0; i < 300; i++) {
    await store.reserve({ account: 'gemini-1', requestId: `bulk-${i}`, now: NOW });
  }
  assert.ok(store.replayCacheSize('gemini-1') <= 200, `replay cache ${store.replayCacheSize('gemini-1')} exceeds 200`);
  for (let i = 0; i < 150; i++) {
    await store.reserve({ account: `acct-${i}`, requestId: `a-${i}`, now: NOW });
  }
  assert.ok(store.accountCount() <= 100, `account map ${store.accountCount()} exceeds 100`);
});

test('fail closed on store error and in refusing mode', async () => {
  const throwing = new ThrowingQuotaStore();
  await assert.rejects(() => throwing.reserve({ account: 'gemini-1', requestId: 'x', now: NOW }));
  // The guard contract: callers treat a throw exactly like a degraded refusal.
  const refusing = new RefusingQuotaStore();
  const res = await refusing.reserve({ account: 'gemini-1', requestId: 'x', now: NOW });
  assert.equal(res.allowed, false);
  assert.equal(res.degraded, true);
});

test('fallback key accounting: each Gemini key is its own account budget', async () => {
  const store = new MemoryQuotaStore({ dailyRequests: 2 }, 60_000);
  assert.equal((await store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW })).allowed, true);
  assert.equal((await store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW })).allowed, true);
  assert.equal((await store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW })).allowed, false, 'key 1 exhausted');
  assert.equal((await store.reserve({ account: 'gemini-2', requestId: rid(), now: NOW })).allowed, true, 'key 2 has its own budget');
});

test('retry accounting: a retry is a new reservation, never free', async () => {
  const store = new MemoryQuotaStore({ dailyRequests: 3 }, 60_000);
  await store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW });
  await store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW }); // retry of the call, new id
  assert.equal(store.usageFor('gemini-1')?.requests, 2);
});

test('quota cooldown: a provider quota failure blocks the account until it lapses', async () => {
  const store = new MemoryQuotaStore({ dailyRequests: 100 }, 60_000);
  store.recordQuotaFailure('gemini-1', NOW);
  const blocked = await store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW + 1000 });
  assert.equal(blocked.allowed, false);
  const later = await store.reserve({ account: 'gemini-1', requestId: rid(), now: NOW + 61_000 });
  assert.equal(later.allowed, true);
  // The other account is not cooled down.
  assert.equal((await store.reserve({ account: 'gemini-2', requestId: rid(), now: NOW + 1000 })).allowed, true);
});

test('limit validation rejects NaN, negative and zero budgets', () => {
  assert.throws(() => validateQuotaLimits({ dailyRequests: Number.NaN }), QuotaConfigurationError);
  assert.throws(() => validateQuotaLimits({ dailyRequests: -5 }), QuotaConfigurationError);
  assert.throws(() => validateQuotaLimits({ dailyRequests: 0 }), QuotaConfigurationError);
  validateQuotaLimits({ dailyRequests: null });
  validateQuotaLimits({ dailyRequests: 10 });
});

test('pure decision: applyReservation enforces the day budget and day rollover', () => {
  const limits = { dailyRequests: 2 };
  const r1 = applyReservation(null, { day: '2026-11-29', limits });
  assert.equal(r1.allowed, true);
  const r2 = applyReservation(r1.usage, { day: '2026-11-29', limits });
  assert.equal(r2.allowed, true);
  const r3 = applyReservation(r2.usage, { day: '2026-11-29', limits });
  assert.equal(r3.allowed, false);
  assert.equal(r3.code, 'quota_exhausted');
  const nextDay = applyReservation(r2.usage, { day: '2026-11-30', limits });
  assert.equal(nextDay.allowed, true);
});

test('quota taxonomy separates quota exhaustion from auth and other errors', () => {
  assert.equal(isQuotaError({ status: 429 }), true);
  assert.equal(isQuotaError(new Error('RESOURCE_EXHAUSTED: quota exceeded')), true);
  assert.equal(isQuotaError(new Error('API key not valid')), false);
  assert.equal(isQuotaError({ status: 401 }), false);
});
