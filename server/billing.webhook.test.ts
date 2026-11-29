import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import Stripe from 'stripe';

// Exercise the real webhook route with locally signed fixture events for
// both the monthly and the annual price. No network: signature verification
// is local, and the handler only logs for subscription events.
const WEBHOOK_SECRET = 'whsec_fixture_for_local_tests';
process.env.STRIPE_SECRET_KEY = 'sk_test_fixture_not_a_real_key';
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
process.env.STRIPE_PRICE_ID = 'price_monthly_fixture';
process.env.STRIPE_PRICE_ID_ANNUAL = 'price_annual_fixture';
process.env.FISH_SESSION_SECRET = 'fixture-session-secret-for-local-tests';
process.env.FISH_APP_SECRET = 'fixture-app-secret-for-local-tests';

const { app } = await import('./app.js');
const stripe = new Stripe('sk_test_fixture_not_a_real_key');

async function withServer(fn: (base: string) => Promise<void>): Promise<void> {
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      listener.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

function subscriptionEvent(priceId: string) {
  const payload = JSON.stringify({
    id: 'evt_fixture',
    object: 'event',
    type: 'customer.subscription.updated',
    created: 1_700_000_000,
    livemode: false,
    data: {
      object: {
        id: 'sub_fixture',
        object: 'subscription',
        customer: 'cus_fixture',
        status: 'active',
        items: {
          object: 'list',
          data: [{ id: 'si_fixture', price: { id: priceId, object: 'price' }, quantity: 1 }],
        },
      },
    },
  });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return { payload, header };
}

async function postWebhook(base: string, priceId: string) {
  const { payload, header } = subscriptionEvent(priceId);
  return fetch(base + '/api/billing/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': header },
    body: payload,
  });
}

test('webhook accepts a subscription event carrying the monthly price', async () => {
  await withServer(async (base) => {
    const response = await postWebhook(base, 'price_monthly_fixture');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true });
  });
});

test('webhook accepts a subscription event carrying the annual price', async () => {
  await withServer(async (base) => {
    const response = await postWebhook(base, 'price_annual_fixture');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true });
  });
});

test('webhook still rejects a bad signature', async () => {
  await withServer(async (base) => {
    const { payload } = subscriptionEvent('price_annual_fixture');
    const response = await fetch(base + '/api/billing/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=bad' },
      body: payload,
    });
    assert.equal(response.status, 400);
  });
});

test('plans endpoint reports annual available only because the env is set here', async () => {
  await withServer(async (base) => {
    const response = await fetch(base + '/api/billing/plans');
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.plans, [
      { plan: 'monthly', available: true, trialDays: 7 },
      { plan: 'annual', available: true, trialDays: 0 },
    ]);
  });
});
