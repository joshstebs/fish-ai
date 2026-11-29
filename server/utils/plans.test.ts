import assert from 'node:assert/strict';
import test from 'node:test';
import { planForPriceId, planOptions, resolveCheckoutPrice } from './plans.js';

const MONTHLY_ONLY = { STRIPE_PRICE_ID: 'price_monthly_fixture' } as NodeJS.ProcessEnv;
const BOTH = {
  STRIPE_PRICE_ID: 'price_monthly_fixture',
  STRIPE_PRICE_ID_ANNUAL: 'price_annual_fixture',
} as NodeJS.ProcessEnv;
const NONE = {} as NodeJS.ProcessEnv;

test('annual option is hidden when STRIPE_PRICE_ID_ANNUAL is unset', () => {
  const options = planOptions(MONTHLY_ONLY);
  assert.deepEqual(options.find((o) => o.plan === 'annual'), {
    plan: 'annual',
    available: false,
    trialDays: 0,
  });
  const resolution = resolveCheckoutPrice('annual', MONTHLY_ONLY);
  assert.equal(resolution.ok, false);
  if (!resolution.ok) assert.equal(resolution.code, 'PLAN_UNAVAILABLE');
});

test('annual option is shown when STRIPE_PRICE_ID_ANNUAL is set', () => {
  const options = planOptions(BOTH);
  assert.deepEqual(options.find((o) => o.plan === 'annual'), {
    plan: 'annual',
    available: true,
    trialDays: 0,
  });
  const resolution = resolveCheckoutPrice('annual', BOTH);
  assert.equal(resolution.ok, true);
  if (resolution.ok) {
    assert.equal(resolution.priceId, 'price_annual_fixture');
    // The annual plan carries no trial; the trial stays monthly-only.
    assert.equal(resolution.trialDays, 0);
  }
});

test('monthly remains the default and keeps its 7-day trial', () => {
  for (const input of [undefined, null, '', 'monthly']) {
    const resolution = resolveCheckoutPrice(input, BOTH);
    assert.equal(resolution.ok, true);
    if (resolution.ok) {
      assert.equal(resolution.plan, 'monthly');
      assert.equal(resolution.priceId, 'price_monthly_fixture');
      assert.equal(resolution.trialDays, 7);
    }
  }
});

test('unknown plans are rejected and nothing resolves without configuration', () => {
  const bad = resolveCheckoutPrice('weekly', BOTH);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.code, 'INVALID_PLAN');
  const unconfigured = resolveCheckoutPrice('monthly', NONE);
  assert.equal(unconfigured.ok, false);
  if (!unconfigured.ok) assert.equal(unconfigured.code, 'PLAN_UNAVAILABLE');
});

test('webhook plan recognition covers both configured price IDs', () => {
  // The webhook handler maps a subscription's price to a plan with this
  // helper; entitlement itself is status-based, so both plans entitle
  // identically. Unknown or foreign prices must not be claimed as a plan.
  assert.equal(planForPriceId('price_monthly_fixture', BOTH), 'monthly');
  assert.equal(planForPriceId('price_annual_fixture', BOTH), 'annual');
  assert.equal(planForPriceId('price_someone_elses_product', BOTH), null);
  assert.equal(planForPriceId('price_annual_fixture', MONTHLY_ONLY), null);
  assert.equal(planForPriceId(undefined, BOTH), null);
  assert.equal(planForPriceId('', BOTH), null);
});
