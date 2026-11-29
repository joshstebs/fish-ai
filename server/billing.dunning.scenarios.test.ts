import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import Stripe from 'stripe';

// Scenario coverage for the dunning/grace behaviour, exercised through the
// real webhook route with locally signed fixture events. RESEND_API_KEY is
// deliberately unset, so the dunning mailer is the log-only implementation
// and no email can be sent from these tests.
const WEBHOOK_SECRET = 'whsec_fixture_for_local_tests';
delete process.env.RESEND_API_KEY;
process.env.STRIPE_SECRET_KEY = 'sk_test_fixture_not_a_real_key';
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
process.env.FISH_SESSION_SECRET = 'fixture-session-secret-for-local-tests';
process.env.FISH_APP_SECRET = 'fixture-app-secret-for-local-tests';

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

function paymentFailedEvent(eventId: string, subscriptionId: string, createdSeconds: number) {
  return {
    id: eventId,
    object: 'event',
    type: 'invoice.payment_failed',
    created: createdSeconds,
    livemode: false,
    data: {
      object: {
        id: 'in_' + subscriptionId,
        object: 'invoice',
        customer: 'cus_fixture',
        customer_email: 'angler@example.com',
        subscription: subscriptionId,
      },
    },
  };
}

function subscriptionEvent(
  type: string,
  eventId: string,
  subscriptionId: string,
  status: string,
  createdSeconds: number,
) {
  return {
    id: eventId,
    object: 'event',
    type,
    created: createdSeconds,
    livemode: false,
    data: {
      object: {
        id: subscriptionId,
        object: 'subscription',
        customer: 'cus_fixture',
        status,
        items: { object: 'list', data: [] },
      },
    },
  };
}

test('recovery during grace: the record clears on active and the grace clock never reset', async () => {
  await withServer(async (base) => {
    const sub = 'sub_recovery_fixture';
    const failedAt = Math.floor(Date.now() / 1000) - 3600; // failed an hour ago

    const failed = await postEvent(base, paymentFailedEvent('evt_recovery_failed', sub, failedAt));
    assert.equal(failed.status, 200);
    const record = dunningStore.get(sub);
    assert.ok(record, 'payment failure opens a dunning record');
    assert.equal(record.pastDueSince, failedAt * 1000);
    assert.deepEqual(record.stepsSent, [0]);

    // While past_due inside the window, the entitlement helper keeps access:
    // the anchor the webhook recorded entitles the subscriber mid-grace.
    assert.equal(entitlementDuringGrace(record.pastDueSince, failedAt * 1000 + 6 * DAY, 7).entitled, true);

    // A past_due subscription update must not reset the grace clock or
    // duplicate the record.
    const stillPastDue = await postEvent(
      base,
      subscriptionEvent('customer.subscription.updated', 'evt_recovery_pastdue', sub, 'past_due', failedAt + 600),
    );
    assert.equal(stillPastDue.status, 200);
    assert.equal(dunningStore.get(sub)?.pastDueSince, failedAt * 1000);
    assert.deepEqual(dunningStore.get(sub)?.stepsSent, [0]);

    // Payment recovered: the subscription returns to active and dunning stops.
    const recovered = await postEvent(
      base,
      subscriptionEvent('customer.subscription.updated', 'evt_recovery_active', sub, 'active', failedAt + 1200),
    );
    assert.equal(recovered.status, 200);
    assert.equal(dunningStore.get(sub), undefined);
  });
});

test('a second payment_failed event with a new event id does not re-anchor or re-notify', async () => {
  await withServer(async (base) => {
    const sub = 'sub_duplicate_fixture';
    const firstAt = Math.floor(Date.now() / 1000) - 3600;
    const secondAt = firstAt + 1800;

    assert.equal((await postEvent(base, paymentFailedEvent('evt_dup_first', sub, firstAt))).status, 200);
    assert.deepEqual(dunningStore.get(sub)?.stepsSent, [0]);

    // Stripe may deliver a distinct event for the same failure (new id,
    // later created). The record is keyed by subscription, so nothing resets.
    assert.equal((await postEvent(base, paymentFailedEvent('evt_dup_second', sub, secondAt))).status, 200);
    const record = dunningStore.get(sub);
    assert.ok(record);
    assert.equal(record.pastDueSince, firstAt * 1000);
    assert.deepEqual(record.stepsSent, [0]);
    assert.equal(dunningStore.all().filter((r) => r.subscriptionId === sub).length, 1);
  });
});

test('entitlement lapses exactly at the grace boundary', () => {
  const anchor = 1_700_000_000_000;
  const ends = anchor + 7 * DAY;
  assert.equal(entitlementDuringGrace(anchor, ends, 7).entitled, true);
  assert.equal(entitlementDuringGrace(anchor, ends + 1, 7).entitled, false);
  assert.equal(entitlementDuringGrace(anchor, ends + 1, 7).graceEndsAt, ends);
});

test('cancelling during grace clears the dunning record', async () => {
  await withServer(async (base) => {
    const sub = 'sub_cancel_fixture';
    const failedAt = Math.floor(Date.now() / 1000) - 3600;

    assert.equal((await postEvent(base, paymentFailedEvent('evt_cancel_failed', sub, failedAt))).status, 200);
    assert.ok(dunningStore.get(sub), 'record exists while past_due');

    const deleted = await postEvent(
      base,
      subscriptionEvent('customer.subscription.deleted', 'evt_cancel_deleted', sub, 'canceled', failedAt + 600),
    );
    assert.equal(deleted.status, 200);
    // The record is gone, so no further dunning steps can be processed for
    // this subscription; a canceled subscription is not past_due, so the
    // entitlement lookup never reaches the grace path for it.
    assert.equal(dunningStore.get(sub), undefined);
  });
});

test('healthy subscribers never gain a dunning record', async () => {
  await withServer(async (base) => {
    const sub = 'sub_healthy_fixture';
    const now = Math.floor(Date.now() / 1000);

    assert.equal(
      (await postEvent(base, subscriptionEvent('customer.subscription.created', 'evt_healthy_created', sub, 'trialing', now))).status,
      200,
    );
    assert.equal(
      (await postEvent(base, subscriptionEvent('customer.subscription.updated', 'evt_healthy_active', sub, 'active', now))).status,
      200,
    );
    // No past_due transition means no record, no anchor, no behaviour change
    // for existing subscribers.
    assert.equal(dunningStore.get(sub), undefined);
  });
});
