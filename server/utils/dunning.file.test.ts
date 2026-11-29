import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileDunningStore, entitlementDuringGrace, type DunningRecord } from './dunning.js';

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'fishai-dunning-')), 'dunning.json');
}

const RECORD: DunningRecord = {
  subscriptionId: 'sub_123',
  customerId: 'cus_123',
  email: 'angler@example.com',
  pastDueSince: Date.parse('2026-11-29T12:00:00Z'),
  stepsSent: [0],
};

test('file dunning store: a record survives a simulated restart', () => {
  const file = tempFile();
  const before = new FileDunningStore(file);
  before.set({ ...RECORD });
  const after = new FileDunningStore(file);
  const loaded = after.get('sub_123');
  assert.ok(loaded, 'record is present after restart');
  assert.equal(loaded.pastDueSince, RECORD.pastDueSince);
  assert.deepEqual(loaded.stepsSent, [0], 'step history survives, so no duplicate day-0 email after restart');
});

test('file dunning store: recovery to active clears a persisted record', () => {
  const file = tempFile();
  const before = new FileDunningStore(file);
  before.set({ ...RECORD });
  before.delete('sub_123'); // what the webhook does when the subscription recovers
  const after = new FileDunningStore(file);
  assert.equal(after.get('sub_123'), undefined);
  assert.equal(after.all().length, 0);
});

test('file dunning store: corrupt state fails safe and never extends access', () => {
  const file = tempFile();
  writeFileSync(file, '{"version":1,"records":[{"bogus":true}]}', 'utf8');
  const store = new FileDunningStore(file);
  assert.ok(store.loadError, 'the load problem is exposed, not swallowed');
  assert.equal(store.all().length, 0, 'corrupt records are not trusted');
  // Fail-safe direction: with no trustworthy record, entitlement falls back
  // to the paid-period anchor, and a missing anchor never extends access.
  assert.equal(entitlementDuringGrace(null, Date.now(), 7).entitled, false);
});

test('file dunning store: non-JSON content fails safe the same way', () => {
  const file = tempFile();
  writeFileSync(file, 'garbage', 'utf8');
  const store = new FileDunningStore(file);
  assert.ok(store.loadError);
  assert.equal(store.all().length, 0);
  // And the store can still accept fresh records afterwards.
  store.set({ ...RECORD });
  assert.equal(new FileDunningStore(file).all().length, 1);
});
