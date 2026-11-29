import assert from 'node:assert/strict';
import test from 'node:test';
import {
  entitlementDuringGrace,
  graceDaysFromEnv,
  processDunningRecord,
  type DunningMailer,
  type DunningRecord,
} from './dunning.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = 1_700_000_000_000;

function recordingMailer() {
  const sent: { to: string; stepDay: number }[] = [];
  const mailer: DunningMailer = {
    async sendDunningEmail(input) {
      sent.push({ to: input.to, stepDay: input.stepDay });
    },
  };
  return { mailer, sent };
}

function record(pastDueSince = T0): DunningRecord {
  return {
    subscriptionId: 'sub_fixture',
    customerId: 'cus_fixture',
    email: 'angler@example.com',
    pastDueSince,
    stepsSent: [],
  };
}

test('grace configuration: default 7 days, env override, clamping, junk falls back', () => {
  assert.equal(graceDaysFromEnv({} as NodeJS.ProcessEnv), 7);
  assert.equal(graceDaysFromEnv({ BILLING_GRACE_DAYS: '3' } as NodeJS.ProcessEnv), 3);
  assert.equal(graceDaysFromEnv({ BILLING_GRACE_DAYS: '0' } as NodeJS.ProcessEnv), 0);
  assert.equal(graceDaysFromEnv({ BILLING_GRACE_DAYS: '99' } as NodeJS.ProcessEnv), 30);
  assert.equal(graceDaysFromEnv({ BILLING_GRACE_DAYS: 'soon' } as NodeJS.ProcessEnv), 7);
});

test('grace keeps access during the window', () => {
  const result = entitlementDuringGrace(T0, T0 + 6 * DAY, 7);
  assert.equal(result.entitled, true);
  assert.equal(result.graceEndsAt, T0 + 7 * DAY);
});

test('access lapses once the grace window expires without payment', () => {
  assert.equal(entitlementDuringGrace(T0, T0 + 7 * DAY + 1, 7).entitled, false);
  assert.equal(entitlementDuringGrace(T0, T0 + 30 * DAY, 7).entitled, false);
  // A zero-day configuration means no grace at all.
  assert.equal(entitlementDuringGrace(T0, T0 + 1, 0).entitled, false);
  // No anchor, no extension: we cannot prove when the clock started.
  assert.equal(entitlementDuringGrace(null, T0, 7).entitled, false);
});

test('the configured grace length is respected', () => {
  assert.equal(entitlementDuringGrace(T0, T0 + 4 * DAY, 3).entitled, false);
  assert.equal(entitlementDuringGrace(T0, T0 + 4 * DAY, 14).entitled, true);
});

test('notifications are attempted once per dunning step (day 0, 3, 7)', async () => {
  const { mailer, sent } = recordingMailer();
  const rec = record();

  // Day 0: only the first step is due, and reprocessing sends nothing new.
  assert.deepEqual(await processDunningRecord(rec, { now: T0, mailer, graceDays: 7 }), [0]);
  assert.deepEqual(await processDunningRecord(rec, { now: T0 + DAY, mailer, graceDays: 7 }), []);

  // Day 3 step fires once; day 7 step fires once; then silence.
  assert.deepEqual(await processDunningRecord(rec, { now: T0 + 3 * DAY, mailer, graceDays: 7 }), [3]);
  assert.deepEqual(await processDunningRecord(rec, { now: T0 + 7 * DAY, mailer, graceDays: 7 }), [7]);
  assert.deepEqual(await processDunningRecord(rec, { now: T0 + 9 * DAY, mailer, graceDays: 7 }), []);

  assert.deepEqual(
    sent.map((s) => s.stepDay),
    [0, 3, 7],
  );
  assert.ok(sent.every((s) => s.to === 'angler@example.com'));
});

test('a record first processed late sends every overdue step exactly once', async () => {
  const { mailer, sent } = recordingMailer();
  const rec = record();
  assert.deepEqual(await processDunningRecord(rec, { now: T0 + 8 * DAY, mailer, graceDays: 7 }), [0, 3, 7]);
  assert.deepEqual(await processDunningRecord(rec, { now: T0 + 8 * DAY, mailer, graceDays: 7 }), []);
  assert.equal(sent.length, 3);
});

test('a failed send does not mark the step as sent', async () => {
  const failing: DunningMailer = {
    async sendDunningEmail() {
      throw new Error('provider down');
    },
  };
  const rec = record();
  await assert.rejects(processDunningRecord(rec, { now: T0, mailer: failing, graceDays: 7 }));
  assert.deepEqual(rec.stepsSent, []);
});
