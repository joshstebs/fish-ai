import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import Stripe from 'stripe';

// Subscription transition coverage for the combined annual + dunning tree,
// exercised through the real webhook route with locally signed fixtures.
// RESEND_API_KEY is unset, so the dunning mailer is log-only.
const WEBHOOK_SECRET = '<redacted>';
delete process.env.RESEND_API_KEY;
process.env.STRIPE_SECRET_KEY = 'sk_test_fixture_not_a_real_key';
process.env.STRIPE_WEBHOOK_SECRET = '<redacted>';
process.env.STRIPE_PRICE_ID = 'price_monthly_fixture';
delete process.env.STRIPE_PRICE_ID_ANNUAL;
process.env.FISH_SESSION_SECRET = '<redacted>';
process.env.FISH_APP_SECRET = '<redacted>';

const { app } = await import('./app.js');
const { dunningStore } = await import('./routes/billingRoutes.js');
const { entitlementDuringGrace } = await import('./utils/dunning.js');
const stripe = new Stripe('sk_test_fixture_not_a_real_key');
const DAY = 24 * 60 * 60 * 1000;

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

async function postEvent(base: string, event: Record<string, unknown>) {
  const payload = JSON.stringify(event);
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return fetch(base + '/api/billing/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': header },
    body: payload,
  });
}

function subEvent(type: string, id: string, sub: string, status: string, created: number, priceId?: string) {
  return {
    id, object: 'event', type, created, livemode: false,
    data: { object: { id: sub, object: 'subscription', customer: 'cus_fixture', status,
      items: { object: 'list', data: priceId ? [{ price: { id: priceId } }] : [] } } },
  };
}

function failedEvent(id: string, sub: string, created: number) {
  return {
    id, object: 'event', type: 'invoice.payment_failed', created, livemode: false,
    data: { object: { id: 'in_' + sub, object: 'invoice', customer: 'cus_fixture',
      customer_email: 'angler@example.com', subscription: sub } },
  };
}

test('trialing -> active: no dunning record is created at either step', async () => {
  await withServer(async (base) => {
    const sub = 'sub_trial_fixture';
    const now = Math.floor(Date.now() / 1000);
    assert.equal((await postEvent(base, subEvent('customer.subscription.created', 'evt_t1', sub, 'trialing', now, 'price_monthly_fixture'))).status, 200);
    assert.equal(dunningStore.get(sub), undefined);
    assert.equal((await postEvent(base, subEvent('customer.subscription.updated', 'evt_t2', sub, 'active', now + 7 * 86400, 'price_monthly_fixture'))).status, 200);
    assert.equal(dunningStore.get(sub), undefined);
  });
});

test('healthy existing monthly subscriber is unaffected by annual and dunning logic', async () => {
  await withServer(async (base) => {
    const sub = 'sub_healthy_monthly';
    const now = Math.floor(Date.now() / 1000);
    assert.equal((await postEvent(base, subEvent('customer.subscription.created', 'evt_h1', sub, 'active', now, 'price_monthly_fixture'))).status, 200);
    assert.equal((await postEvent(base, subEvent('customer.subscription.updated', 'evt_h2', sub, 'active', now + 86400, 'price_monthly_fixture'))).status, 200);
    assert.equal(dunningStore.get(sub), undefined, 'no dunning record for a healthy subscriber');
  });
});

test('active -> past_due -> deleted: record opens on failure and is cleared on deletion', async () => {
  await withServer(async (base) => {
    const sub = 'sub_delete_fixture';
    const failedAt = Math.floor(Date.now() / 1000) - 3600;
    assert.equal((await postEvent(base, failedEvent('evt_d1', sub, failedAt))).status, 200);
    assert.ok(dunningStore.get(sub));
    assert.equal((await postEvent(base, subEvent('customer.subscription.deleted', 'evt_d2', sub, 'canceled', failedAt + 600))).status, 200);
    assert.equal(dunningStore.get(sub), undefined, 'deletion clears dunning so no further steps can send');
  });
});

test('duplicate delivery with the same event ID does not duplicate the record or step', async () => {
  await withServer(async (base) => {
    const sub = 'sub_dup_same_id';
    const failedAt = Math.floor(Date.now() / 1000) - 3600;
    const evt = failedEvent('evt_same_id', sub, failedAt);
    assert.equal((await postEvent(base, evt)).status, 200);
    assert.equal((await postEvent(base, evt)).status, 200);
    const record = dunningStore.get(sub);
    assert.ok(record);
    assert.deepEqual(record.stepsSent, [0]);
    assert.equal(record.pastDueSince, failedAt * 1000);
  });
});

test('past_due grace expiry boundary holds at the exact end and lapses after', () => {
  const anchor = 1_700_000_000_000;
  assert.equal(entitlementDuringGrace(anchor, anchor + 7 * DAY, 7).entitled, true);
  assert.equal(entitlementDuringGrace(anchor, anchor + 7 * DAY + 1, 7).entitled, false);
});
