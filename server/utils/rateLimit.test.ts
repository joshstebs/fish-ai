import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pruneRateLimit,
  rateLimit,
  rateLimitStoreSize,
  resetRateLimitForTest,
  setRateLimitMaxEntriesForTest,
} from './rateLimit.js';

test('expired entries are pruned and active entries survive', async () => {
  resetRateLimitForTest();
  rateLimit('expired-key', 5, 1);
  rateLimit('active-key', 5, 60_000);
  assert.equal(rateLimitStoreSize(), 2);
  await new Promise((r) => setTimeout(r, 10));
  pruneRateLimit();
  assert.equal(rateLimitStoreSize(), 1);
  const res = rateLimit('active-key', 5, 60_000);
  assert.equal(res.remaining, 3);
  resetRateLimitForTest();
});

test('store never exceeds the hard cap under a flood of unique keys', () => {
  resetRateLimitForTest();
  setRateLimitMaxEntriesForTest(50);
  for (let i = 0; i < 500; i++) {
    rateLimit(`flood-${i}`, 5, 60_000);
    assert.ok(rateLimitStoreSize() <= 50, `size ${rateLimitStoreSize()} exceeded cap at i=${i}`);
  }
  assert.equal(rateLimitStoreSize(), 50);
  resetRateLimitForTest();
});

test('recently active keys survive eviction preferentially', () => {
  resetRateLimitForTest();
  setRateLimitMaxEntriesForTest(10);
  for (let i = 0; i < 10; i++) rateLimit(`k${i}`, 100, 60_000);
  rateLimit('k0', 100, 60_000);
  for (let i = 0; i < 9; i++) rateLimit(`new-${i}`, 100, 60_000);
  const res = rateLimit('k0', 100, 60_000);
  assert.ok(res.remaining < 98, `expected k0 history retained, remaining=${res.remaining}`);
  resetRateLimitForTest();
});
