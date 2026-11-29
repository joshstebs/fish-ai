import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MemoryQuotaStore,
  QuotaConfigurationError,
  RefusingQuotaStore,
  ThrowingQuotaStore,
  applyReservation,
  geminiAccountForSlot,
  geminiAccountIdentities,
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

test('distinct accounts have independent budgets at store level', async () => {
  const store = new MemoryQuotaStore({ dailyRequests: 2 }, 60_000);
  assert.equal((await store.reserve({ account: 'acct-a', requestId: rid(), now: NOW })).allowed, true);
  assert.equal((await store.reserve({ account: 'acct-a', requestId: rid(), now: NOW })).allowed, true);
  assert.equal((await store.reserve({ account: 'acct-a', requestId: rid(), now: NOW })).allowed, false, 'account A exhausted');
  assert.equal((await store.reserve({ account: 'acct-b', requestId: rid(), now: NOW })).allowed, true, 'account B has its own budget');
});

test('account identity mapping: default is one shared account for both slots', () => {
  const env: NodeJS.ProcessEnv = {};
  assert.equal(geminiAccountForSlot(1, env), 'gemini-shared');
  assert.equal(geminiAccountForSlot(2, env), 'gemini-shared');
  assert.equal(geminiAccountIdentities(env).shared, true);
  const named: NodeJS.ProcessEnv = { GEMINI_ACCOUNT_ID: 'gcp-project-main' };
  assert.equal(geminiAccountForSlot(1, named), 'gcp-project-main');
  assert.equal(geminiAccountForSlot(2, named), 'gcp-project-main');
});

test('account identity mapping: per-key ids separate the budgets, per-key wins over shared', () => {
  const env: NodeJS.ProcessEnv = {
    GEMINI_ACCOUNT_ID: 'gcp-project-main',
    GEMINI_KEY_1_ACCOUNT_ID: 'gcp-project-main',
    GEMINI_KEY_2_ACCOUNT_ID: 'gcp-project-second',
  };
  assert.equal(geminiAccountForSlot(1, env), 'gcp-project-main');
  assert.equal(geminiAccountForSlot(2, env), 'gcp-project-second');
  assert.equal(geminiAccountIdentities(env).shared, false);
});

test('two slots mapped to the same account share ONE budget', async () => {
  const env: NodeJS.ProcessEnv = {}; // default: both slots -> gemini-shared
  const store = new MemoryQuotaStore({ dailyRequests: 2 }, 60_000);
  const a1 = geminiAccountForSlot(1, env);
  const a2 = geminiAccountForSlot(2, env);
  assert.equal((await store.reserve({ account: a1, requestId: rid(), now: NOW })).allowed, true, 'slot 1 first call');
  assert.equal((await store.reserve({ account: a2, requestId: rid(), now: NOW })).allowed, true, 'slot 2 draws on the same account');
  assert.equal((await store.reserve({ account: a1, requestId: rid(), now: NOW })).allowed, false, 'shared budget exhausted across both keys');
  assert.equal(store.usageFor('gemini-shared')?.requests, 2);
});

test('two slots mapped to different accounts keep independent budgets end to end', async () => {
  const env: NodeJS.ProcessEnv = { GEMINI_KEY_1_ACCOUNT_ID: 'proj-a', GEMINI_KEY_2_ACCOUNT_ID: 'proj-b' };
  const store = new MemoryQuotaStore({ dailyRequests: 1 }, 60_000);
  assert.equal((await store.reserve({ account: geminiAccountForSlot(1, env), requestId: rid(), now: NOW })).allowed, true);
  assert.equal((await store.reserve({ account: geminiAccountForSlot(1, env), requestId: rid(), now: NOW })).allowed, false, 'proj-a exhausted');
  assert.equal((await store.reserve({ account: geminiAccountForSlot(2, env), requestId: rid(), now: NOW })).allowed, true, 'proj-b unaffected');
});

test('fallback after a quota error draws on the correct account', async () => {
  // Same account: a quota failure on key 1 cools down the shared account,
  // so the fallback to key 2 is correctly blocked too.
  const sharedEnv: NodeJS.ProcessEnv = {};
  const shared = new MemoryQuotaStore({ dailyRequests: 100 }, 60_000);
  shared.recordQuotaFailure(geminiAccountForSlot(1, sharedEnv), NOW);
  const blockedFallback = await shared.reserve({ account: geminiAccountForSlot(2, sharedEnv), requestId: rid(), now: NOW + 1000 });
  assert.equal(blockedFallback.allowed, false, 'fallback key shares the cooled-down account');
  // Different accounts: key 2 has its own account and is not cooled down.
  const splitEnv: NodeJS.ProcessEnv = { GEMINI_KEY_1_ACCOUNT_ID: 'proj-a', GEMINI_KEY_2_ACCOUNT_ID: 'proj-b' };
  const split = new MemoryQuotaStore({ dailyRequests: 100 }, 60_000);
  split.recordQuotaFailure(geminiAccountForSlot(1, splitEnv), NOW);
  const okFallback = await split.reserve({ account: geminiAccountForSlot(2, splitEnv), requestId: rid(), now: NOW + 1000 });
  assert.equal(okFallback.allowed, true, 'fallback key on a different account still works');
});

test('replay after replay-cache eviction cannot double-reserve within the window', async () => {
  const store = new MemoryQuotaStore({ dailyRequests: null }, 60_000);
  const firstId = 'evict-me';
  await store.reserve({ account: 'gemini-shared', requestId: firstId, now: NOW });
  for (let i = 0; i < 250; i++) {
    await store.reserve({ account: 'gemini-shared', requestId: `bulk-${i}`, now: NOW });
  }
  assert.ok(store.replayCacheSize('gemini-shared') <= 200, 'decision cache stays bounded');
  assert.equal(store.usageFor('gemini-shared')?.requests, 251);
  const replay = await store.reserve({ account: 'gemini-shared', requestId: firstId, now: NOW });
  assert.equal(replay.allowed, false, 'evicted replay is refused fail-closed, not re-reserved');
  assert.equal(replay.degraded, true);
  assert.equal(store.usageFor('gemini-shared')?.requests, 251, 'no second charge for the replayed id');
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
