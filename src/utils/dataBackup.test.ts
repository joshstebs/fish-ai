import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFishingDataBackup,
  restoreFishingDataBackup,
  validateFishingDataBackup,
  type StorageLike,
} from './dataBackup.js';
import { FISHING_DATA_STORAGE_KEYS } from './storage.js';
import { PROFILE_STORAGE_KEY } from './profile.js';

const sample = createFishingDataBackup({
  catches: [{ id: 'catch-1', timestamp: '2026-06-01T12:00:00.000Z', species: 'walleye', commonName: 'Walleye', notes: 'near the point', photoUrl: 'data:image/jpeg;base64,abc' } as never],
  spots: [{ id: 'spot-1', name: 'North point', waterBody: 'Lake Example', latitude: 42.1, longitude: -82.2 } as never],
  tackle: [{ id: 'tackle-1', name: 'Jig', category: 'HOOKS_RIGS', quantity: 4 } as never],
  profile: { location: { label: 'Lake Example', latitude: 42.1, longitude: -82.2 }, species: 'walleye', tackle: ['jig'] },
}, '2026-12-02T12:00:00.000Z');

class MemoryStorage implements StorageLike {
  values = new Map<string, string>();
  failKey: string | null = null;
  failOnce = false;

  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) {
    if (this.failOnce && key === this.failKey) {
      this.failOnce = false;
      throw new Error('quota exceeded');
    }
    this.values.set(key, value);
  }
  removeItem(key: string) { this.values.delete(key); }
}

test('validates and preserves a versioned local fishing-data backup', () => {
  const result = validateFishingDataBackup(JSON.parse(JSON.stringify(sample)));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.backup.data.catches[0].notes, 'near the point');
  assert.equal(result.backup.data.spots[0].longitude, -82.2);
  assert.equal(result.backup.data.catches[0].photoUrl, 'data:image/jpeg;base64,abc');
});

test('rejects unsupported versions and malformed fishing records before restore', () => {
  assert.equal(validateFishingDataBackup({ ...sample, schemaVersion: 2 }).ok, false);
  const invalidSpot = structuredClone(sample);
  invalidSpot.data.spots[0].latitude = 999;
  const result = validateFishingDataBackup(invalidSpot);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /No data was changed/);
});

test('restore replaces only the four fishing-data keys', () => {
  const storage = new MemoryStorage();
  restoreFishingDataBackup(sample, storage);
  assert.deepEqual(JSON.parse(storage.getItem(FISHING_DATA_STORAGE_KEYS.catches)!), sample.data.catches);
  assert.deepEqual(JSON.parse(storage.getItem(FISHING_DATA_STORAGE_KEYS.spots)!), sample.data.spots);
  assert.deepEqual(JSON.parse(storage.getItem(FISHING_DATA_STORAGE_KEYS.tackle)!), sample.data.tackle);
  assert.deepEqual(JSON.parse(storage.getItem(PROFILE_STORAGE_KEY)!), sample.data.profile);
  assert.equal(storage.getItem('fishai.appSecret'), null);
  assert.equal(storage.getItem('fishai.billingSession'), null);
});

test('rolls back earlier writes if device storage rejects part of a restore', () => {
  const storage = new MemoryStorage();
  for (const key of [...Object.values(FISHING_DATA_STORAGE_KEYS), PROFILE_STORAGE_KEY]) storage.values.set(key, `old:${key}`);
  const before = new Map(storage.values);
  storage.failKey = FISHING_DATA_STORAGE_KEYS.spots;
  storage.failOnce = true;

  assert.throws(() => restoreFishingDataBackup(sample, storage), /Check available device storage/);
  assert.deepEqual(storage.values, before);
});
