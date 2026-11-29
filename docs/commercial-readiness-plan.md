# FishAI commercial readiness plan

**Review date:** 2026-11-29  
**Live status:** `https://fishai.shop` returned HTTP 402 (`DEPLOYMENT_DISABLED`) during this review. Production signup, checkout, customer journeys, billing and live SEO could not be tested.

## What exists today

- FishAI is a Vite/React app with an Express API. Its core fishing tools, local logbook, spots, insight views, solunar calculations, tackle tools and beginner content form the free product.
- The current app code presents FishAI Pro as AI catch-photo estimation for $7.99 CAD/month after a 7-day trial. The checkout provider's live price and trial were not independently verified because the production deployment is disabled.
- User records are stored in browser local storage. The repository describes spot privacy controls, and logbook CSV export exists. Cross-device sync and recoverable cloud backup are not currently part of the product.
- PR #64 is an open draft that adds annual-plan support behind `STRIPE_PRICE_ID_ANNUAL`, failed-payment grace handling, quota/rate-limit protections and checkout hardening. It does not activate a new price. Its durable quota and email-state limitations need a deployment design before production use.

## Recommended customer and revenue path

1. **Restore production access before acquisition spend.** Resolve the Vercel team/deployment pause, then smoke-test registration, the app, checkout cancellation, trial terms and subscription management. Until this works, acquisition sends people to a dead funnel.
2. **Measure activation before broad marketing.** Track privacy-safe counts for first report created, first catch logged, second session within 7 days, and Pro trial started. Keep location and catch details out of analytics. Use the results to find whether the report or logbook best brings anglers back.
3. **Keep the current simple paid offer while validating it.** The app's $7.99 CAD monthly price and 7-day trial are a usable test, not proof of willingness to pay. Show CAD, trial duration, renewal price and cancellation path together before checkout. Keep the annual option hidden until its Stripe price, test-mode checkout and cancellation path are verified. PR #64's proposed $79.90 CAD/year is a candidate, not an active offer.
4. **Prioritize cross-device backup/sync as the next recurring-value feature.** Browser-only records are vulnerable to device loss and do not follow anglers between a phone and desktop. Design opt-in encrypted backup, restore preview, conflict handling, export/delete controls and data-isolation tests. Do not put basic catch logging, privacy controls or data export behind a paywall.
5. **Add premium insight only after adequate personal data exists.** A trip-to-trip comparison or saved conditions report could build on the existing logbook. Clearly show sample counts and avoid presenting correlations as causal fishing predictions. Keep standard personal insights available free.
6. **Control AI cost per paid account.** Preserve the existing estimate confidence and uncertainty messaging, reserve provider budget for every retry/fallback, and disclose any usage cap before upload. Do not advertise unlimited AI while provider quota protection is only in-memory or single-instance.

## Suggested feature boundary

| Free core | FishAI Pro candidate |
| --- | --- |
| Manual catch logbook, spot notes and CSV export | AI catch-photo estimates (current paid feature) |
| Basic weather, solunar timing and tackle tools | Opt-in encrypted backup and sync across devices (proposed) |
| Beginner guides and safety/regulation links | Advanced personal trip comparisons after a useful sample size (proposed) |
| Privacy controls, data export and account/data deletion | Optional automated trip brief, only if it can run within an explicit cost budget (later) |

Keep data portability and legal/safety information accessible without payment. Avoid expanding the paid boundary until the app has reliable customer identity, sync, recoverability and quota enforcement.

## Agensi marketplace test

Agensi is a low-cost way to test a one-time digital product, not recurring FishAI Pro revenue. Its current creator guidance supports a single ZIP with `SKILL.md`, a new-listing security scan and human review; creators keep 70% of net sales. A payout method is required for a paid listing. Listing text must not direct buyers to FishAI's website, GitHub or another external checkout. A proposed one-time $5 price is high enough for card purchase; tool charges, if any, would be separate and do not accrue to the creator.

The prepared **Great Lakes Fishing Trip Planner** skill is self-contained, asks anglers for their water, target species, trip window, access style, gear and conditions, and returns a practical plan plus explicit unknowns and safety checks. It does not require the FishAI service, an API key, or a live-data tool. This makes it usable on the marketplace, while keeping FishAI product upsell out of the marketplace listing. The package is prepared for review; it has not been uploaded, listed or sold.

## Reusable code assessment

- Best fit is already in FishAI: its local logbook, user-specific insights, solunar calculation, spot privacy model and catch-photo confidence flow.
- A prior SportsEdge quota pattern was independently reimplemented for FishAI in PR #64; continue to keep provider-specific code and account budgets isolated between products.
- Existing forked projects are mostly unrelated frameworks or infrastructure. A broad editor, crawler, or scheduling product would add weight without making the main fishing workflow materially better. Revisit a small booking integration only if charter operators become a defined customer segment.

## Search and growth changes in this release

- Corrected the software structured-data price currency to CAD and made the premium scope match the current app boundary.
- Removed a self-awarded “best app” claim from the homepage FAQ schema and updated public LLM-readable summaries to describe the product without comparative superiority claims.
- Added an onboarding escape hatch so a new visitor can open the logbook without granting location or selecting a home water. The live report still requires a chosen waterbody.

## Release gates

- Confirm production is live and re-run core app, mobile and checkout checks without completing any real purchase.
- Verify the exact Stripe currency, monthly amount, trial and customer-portal actions in a safe test environment.
- Resolve durable quota storage before enabling shared AI provider keys across serverless instances.
- Review the Agensi package and listing fields, confirm creator payout setup, then decide separately whether to submit.
- Review weekly activation, repeat usage, trial starts and paid conversion before adding paid acquisition or another subscription tier.
