// Failed-payment grace period and dunning notifications.
//
// Before this module, a subscriber whose card failed lost Pro access the
// moment Stripe marked the subscription past_due, and nobody told them.
// Policy now:
//
// - When a subscription enters past_due, the grace clock starts (anchored
//   by the webhook record, or by the end of the last paid period when no
//   webhook record exists, e.g. after a server restart).
// - Entitlement continues during the grace window, which is configurable
//   with BILLING_GRACE_DAYS (default 7, clamped to 0..30).
// - The subscriber is emailed on a fixed step schedule (day 0, day 3,
//   day 7) through a pluggable mailer. Production uses the Resend adapter;
//   the default and test mailer only logs, so tests never send mail.
// - When the grace window ends without payment, entitlement lapses. When
//   the subscription returns to active/trialing, the record is cleared.
//
// State is kept behind the DunningStore interface. The app has no database,
// so the shipped implementation is in-memory: a restart loses the step
// history (a repeated day-0 email is possible if Stripe sends another
// payment_failed event afterwards), but never the entitlement decision,
// which falls back to the paid-period anchor in billingRoutes.

export interface DunningRecord {
  subscriptionId: string;
  customerId: string;
  email: string | null;
  pastDueSince: number; // ms since epoch
  stepsSent: number[]; // day offsets already notified
}

export interface DunningStore {
  get(subscriptionId: string): DunningRecord | undefined;
  set(record: DunningRecord): void;
  delete(subscriptionId: string): void;
  all(): DunningRecord[];
}

export class InMemoryDunningStore implements DunningStore {
  private records = new Map<string, DunningRecord>();
  get(subscriptionId: string): DunningRecord | undefined {
    return this.records.get(subscriptionId);
  }
  set(record: DunningRecord): void {
    this.records.set(record.subscriptionId, record);
  }
  delete(subscriptionId: string): void {
    this.records.delete(subscriptionId);
  }
  all(): DunningRecord[] {
    return [...this.records.values()];
  }
}

export interface DunningEmailInput {
  to: string;
  stepDay: number;
  graceEndsAt: number; // ms since epoch
  subscriptionId: string;
}

export interface DunningMailer {
  sendDunningEmail(input: DunningEmailInput): Promise<void>;
}

// Default mailer: logs the intent and sends nothing. Used whenever Resend
// is not configured, and in tests (a recording mailer is injected there
// instead). This class must never gain a real send path.
export class LogDunningMailer implements DunningMailer {
  async sendDunningEmail(input: DunningEmailInput): Promise<void> {
    console.log(
      '[dunning] notification (log only):',
      `to=${input.to}`,
      `step=day ${input.stepDay}`,
      `subscription=${input.subscriptionId}`,
      `graceEnds=${new Date(input.graceEndsAt).toISOString()}`,
    );
  }
}

// Minimal structural type for the Resend SDK client, so this module does
// not depend on the SDK and tests never construct it.
export interface ResendLikeClient {
  emails: {
    send(args: {
      from: string;
      to: string;
      subject: string;
      html: string;
    }): Promise<{ error: unknown }>;
  };
}

// Resend-ready adapter: same provider and sender the recovery email uses.
// Constructed only when a Resend client exists; never used in tests.
export class ResendDunningMailer implements DunningMailer {
  constructor(
    private client: ResendLikeClient,
    private from: string,
    private appUrl: string,
  ) {}

  async sendDunningEmail(input: DunningEmailInput): Promise<void> {
    const ends = new Date(input.graceEndsAt).toISOString().slice(0, 10);
    const subject =
      input.stepDay === 0
        ? 'Your FishAI Pro payment failed - here is how to fix it'
        : `Reminder: your FishAI Pro payment is still outstanding`;
    const html =
      `<p>We could not collect your FishAI Pro payment.</p>` +
      `<p>Your Pro access continues during a grace period that ends on ${ends}. ` +
      `To keep it without interruption, update your payment method here: ` +
      `<a href="${this.appUrl}">${this.appUrl}</a> and open Manage Subscription.</p>` +
      `<p>If you already fixed this, you can ignore this email.</p>`;
    const { error } = await this.client.emails.send({
      from: this.from,
      to: input.to,
      subject,
      html,
    });
    if (error) throw new Error(`Dunning email failed: ${String(error)}`);
  }
}

export const DUNNING_STEP_DAYS = [0, 3, 7];
export const DEFAULT_GRACE_DAYS = 7;
export const MAX_GRACE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export function graceDaysFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.BILLING_GRACE_DAYS;
  if (raw === undefined || raw === '') return DEFAULT_GRACE_DAYS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_GRACE_DAYS;
  return Math.min(MAX_GRACE_DAYS, Math.max(0, Math.floor(parsed)));
}

export function graceEndsAt(pastDueSince: number, graceDays: number): number {
  return pastDueSince + graceDays * DAY_MS;
}

// The entitlement decision for a past_due subscription: entitled strictly
// until the grace window ends. A null anchor means we cannot prove when
// the grace clock started, so access is not extended.
export function entitlementDuringGrace(
  anchorMs: number | null,
  now: number,
  graceDays: number,
): { entitled: boolean; graceEndsAt: number | null } {
  if (anchorMs === null) return { entitled: false, graceEndsAt: null };
  const ends = graceEndsAt(anchorMs, graceDays);
  return { entitled: now <= ends, graceEndsAt: ends };
}

export function dueSteps(record: DunningRecord, now: number): number[] {
  const elapsedDays = (now - record.pastDueSince) / DAY_MS;
  return DUNNING_STEP_DAYS.filter((day) => elapsedDays >= day && !record.stepsSent.includes(day));
}

// Sends every due notification for one record, marking each step as sent
// only after the mailer accepts it. Returns the steps sent in this pass.
export async function processDunningRecord(
  record: DunningRecord,
  options: { now: number; mailer: DunningMailer; graceDays: number },
): Promise<number[]> {
  const sent: number[] = [];
  for (const step of dueSteps(record, options.now)) {
    if (record.email) {
      await options.mailer.sendDunningEmail({
        to: record.email,
        stepDay: step,
        graceEndsAt: graceEndsAt(record.pastDueSince, options.graceDays),
        subscriptionId: record.subscriptionId,
      });
    } else {
      console.log(
        '[dunning] no email on record; notification skipped:',
        `step=day ${step}`,
        `subscription=${record.subscriptionId}`,
      );
    }
    record.stepsSent.push(step);
    sent.push(step);
  }
  return sent;
}
