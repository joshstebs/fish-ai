import assert from 'node:assert/strict';
import test from 'node:test';
import { getMoonInfo, getSunTimes } from './solunar.js';

// ---------------------------------------------------------------------------
// Moon phase regression: elongation must use the sun's MEAN LONGITUDE, not
// its mean anomaly. The old code compared the moon's ecliptic longitude to the
// sun's mean anomaly (~357deg), ~78deg off, so every phase was shifted about
// 6 days: real new moons read "Last Quarter, 37% illuminated".
// Reference points are mean new/full moons from the app's own fishing.ts
// epoch (2000-01-06 18:14 UT) and the mean synodic month.
// ---------------------------------------------------------------------------
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);
const SYNODIC_MS = 29.530588853 * 86400000;

test('illumination is near zero at mean new moons', () => {
  for (const k of [330, 331, 332, 333, 334]) {
    const date = new Date(KNOWN_NEW_MOON + k * SYNODIC_MS);
    const info = getMoonInfo(date);
    assert.ok(
      info.illuminationPct <= 8,
      `new moon ${date.toISOString()} reported ${info.illuminationPct}% illumination`
    );
    assert.equal(info.phaseName, 'New Moon');
  }
});

test('illumination is near 100% at mean full moons', () => {
  for (const k of [330, 331, 332]) {
    const date = new Date(KNOWN_NEW_MOON + k * SYNODIC_MS + SYNODIC_MS / 2);
    const info = getMoonInfo(date);
    assert.ok(
      info.illuminationPct >= 92,
      `full moon ${date.toISOString()} reported ${info.illuminationPct}% illumination`
    );
    assert.equal(info.phaseName, 'Full Moon');
  }
});

test('next new/full moon dates land within one synodic month', () => {
  const date = new Date(Date.UTC(2026, 10, 15)); // mid Nov 2026
  const info = getMoonInfo(date);
  const nextNew = new Date(info.nextNewMoon).getTime();
  const nextFull = new Date(info.nextFullMoon).getTime();
  assert.ok(nextNew > date.getTime());
  assert.ok(nextNew - date.getTime() < SYNODIC_MS + 3 * 86400000);
  assert.ok(nextFull > date.getTime());
  assert.ok(nextFull - date.getTime() < SYNODIC_MS + 3 * 86400000);
});

test('getSunTimes returns sunrise before sunset for Amherstburg', () => {
  const sun = getSunTimes(new Date(Date.UTC(2026, 5, 21)), 42.1, -83.1);
  assert.ok(sun, 'expected sun times for a non-polar location');
  assert.ok(sun.sunrise.getTime() < sun.sunset.getTime());
});
