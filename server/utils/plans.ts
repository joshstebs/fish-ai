// Subscription plan configuration.
//
// Monthly is the original live plan (STRIPE_PRICE_ID, $7.99 CAD/month with a
// 7-day trial). Annual ($79.90 CAD/year, no trial) is opt-in and inert until
// the owner creates the annual price in Stripe and sets
// STRIPE_PRICE_ID_ANNUAL: while the variable is unset, the annual option is
// hidden in the UI and rejected at checkout, so deploying this code changes
// nothing in production on its own. No live Stripe product or price is
// created or modified by this code.
//
// Existing subscribers are never migrated: Stripe keeps the price snapshot
// on their current subscription, and entitlement is based on subscription
// status, not on which price the subscription carries.

export type PlanId = 'monthly' | 'annual';

export interface PlanOption {
  plan: PlanId;
  available: boolean;
  trialDays: number;
}

export const MONTHLY_TRIAL_DAYS = 7;
export const ANNUAL_PRICE_CAD = 79.9;

export function monthlyPriceId(env: NodeJS.ProcessEnv = process.env): string {
  return env.STRIPE_PRICE_ID || '';
}

export function annualPriceId(env: NodeJS.ProcessEnv = process.env): string {
  return env.STRIPE_PRICE_ID_ANNUAL || '';
}

export function planOptions(env: NodeJS.ProcessEnv = process.env): PlanOption[] {
  return [
    { plan: 'monthly', available: !!monthlyPriceId(env), trialDays: MONTHLY_TRIAL_DAYS },
    { plan: 'annual', available: !!annualPriceId(env), trialDays: 0 },
  ];
}

export type CheckoutResolution =
  | { ok: true; plan: PlanId; priceId: string; trialDays: number }
  | { ok: false; code: 'INVALID_PLAN' | 'PLAN_UNAVAILABLE'; error: string };

export function resolveCheckoutPrice(
  planInput: unknown,
  env: NodeJS.ProcessEnv = process.env,
): CheckoutResolution {
  const plan = planInput === undefined || planInput === null || planInput === '' ? 'monthly' : planInput;
  if (plan !== 'monthly' && plan !== 'annual') {
    return { ok: false, code: 'INVALID_PLAN', error: 'Unknown subscription plan.' };
  }
  const option = planOptions(env).find((o) => o.plan === plan)!;
  if (!option.available) {
    return {
      ok: false,
      code: 'PLAN_UNAVAILABLE',
      error:
        plan === 'annual'
          ? 'The annual plan is not available yet.'
          : 'Billing is not fully configured.',
    };
  }
  return {
    ok: true,
    plan,
    priceId: plan === 'monthly' ? monthlyPriceId(env) : annualPriceId(env),
    trialDays: option.trialDays,
  };
}

// Which plan a Stripe price ID belongs to, or null when the price is not one
// of the configured FishAI prices. Used by the webhook handler so annual and
// monthly subscriptions are both recognised; entitlement itself stays
// status-based, so both plans entitle identically.
export function planForPriceId(
  priceId: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): PlanId | null {
  if (!priceId) return null;
  const monthly = monthlyPriceId(env);
  if (monthly && priceId === monthly) return 'monthly';
  const annual = annualPriceId(env);
  if (annual && priceId === annual) return 'annual';
  return null;
}
