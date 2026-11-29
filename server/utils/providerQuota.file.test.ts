import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileQuotaStore } from './providerQuota.js';

const NOW = Date.parse('2026-11-29T12:00:00Z');
let seq = 0;
const rid = () => `file-req-${++seq}`;

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'fishai-quota-')), 'quota.json');
}

test('file store: reservations survive a simulated restart with no double-spend', async () => {
  const file = tempFile();
  const before = new FileQuotaStore({ dailyRequests: 3 }, 60_000, file);
  assert.equal((await before.reserve({ account: 'gemini-shared', requestId: rid(), now: NOW })).allowed, true);
  assert.equal((await before.reserve({ account: 'gemini-shared', requestId: rid(), now: NOW })).allowed, true);

  // Simulated restart: a brand new instance over the same file.
  const after = new FileQuotaStore({ dailyRequests: 3 }, 60_000, file);
  assert.equal(after.usageFor('gemini-shared')?.requests, 2, 'prior accounting is visible after restart');
  assert.equal((await after.reserve({ account: 'gemini-shared', requestId: rid(), now: NOW })).allowed, true, 'third request fits');
  assert.equal((await after.reserve({ account: 'gemini-shared', requestId: rid(), now: NOW })).allowed, false, 'limit still enforced after restart');
  assert.equal(after.usageFor('gemini-shared')?.requests, 3);
});

test('file store: replay protection survives a restart', async () => {
  const file = tempFile();
  const before = new FileQuotaStore({ dailyRequests: 10 }, 60_000, file);
  await before.reserve({ account: 'gemini-shared', requestId: 'restart-id', now: NOW });
  const after = new FileQuotaStore({ dailyRequests: 10 }, 60_000, file);
  const replay = await after.reserve({ account: 'gemini-shared', requestId: 'restart-id', now: NOW });
  assert.equal(replay.replayed, true);
  assert.equal(after.usageFor('gemini-shared')?.requests, 1, 'charged once across the restart');
});

test('file store: corrupt file content is rejected fail-closed', async () => {
  const file = tempFile();
  writeFileSync(file, '{not json at all', 'utf8');
  const store = new FileQuotaStore({ dailyRequests: 10 }, 60_000, file);
  const res = await store.reserve({ account: 'gemini-shared', requestId: rid(), now: NOW });
  assert.equal(res.allowed, false);
  assert.equal(res.degraded, true);
  assert.equal(res.code, 'guard_blocked');
  // The corrupt file is left untouched for inspection, not silently reset.
  assert.equal(readFileSync(file, 'utf8'), '{not json at all');
});

test('file store: corrupt counters inside valid JSON are rejected fail-closed', async () => {
  const file = tempFile();
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      accounts: {
        'gemini-shared': { usage: { day: '2026-11-29', requests: -50 }, cooldownUntil: 0, replay: [], seen: [] },
      },
    }),
    'utf8',
  );
  const store = new FileQuotaStore({ dailyRequests: 10 }, 60_000, file);
  const res = await store.reserve({ account: 'gemini-shared', requestId: rid(), now: NOW });
  assert.equal(res.allowed, false, 'a negative stored counter must not become a fresh budget');
  assert.equal(res.degraded, true);
});

test('file store: cooldown persists across a restart', async () => {
  const file = tempFile();
  const before = new FileQuotaStore({ dailyRequests: 10 }, 60_000, file);
  before.recordQuotaFailure('gemini-shared', NOW);
  const after = new FileQuotaStore({ dailyRequests: 10 }, 60_000, file);
  const blocked = await after.reserve({ account: 'gemini-shared', requestId: rid(), now: NOW + 1000 });
  assert.equal(blocked.allowed, false);
  const later = await after.reserve({ account: 'gemini-shared', requestId: rid(), now: NOW + 61_000 });
  assert.equal(later.allowed, true);
});
