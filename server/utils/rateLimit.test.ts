import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pruneRateLimit,
  rateLimit,
  rateLimitCapacityRejections,
  rateLimitStoreSize,
  resetRateLimitForTest,
  setRateLimitCapacityHook,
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

test('capacity pressure never evicts an active limited key', () => {
  resetRateLimitForTest();
  setRateLimitMaxEntriesForTest(50);
  // A key that is at its limit inside an active window.
  assert.equal(rateLimit('victim', 2, 60_000).ok, true);
  assert.equal(rateLimit('victim', 2, 60_000).ok, true);
  assert.equal(rateLimit('victim', 2, 60_000).ok, false, 'victim is at its limit');
  // Flood the store with unique keys well past the cap.
  for (let i = 0; i < 500; i++) rateLimit(`flood-${i}`, 5, 60_000);
  assert.ok(rateLimitStoreSize() <= 50, 'cap still holds');
  // The victim's protection survived the flood: still limited, history intact.
  const res = rateLimit('victim', 2, 60_000);
  assert.equal(res.ok, false, 'active limited key must not be reset by eviction');
  assert.equal(res.remaining, 0);
  resetRateLimitForTest();
});

test('new keys are refused fail-closed at capacity, and the refusal is observable', () => {
  resetRateLimitForTest();
  setRateLimitMaxEntriesForTest(5);
  const hooked: string[] = [];
  setRateLimitCapacityHook((key) => hooked.push(key));
  for (let i = 0; i < 5; i++) assert.equal(rateLimit(`k${i}`, 100, 60_000).ok, true);
  const refused = rateLimit('one-too-many', 100, 60_000);
  assert.equal(refused.ok, false, 'new key at capacity is treated as limited, not admitted by evicting someone else');
  assert.equal(refused.remaining, 0);
  assert.ok(rateLimitCapacityRejections() >= 1, 'capacity refusals are counted');
  assert.deepEqual(hooked, ['one-too-many'], 'capacity refusals reach the observability hook');
  // Existing keys keep working normally while the store is full.
  assert.equal(rateLimit('k0', 100, 60_000).ok, true);
  resetRateLimitForTest();
});

test('expired entries still prune under capacity pressure and free room for new keys', async () => {
  resetRateLimitForTest();
  setRateLimitMaxEntriesForTest(3);
  rateLimit('short-1', 5, 1);
  rateLimit('short-2', 5, 1);
  rateLimit('long-1', 5, 60_000);
  assert.equal(rateLimitStoreSize(), 3);
  await new Promise((r) => setTimeout(r, 10));
  const res = rateLimit('brand-new', 5, 60_000);
  assert.equal(res.ok, true, 'expired buckets prune, so a new key is admitted without evicting the active one');
  assert.ok(rateLimitStoreSize() <= 3);
  resetRateLimitForTest();
});
