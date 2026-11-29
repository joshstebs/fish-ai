# FishAI Marketing & Growth Plan

**Current as of 2026-11-29.** This replaces the August 2026 draft copy below; do not reuse old posts without checking their claims. The live domain returned HTTP 402 (`DEPLOYMENT_DISABLED`) during review, so pause acquisition links until production is available.

## Product facts from the current code

- FishAI offers a catch logbook, saved spots, fishing reports, weather, solunar timing, tackle tools, beginner guides and AI catch-photo estimates.
- The in-app offer is currently shown as FishAI Pro: AI catch-photo estimation, a 7-day free trial, then **$7.99 CAD/month**. This code-level price was not confirmed against a live Stripe checkout because production is unavailable. Confirm price, currency, trial and renewal terms in a safe test checkout before promoting it.
- Catch, spot, profile and tackle records are stored in the current browser's local storage. The product has no cross-device sync or cloud backup. CSV export is available for catch records.
- A requested weather report sends the selected coordinates to Open-Meteo. When an angler requests AI analysis, the selected photo is uploaded through FishAI to the configured vision provider for processing. Do not claim that no data leaves the device or that all user data is fully private.
- AI identification and size estimates can be wrong. Regulatory information is guidance, not legal proof; anglers should verify current local rules.

## Positioning

**A practical fishing companion for planning a trip and keeping your own catch history.** Show the actual app, explain the limits of AI estimates, and invite anglers to try a specific task. Avoid claims of superiority or guaranteed catches.

## Accurate short copy

**Social post:**

> I built FishAI to help plan fishing trips and keep a catch log. It includes weather and solunar tools, saved spots, tackle guidance and an AI photo estimator. The AI estimate can be wrong, so check measurements and local rules yourself. The core tools are free; AI photo estimation is FishAI Pro. The app stores logbook data in the browser on that device, so it does not sync across devices today.

**Product description:**

> Plan around your selected water, review conditions and solunar timing, record catches, and see patterns in your own logbook. AI catch-photo estimates are available with FishAI Pro and include uncertainty. Weather requests use Open-Meteo; requested AI analysis sends the selected photo for processing by FishAI's configured vision provider.

Only add the price and 7-day trial to promotional copy after verifying the live Stripe price and checkout terms. Describe data handling exactly as above; do not use “100% private,” “your data never leaves your device,” “the best,” “the only,” “guaranteed” or “learns from your corrections.”

## Growth sequence

1. Restore and smoke-test the live app, signup, checkout, cancel/return and account management.
2. Test onboarding with anglers on phones: first report, first catch entry, first return visit. The new “Explore without setup” path helps people use the app without granting location immediately.
3. Publish useful, maintained fishing guides based on official sources. Keep source dates visible, link to the official regulation/access material, and avoid turning mapped records into access permission claims.
4. Ask local anglers for feedback in relevant communities without mass posting or implying independent endorsement. Show the real app and disclose that FishAI publishes comparisons about itself.
5. Measure first report, first saved catch, second session in 7 days, trial start and paid conversion. Collect aggregate events only; do not send exact locations or catch notes to analytics.
6. Consider paid promotion only after the production funnel works and the repeat-use signal justifies it.

## Pricing and feature boundary

Keep the simple $7.99 CAD/month Pro offer for the first validation cycle, if the live provider configuration confirms it. The current paid boundary is AI catch-photo estimation. Keep manual logging, CSV export, privacy controls, basic conditions and safety/regulation information usable without payment. Consider opt-in backup/sync as the next premium value only after it is designed, tested and costed. See `commercial-readiness-plan.md` for the full decision and release gates.

## Separate marketplace experiment

A self-contained Great Lakes Fishing Trip Planner skill is packaged in `agensi/great-lakes-trip-planner/`. The proposed one-time price is $5; it is not listed and does not require FishAI, an account, a key or an external service. See `agensi/listing-draft.md`.
