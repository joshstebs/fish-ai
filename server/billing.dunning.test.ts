import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import Stripe from 'stripe';

// Exercise the real webhook route with locally signed fixture events.
// RESEND_API_KEY is deliberately unset, so the dunning mailer is the
// log-only implementation and no email can be sent from this test.
const WEBHOOK_SECRET = 'whsec_fixture_for_local_tests';
delete process.env.RESEND_API_KEY;
process.env.STRIPE_SECRET_KEY = 'sk_test_fixture_not_a_real_key';
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
process.env.FISH_SESSION_SECRET = 'fixture-session-secret-for-local-tests';
process.env.FISH_APP_SECRET = 'fixture-app-secret-for-local-tests';

const { app } = await import('./app.js');
const { dunningStore } = await import('./routes/billingRoutes.js');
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

async function postEvent(base: string, event: Record<string, unknown>) {
  const payload = JSON.stringify(event);
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return fetch(base + '/api/billing/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': header },
    body: payload,
  });
}

function paymentFailedEvent(createdSeconds: number) {
  return {
    id: 'evt_failed_fixture',
    object: 'event',
    type: 'invoice.payment_failed',
    created: createdSeconds,
    livemode: false,
    data: {
      object: {
        id: 'in_fixture',
        object: 'invoice',
        customer: 'cus_fixture',
        customer_email: 'angler@example.com',
        subscription: 'sub_dunning_fixture',
      },
    },
  };
}

function subscriptionUpdatedEvent(status: string) {
  return {
    id: 'evt_sub_fixture',
    object: 'event',
    type: 'customer.subscription.updated',
    created: 1_700_100_000,
    livemode: false,
    data: {
      object: {
        id: 'sub_dunning_fixture',
        object: 'subscription',
        customer: 'cus_fixture',
        status,
        items: { object: 'list', data: [] },
      },
    },
  };
}

test('invoice.payment_failed opens a dunning record and attempts the day-0 notification', async () => {
  await withServer(async (base) => {
    const created = Math.floor(Date.now() / 1000);
    const response = await postEvent(base, paymentFailedEvent(created));
    assert.equal(response.status, 200);

    const record = dunningStore.get('sub_dunning_fixture');
    assert.ok(record, 'a dunning record exists');
    assert.equal(record.pastDueSince, created * 1000);
    assert.equal(record.email, 'angler@example.com');
    // Step 0 was processed in this pass (log mailer), exactly once.
    assert.deepEqual(record.stepsSent, [0]);

    // A retry event for the same failure must not re-notify step 0.
    const again = await postEvent(base, paymentFailedEvent(created));
    assert.equal(again.status, 200);
    assert.deepEqual(dunningStore.get('sub_dunning_fixture')?.stepsSent, [0]);
  });
});

test('a subscription returning to active clears its dunning record', async () => {
  await withServer(async (base) => {
    const response = await postEvent(base, subscriptionUpdatedEvent('active'));
    assert.equal(response.status, 200);
    assert.equal(dunningStore.get('sub_dunning_fixture'), undefined);
  });
});
