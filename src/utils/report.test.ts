import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFishReport, isLowLightNow } from './report.js';
import type { MoonInfo, SolunarPeriod, SunTimes } from '../types/catchLogTypes.js';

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

// ---------------------------------------------------------------------------
// windowOverlap regression: a solunar period is "active now" only when now
// falls INSIDE it. The old ±2h endpoint-distance check also counted a window
// that ended up to two hours ago (or starts up to two hours from now), so the
// report could say "Active MAJOR window now" about a window already over.
// ---------------------------------------------------------------------------
const moon: MoonInfo = {
  illuminationPct: 50,
  phaseName: 'First Quarter',
  ageDays: 7.4,
  nextNewMoon: '2026-12-05T00:00:00.000Z',
  nextFullMoon: '2026-12-13T00:00:00.000Z',
};

function majorWindow(startOffsetMin: number, endOffsetMin: number, now: Date): SolunarPeriod {
  return {
    type: 'MAJOR',
    start: new Date(now.getTime() + startOffsetMin * 60000),
    end: new Date(now.getTime() + endOffsetMin * 60000),
    rating: 'VERY HIGH',
    description: 'test window',
  };
}

test('a solunar window that ended 30 minutes ago is not "active now" (the old bug)', () => {
  const now = new Date(Date.UTC(2026, 11, 18, 12, 0));
  const report = buildFishReport({
    species: 'Walleye',
    weather: null,
    moon,
    sun: null,
    solunar: [majorWindow(-90, -30, now)],
    catches: [],
    now,
  });
  assert.equal(
    report.factors.some((f) => f.label === 'Solunar major period' && f.impact === 'HELPS'),
    false,
  );
  assert.equal(
    report.factors.some((f) => f.label === 'Solunar window' && f.impact === 'NEUTRAL'),
    true,
  );
});

test('a solunar window containing now still counts as active', () => {
  const now = new Date(Date.UTC(2026, 11, 18, 12, 0));
  const report = buildFishReport({
    species: 'Walleye',
    weather: null,
    moon,
    sun: null,
    solunar: [majorWindow(-30, 30, now)],
    catches: [],
    now,
  });
  assert.equal(
    report.factors.some((f) => f.label === 'Solunar major period' && f.impact === 'HELPS'),
    true,
  );
});

test('a solunar window starting 90 minutes from now is not "active now"', () => {
  const now = new Date(Date.UTC(2026, 11, 18, 12, 0));
  const report = buildFishReport({
    species: 'Walleye',
    weather: null,
    moon,
    sun: null,
    solunar: [majorWindow(90, 150, now)],
    catches: [],
    now,
  });
  assert.equal(
    report.factors.some((f) => f.label === 'Solunar major period' && f.impact === 'HELPS'),
    false,
  );
});
