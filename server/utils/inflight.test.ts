import assert from 'node:assert/strict';
import test from 'node:test';
import { SingleFlight, visionRequestFingerprint } from './inflight.js';

test('single-flight: identical concurrent requests share one dispatch', async () => {
  const flight = new SingleFlight<string>();
  let dispatches = 0;
  const fn = async () => {
    dispatches += 1;
    await new Promise((r) => setTimeout(r, 20));
    return 'result';
  };
  const [a, b, c] = await Promise.all([flight.run('k', fn), flight.run('k', fn), flight.run('k', fn)]);
  assert.equal(dispatches, 1, 'one actual dispatch for three concurrent identical requests');
  assert.deepEqual([a, b, c], ['result', 'result', 'result']);
  assert.equal(flight.size(), 0, 'fingerprint forgotten after settle');
});

test('single-flight: different fingerprints dispatch separately, later identical request re-dispatches', async () => {
  const flight = new SingleFlight<number>();
  let dispatches = 0;
  const fn = async () => ++dispatches;
  assert.equal(await flight.run('a', fn), 1);
  assert.equal(await flight.run('b', fn), 2);
  assert.equal(await flight.run('a', fn), 3, 'after settle, the same fingerprint is a new dispatch');
});

test('single-flight: a failed dispatch propagates to joiners and clears the entry', async () => {
  const flight = new SingleFlight<string>();
  let attempts = 0;
  const failing = async () => {
    attempts += 1;
    throw new Error('provider down');
  };
  await assert.rejects(() => flight.run('k', failing));
  await assert.rejects(() => flight.run('k', failing));
  assert.equal(attempts, 2, 'entry cleared after failure, so a retry really retries');
  assert.equal(flight.size(), 0);
});

test('single-flight: the tracked map is bounded', async () => {
  const flight = new SingleFlight<string>(2);
  let dispatches = 0;
  const slow = async () => {
    dispatches += 1;
    await new Promise((r) => setTimeout(r, 20));
    return 'x';
  };
  const pending = [flight.run('a', slow), flight.run('b', slow), flight.run('c', slow), flight.run('d', slow)];
  assert.ok(flight.size() <= 2, `tracked entries ${flight.size()} exceed the bound`);
  await Promise.all(pending);
  assert.equal(dispatches, 4, 'over-bound requests still run, just un-deduplicated');
});

test('vision fingerprint: same inputs match, different photo or options differ', () => {
  const base = { imageBase64: 'aGVsbG8td29ybGQ=', mimeType: 'image/jpeg', location: 'ontario', referenceObjectHint: 'hand' };
  assert.equal(visionRequestFingerprint(base), visionRequestFingerprint({ ...base }));
  assert.notEqual(visionRequestFingerprint(base), visionRequestFingerprint({ ...base, imageBase64: 'b3RoZXI=' }));
  assert.notEqual(visionRequestFingerprint(base), visionRequestFingerprint({ ...base, location: 'us' }));
  assert.notEqual(visionRequestFingerprint(base), visionRequestFingerprint({ ...base, referenceObjectHint: 'lure' }));
});
