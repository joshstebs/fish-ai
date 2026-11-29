import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CURRENT_PRO_FEATURES,
  FREE_FEATURES,
  PLANNED_PRO_ADDITIONS,
  PRO_ADDITIONS_ENABLED,
  isFreeFeature,
  isPlannedProAddition,
} from './entitlements.js';

test('no free feature appears in any Pro list', () => {
  const proIds = new Set([...CURRENT_PRO_FEATURES, ...PLANNED_PRO_ADDITIONS].map((f) => f.id));
  for (const free of FREE_FEATURES) {
    assert.equal(proIds.has(free.id), false, `free feature ${free.id} must never be reclassified as Pro`);
    assert.equal(isFreeFeature(free.id), true);
  }
});

test('planned Pro additions are the three prepared additions, flagged off', () => {
  assert.deepEqual(
    PLANNED_PRO_ADDITIONS.map((f) => f.id).sort(),
    ['advanced-personalized-insights', 'historical-catch-analysis', 'season-reports'],
  );
  assert.equal(PRO_ADDITIONS_ENABLED, false, 'preparation only: the additions stay off until the owner approves building them');
  for (const addition of PLANNED_PRO_ADDITIONS) {
    assert.equal(isPlannedProAddition(addition.id), true);
    assert.ok(addition.dataNeeds.length > 0, 'each addition documents its data needs');
    assert.ok(addition.effortEstimate.length > 0, 'each addition documents an effort estimate');
  }
});

test('current Pro is only the AI vision analysis', () => {
  assert.deepEqual(CURRENT_PRO_FEATURES.map((f) => f.id), ['ai-fish-analysis']);
});
