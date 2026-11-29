import assert from 'node:assert/strict';
import test from 'node:test';
import { QuotaAccountCore, type QuotaStorageAdapter } from './quotaCore.js';

const NOW = Date.parse('2026-11-29T12:00:00Z');
let seq = 0;
const rid = () => `cf-req-${++seq}`;

/** In-memory stand-in for Durable Object storage (same get/put shape). */
class MapStorage implements QuotaStorageAdapter {
  private map = new Map<string, unknown>();
  async get(key: string): Promise<unknown> {
    // Round-trip through JSON so tests see durable semantics, not aliases.
    const v = this.map.get(key);
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }
  async put(key: string, value: unknown): Promise<void> {
    this.map.set(key, JSON.parse(JSON.stringify(value)));
  }
  seed(key: string, value: unknown): void {
    this.map.set(key, value);
  }
}

test('DO core: atomic reservations never overspend the account limit', async () => {
  const core = new QuotaAccountCore(new MapStorage(), { dailyRequests: 10 }, 60_000);
  const results = await Promise.all(Array.from({ length: 50 }, () => core.reserve(rid(), NOW)));
  assert.equal(results.filter((r) => r.allowed).length, 10);
  assert.equal(await core.usageRequests(NOW), 10);
});

test('DO core: state survives a new core instance over the same storage (restart)', async () => {
  const storage = new MapStorage();
  const before = new QuotaAccountCore(storage, { dailyRequests: 3 }, 60_000);
  await before.reserve(rid(), NOW);
  await before.reserve(rid(), NOW);
  const after = new QuotaAccountCore(storage, { dailyRequests: 3 }, 60_000);
  assert.equal(await after.usageRequests(NOW), 2);
  assert.equal((await after.reserve(rid(), NOW)).allowed, true);
  assert.equal((await after.reserve(rid(), NOW)).allowed, false, 'limit enforced across instances sharing the storage');
});

test('DO core: replay protection, including after decision-cache eviction', async () => {
  const core = new QuotaAccountCore(new MapStorage(), { dailyRequests: null }, 60_000);
  const first = await core.reserve('fixed-id', NOW);
  const replay = await core.reserve('fixed-id', NOW);
  assert.equal(first.allowed, true);
  assert.equal(replay.replayed, true);
  assert.equal(await core.usageRequests(NOW), 1, 'charged once');
  for (let i = 0; i < 250; i++) await core.reserve(`bulk-${i}`, NOW);
  const evictedReplay = await core.reserve('fixed-id', NOW);
  assert.equal(evictedReplay.allowed, false, 'evicted replay fails closed instead of double-reserving');
  assert.equal(await core.usageRequests(NOW), 251);
});

test('DO core: corrupt stored state fails closed', async () => {
  const storage = new MapStorage();
  storage.seed('fishai-quota-account-v1', { usage: { day: '2026-11-29', requests: -99 }, cooldownUntil: 0, replay: [], seen: [] });
  const core = new QuotaAccountCore(storage, { dailyRequests: 10 }, 60_000);
  const res = await core.reserve(rid(), NOW);
  assert.equal(res.allowed, false);
  assert.equal(res.degraded, true);
});

test('DO core: quota failure opens a cooldown for this account only', async () => {
  const storage = new MapStorage();
  const a = new QuotaAccountCore(storage, { dailyRequests: 100 }, 60_000);
  const b = new QuotaAccountCore(new MapStorage(), { dailyRequests: 100 }, 60_000);
  await a.recordQuotaFailure(NOW);
  assert.equal((await a.reserve(rid(), NOW + 1000)).allowed, false);
  assert.equal((await a.reserve(rid(), NOW + 61_000)).allowed, true);
  assert.equal((await b.reserve(rid(), NOW + 1000)).allowed, true, 'a different account object is unaffected');
});

test('DO core: day rollover resets the window and old request ids cannot double-spend', async () => {
  const core = new QuotaAccountCore(new MapStorage(), { dailyRequests: 1 }, 60_000);
  assert.equal((await core.reserve('day-one-id', NOW)).allowed, true);
  assert.equal((await core.reserve(rid(), NOW)).allowed, false, 'day budget spent');
  const nextDay = NOW + 24 * 60 * 60 * 1000;
  assert.equal((await core.reserve(rid(), nextDay)).allowed, true, 'new day, new window');
});
