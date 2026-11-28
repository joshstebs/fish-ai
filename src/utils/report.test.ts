import assert from 'node:assert/strict';
import test from 'node:test';
import { isLowLightNow } from './report.js';
import type { SunTimes } from '../types/catchLogTypes.js';

// ---------------------------------------------------------------------------
// isLowLightNow regression: low light means within an hour of sunrise OR
// within an hour of sunset. The old implementation compared against
// sunrise-1h..sunset+1h, so every daylight hour counted as "low light" and
// low-light species got the +6 bonus all day. (The sunset-1h bound was even
// computed and then never used.)
// ---------------------------------------------------------------------------
const sun: SunTimes = {
  sunrise: new Date(Date.UTC(2026, 10, 28, 12, 0)),
  sunset: new Date(Date.UTC(2026, 10, 28, 21, 30)),
  solarNoon: new Date(Date.UTC(2026, 10, 28, 16, 45)),
};

test('low light holds within an hour of sunrise', () => {
  assert.equal(isLowLightNow(sun, new Date(Date.UTC(2026, 10, 28, 11, 0))), true);
  assert.equal(isLowLightNow(sun, new Date(Date.UTC(2026, 10, 28, 13, 0))), true);
  assert.equal(isLowLightNow(sun, new Date(Date.UTC(2026, 10, 28, 13, 1))), false);
});

test('low light holds within an hour of sunset', () => {
  assert.equal(isLowLightNow(sun, new Date(Date.UTC(2026, 10, 28, 20, 30))), true);
  assert.equal(isLowLightNow(sun, new Date(Date.UTC(2026, 10, 28, 22, 30))), true);
  assert.equal(isLowLightNow(sun, new Date(Date.UTC(2026, 10, 28, 22, 31))), false);
});

test('midday is never low light (the old bug)', () => {
  assert.equal(isLowLightNow(sun, new Date(Date.UTC(2026, 10, 28, 15, 0))), false);
  assert.equal(isLowLightNow(sun, new Date(Date.UTC(2026, 10, 28, 18, 0))), false);
});

test('null sun times never read as low light', () => {
  assert.equal(isLowLightNow(null, new Date(Date.UTC(2026, 10, 28, 12, 0))), false);
});
