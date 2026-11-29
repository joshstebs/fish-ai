import { Router } from 'express';
import Stripe from 'stripe';
import { Resend } from 'resend';
import { rateLimit, rateLimitHeaders } from '../utils/rateLimit.js';
import {
  SUBSCRIBER_COOKIE,
  cookieSession,
  issueSession,
  sessionConfigured,
  sessionCookie,
  verifySession,
} from '../utils/session.js';
import { planForPriceId, planOptions, resolveCheckoutPrice } from '../utils/plans.js';
import {
  LogDunningMailer,
  ResendDunningMailer,
  createDunningStore,
  entitlementDuringGrace,
  graceDaysFromEnv,
  processDunningRecord,
  type DunningMailer,
  type DunningStore,
} from '../utils/dunning.js';

export const billingRouter = Router();

const stripe: Stripe | null = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;
export const billingStripe: Stripe | null = stripe;
const resend: Resend | null = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

const PRICE_ID = process.env.STRIPE_PRICE_ID || '';
// Per-plan trial lengths live in server/utils/plans.ts.
const APP_URL = (process.env.APP_URL || 'https://fishai.shop').replace(/\/$/, '');
const RESEND_FROM = process.env.RESEND_FROM || 'FishAI <onboarding@resend.dev>';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUBSCRIBER_TTL_SECONDS = 7 * 24 * 60 * 60;
const RECOVERY_TTL_SECONDS = 10 * 60;

function isEntitled(sub: Stripe.Subscription): boolean {
  return sub.status === 'trialing' || sub.status === 'active';
}

// Dunning state for failed payments (see server/utils/dunning.ts). Exported
// so tests can observe the records the webhook handler creates. File-backed
// when DUNNING_STORE_FILE is set, so restarts keep the records.
export const dunningStore: DunningStore = createDunningStore();

function dunningMailer(): DunningMailer {
  return resend
    ? new ResendDunningMailer(resend, RESEND_FROM, APP_URL)
    : new LogDunningMailer();
}

interface EntitlementResult {
  entitled: boolean;
  // The entitled subscription when entitled; otherwise the most relevant
  // subscription for display (e.g. a lapsed past_due one), or null.
  subscription: Stripe.Subscription | null;
  // ms since epoch when the failed-payment grace window ends, when the
  // entitlement comes from that grace window; otherwise null.
  graceEndsAt: number | null;
}

async function lookupEntitlement(customerId: string): Promise<EntitlementResult> {
  if (!stripe || !customerId) return { entitled: false, subscription: null, graceEndsAt: null };
  try {
    const subscriptions = await stripe.subscriptions.list({
      customer: customerId,
      status: 'all',
      limit: 10,
    });
    const subscription = subscriptions.data.find(isEntitled) || null;
    if (subscription) return { entitled: true, subscription, graceEndsAt: null };

    // Failed payment: keep access during the configured grace window. The
    // anchor is the webhook's dunning record when one exists, and the end
    // of the last paid period otherwise (that is when payment fell due),
    // so a server restart cannot silently end or extend the grace.
    const pastDue = subscriptions.data.find((sub) => sub.status === 'past_due') || null;
    if (pastDue) {
      const record = dunningStore.get(pastDue.id);
      const periodEnd = (pastDue as any).current_period_end;
      const anchor = record
        ? record.pastDueSince
        : typeof periodEnd === 'number'
          ? periodEnd * 1000
          : null;
      const grace = entitlementDuringGrace(anchor, Date.now(), graceDaysFromEnv());
      if (grace.entitled) {
        return { entitled: true, subscription: pastDue, graceEndsAt: grace.graceEndsAt };
      }
      return { entitled: false, subscription: pastDue, graceEndsAt: null };
    }
    return { entitled: false, subscription: null, graceEndsAt: null };
  } catch (error) {
    console.error('Stripe entitlement check failed:', error instanceof Error ? error.message : error);
    return { entitled: false, subscription: null, graceEndsAt: null };
  }
}

// Public helper for the AI entitlement gate. A caller-supplied customer ID
// must never reach this function; only signed cookieSession claims can.
export async function customerIsEntitled(customerId: string): Promise<boolean> {
  return (await lookupEntitlement(customerId)).entitled;
}

function clientIp(req: any): string {
  return (
    (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
    req.socket?.remoteAddress ||
    'unknown'
  );
}

function enforceLimit(
  req: any,
  res: any,
  label: string,
  identity: string,
  limit: number,
  windowMs: number,
): boolean {
  const key = `${label}:${clientIp(req)}:${identity.toLowerCase()}`;
  const result = rateLimit(key, limit, windowMs);
  for (const [name, value] of Object.entries(rateLimitHeaders(result))) {
    res.setHeader(name, value);
  }
  if (!result.ok) {
    res.status(429).json({
      error: 'Too many requests. Try again later.',
      code: 'RATE_LIMITED',
      retryAfterSeconds: Math.ceil(result.retryAfterMs / 1000),
    });
    return false;
  }
  return true;
}

function statusPayload(result: EntitlementResult) {
  const subscription = result.subscription;
  return {
    authenticated: true,
    entitled: result.entitled,
    status: subscription?.status || 'none',
    trialEndsAt: subscription?.trial_end ?? null,
    periodEnd: subscription ? ((subscription as any).current_period_end ?? null) : null,
    inGracePeriod: result.entitled && result.graceEndsAt !== null,
    graceEndsAt: result.graceEndsAt ? Math.floor(result.graceEndsAt / 1000) : null,
  };
}

function setSubscriberCookie(res: any, customerId: string) {
  const token = issueSession('subscriber', customerId, SUBSCRIBER_TTL_SECONDS);
  res.setHeader('Set-Cookie', sessionCookie(SUBSCRIBER_COOKIE, token, SUBSCRIBER_TTL_SECONDS));
}

// Which plans the subscribe UI may offer. The annual plan reports
// available:false until STRIPE_PRICE_ID_ANNUAL is set, so the UI hides it
// and nothing changes for the live monthly plan.
billingRouter.get('/plans', (_req, res) => {
  return res.json({ plans: planOptions() });
});

billingRouter.post('/checkout', async (req, res) => {
  if (!stripe || !PRICE_ID || !sessionConfigured()) {
    return res.status(503).json({
      error: 'Billing is not fully configured.',
      code: 'BILLING_NOT_CONFIGURED',
    });
  }

  const resolution = resolveCheckoutPrice(req.body?.plan);
  if (!resolution.ok) {
    return res.status(resolution.code === 'INVALID_PLAN' ? 400 : 503).json({
      error: resolution.error,
      code: resolution.code,
    });
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'A valid email address is required.' });
  }
  if (!enforceLimit(req, res, 'checkout', email, 5, 60 * 60_000)) return;

  try {
    const matches = (await stripe.customers.list({ email, limit: 10 })).data;
    let customer = matches[0] || null;

    for (const candidate of matches) {
      const { entitled } = await lookupEntitlement(candidate.id);
      if (entitled) {
        return res.status(409).json({
          error: 'An active FishAI subscription already exists for this email. Use secure account recovery instead of starting a second subscription.',
          code: 'ACCOUNT_EXISTS',
        });
      }
    }

    if (!customer) {
      customer = await stripe.customers.create({
        email,
        metadata: { app: 'fishai' },
      });
    }

    const checkout = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customer.id,
      line_items: [{ price: resolution.priceId, quantity: 1 }],
      subscription_data: {
        // The trial applies to the monthly plan only; the annual plan is
        // offered without a trial by design.
        ...(resolution.trialDays > 0 ? { trial_period_days: resolution.trialDays } : {}),
        metadata: { app: 'fishai', plan: resolution.plan },
      },
      metadata: { app: 'fishai' },
      success_url: `${APP_URL}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${APP_URL}/?checkout=canceled`,
      allow_promotion_codes: true,
    }, {
      // Retries and double-clicks inside a 10-minute window reuse the same
      // Stripe idempotency key, so they cannot create duplicate checkout
      // sessions for the same customer and plan.
      idempotencyKey: `fishai_checkout_${customer.id}_${resolution.plan}_${Math.floor(Date.now() / (10 * 60_000))}`,
    });

    if (!checkout.url) throw new Error('Stripe did not return a checkout URL.');
    return res.json({ url: checkout.url });
  } catch (error) {
    console.error('Stripe checkout failed:', error instanceof Error ? error.message : error);
    return res.status(500).json({ error: 'Could not start checkout. Please try again.' });
  }
});

billingRouter.post('/claim', async (req, res) => {
  if (!stripe || !sessionConfigured()) {
    return res.status(503).json({ error: 'Billing is not configured.' });
  }

  const sessionId = String(req.body?.sessionId || '');
  if (!/^cs_(test_|live_)?[A-Za-z0-9_]+$/.test(sessionId) || sessionId.length > 255) {
    return res.status(400).json({ error: 'Invalid checkout session.' });
  }
  if (!enforceLimit(req, res, 'claim', sessionId.slice(0, 32), 10, 15 * 60_000)) return;

  try {
    const checkout = await stripe.checkout.sessions.retrieve(sessionId);
    const customerId = typeof checkout.customer === 'string' ? checkout.customer : checkout.customer?.id;
    if (
      checkout.mode !== 'subscription' ||
      checkout.status !== 'complete' ||
      checkout.metadata?.app !== 'fishai' ||
      !customerId
    ) {
      return res.status(403).json({ error: 'This checkout session cannot authorize FishAI.' });
    }

    const result = await lookupEntitlement(customerId);
    if (!result.entitled || !result.subscription) {
      return res.status(402).json({
        error: 'An active subscription or trial was not found.',
        code: 'SUBSCRIPTION_REQUIRED',
      });
    }

    setSubscriberCookie(res, customerId);
    return res.json(statusPayload(result));
  } catch (error) {
    console.error('Checkout claim failed:', error instanceof Error ? error.message : error);
    return res.status(400).json({ error: 'Could not verify checkout.' });
  }
});

billingRouter.get('/status', async (req, res) => {
  const claims = cookieSession(req, SUBSCRIBER_COOKIE, ['subscriber']);
  if (!claims) {
    return res.status(401).json({
      entitled: false,
      status: 'none',
      trialEndsAt: null,
      periodEnd: null,
      code: 'SESSION_REQUIRED',
    });
  }

  const result = await lookupEntitlement(claims.sub);
  // Inactive customers retain secure access to Stripe's portal for invoices/cancellation.
  setSubscriberCookie(res, claims.sub);
  return res.json(statusPayload(result));
});

billingRouter.post('/portal', async (req, res) => {
  const claims = cookieSession(req, SUBSCRIBER_COOKIE, ['subscriber']);
  if (!claims) return res.status(401).json({ error: 'A secure subscriber session is required.' });
  if (!stripe) return res.status(503).json({ error: 'Billing is not configured.' });

  try {
    // A valid signed session, not an untrusted customer ID, authorizes the portal.
    // Stripe remains authoritative for the existence of the customer.
    await stripe.customers.retrieve(claims.sub);
    const portal = await stripe.billingPortal.sessions.create({
      customer: claims.sub,
      return_url: `${APP_URL}/`,
    });
    return res.json({ url: portal.url });
  } catch (error) {
    console.error('Stripe portal failed:', error instanceof Error ? error.message : error);
    return res.status(500).json({ error: 'Could not open the billing portal.' });
  }
});

billingRouter.post('/recovery', async (req, res) => {
  if (!stripe || !resend || !sessionConfigured()) {
    return res.status(503).json({
      error: 'Secure email recovery is not configured.',
      code: 'RECOVERY_NOT_CONFIGURED',
    });
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'A valid email address is required.' });
  }
  if (!enforceLimit(req, res, 'recovery', email, 3, 60 * 60_000)) return;

  const generic = {
    ok: true,
    message: 'If an active FishAI subscription exists for that email, a secure sign-in link has been sent.',
  };

  try {
    const customers = (await stripe.customers.list({ email, limit: 10 })).data;
    let existingCustomer: Stripe.Customer | null = null;
    for (const customer of customers) {
      // Allow former subscribers to regain portal access for cancellation/invoices.
      const subscriptions = await stripe.subscriptions.list({ customer: customer.id, status: 'all', limit: 1 });
      if (subscriptions.data.length > 0) { existingCustomer = customer; break; }
    }
    if (!existingCustomer) return res.json(generic);
    const recoveryToken = issueSession('recovery', existingCustomer.id, RECOVERY_TTL_SECONDS);
    const url = `${APP_URL}/?billing_recovery=${encodeURIComponent(recoveryToken)}`;
    const { error } = await resend.emails.send({
      from: RESEND_FROM,
      to: email,
      subject: 'Your secure FishAI sign-in link',
      html: `<p>Your secure FishAI sign-in link is valid for 10 minutes:</p><p><a href="${url}">Sign in to FishAI</a></p><p>If you did not request this, ignore this email.</p>`,
    });
    if (error) console.error('Recovery email failed:', error);
  } catch (error) {
    console.error('Recovery request failed:', error instanceof Error ? error.message : error);
  }

  return res.json(generic);
});

billingRouter.post('/recover-claim', async (req, res) => {
  if (!stripe || !sessionConfigured()) {
    return res.status(503).json({ error: 'Billing is not configured.' });
  }

  const token = String(req.body?.token || '');
  const claims = verifySession(token, ['recovery']);
  if (!claims) {
    return res.status(401).json({ error: 'This recovery link is invalid or expired.' });
  }

  const result = await lookupEntitlement(claims.sub);
  // Recovery proves email ownership and is allowed for canceled subscriptions too.
  setSubscriberCookie(res, claims.sub);
  return res.json(statusPayload(result));
});

billingRouter.post('/webhook', async (req, res) => {
  const sig = req.get('stripe-signature') || '';
  const secret = process.env.STRIPE_WEBHOOK_SECRET || '';
  const sandboxSecret = process.env.STRIPE_SANDBOX_WEBHOOK_SECRET || '';
  if (!stripe || (!secret && !sandboxSecret)) {
    return res.status(501).json({ error: 'Webhook is not configured.' });
  }
  let event: Stripe.Event;
  try {
    const raw = (req as any).rawBody as Buffer | undefined;
    const body = raw ?? Buffer.from('');
    try {
      if (!secret) throw new Error('Primary webhook signing secret is not configured.');
      event = stripe.webhooks.constructEvent(body, sig, secret);
    } catch (primaryError) {
      if (!sandboxSecret) throw primaryError;
      // Sandbox destinations have their own signing secret, independent of the
      // API key used for customer billing. This sink only logs and acknowledges.
      event = stripe.webhooks.constructEvent(body, sig, sandboxSecret);
      if (event.livemode !== false) {
        throw new Error('Sandbox signing secret cannot authenticate live events.');
      }
    }
  } catch (err: any) {
    console.error('webhook signature verification failed:', err?.message);
    return res.status(400).json({ error: 'Signature verification failed.' });
  }
  console.log('stripe webhook:', event.type, event.id);
  if (
    event.type === 'customer.subscription.created' ||
    event.type === 'customer.subscription.updated' ||
    event.type === 'customer.subscription.deleted'
  ) {
    // Recognise which plan the subscription carries. Entitlement is a live,
    // status-based lookup (see lookupEntitlement), so monthly and annual
    // subscriptions entitle identically; this is how the annual price is
    // accounted for in webhook processing.
    const subscription = event.data.object as Stripe.Subscription;
    const priceId = subscription.items?.data?.[0]?.price?.id;
    console.log(
      'stripe webhook subscription:',
      subscription.id,
      subscription.status,
      'plan:',
      planForPriceId(priceId) ?? 'unknown',
    );
  }
  // Failed-payment dunning. Processing errors are logged, never failed
  // back to Stripe: the entitlement lookup independently applies the grace
  // window from the paid-period anchor, so a missed notification pass does
  // not change anyone's access.
  try {
    if (event.type === 'invoice.payment_failed') {
      const invoice = event.data.object as Stripe.Invoice;
      const rawSubscription = (invoice as any).subscription as
        | string
        | { id: string }
        | undefined;
      const subscriptionId =
        typeof rawSubscription === 'string' ? rawSubscription : rawSubscription?.id;
      if (subscriptionId) {
        let record = dunningStore.get(subscriptionId);
        if (!record) {
          record = {
            subscriptionId,
            customerId: String(invoice.customer ?? ''),
            email: invoice.customer_email ?? null,
            pastDueSince: event.created * 1000,
            stepsSent: [],
          };
          dunningStore.set(record);
        } else if (!record.email && invoice.customer_email) {
          record.email = invoice.customer_email;
          dunningStore.set(record);
        }
        await processDunningRecord(record, {
          now: Date.now(),
          mailer: dunningMailer(),
          graceDays: graceDaysFromEnv(),
        });
        dunningStore.set(record);
      }
    } else if (
      event.type === 'customer.subscription.created' ||
      event.type === 'customer.subscription.updated'
    ) {
      const subscription = event.data.object as Stripe.Subscription;
      if (subscription.status === 'active' || subscription.status === 'trialing') {
        dunningStore.delete(subscription.id);
      } else if (subscription.status === 'past_due' && !dunningStore.get(subscription.id)) {
        dunningStore.set({
          subscriptionId: subscription.id,
          customerId: String(subscription.customer ?? ''),
          email: null,
          pastDueSince: event.created * 1000,
          stepsSent: [],
        });
      }
    } else if (event.type === 'customer.subscription.deleted') {
      dunningStore.delete((event.data.object as Stripe.Subscription).id);
    }
  } catch (error) {
    console.error('dunning processing failed:', error instanceof Error ? error.message : error);
  }
  res.json({ received: true });
});
