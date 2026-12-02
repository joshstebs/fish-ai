# FishAI commercialization roadmap

**Reviewed:** 2026-12-02  
**Production:** `https://fishai.shop` returned HTTP 402, `DEPLOYMENT_DISABLED`, during this review. The homepage and `/api/health` could not be used to verify an app journey, subscription or customer funnel.  
**Scope:** this is a recommendation and implementation plan. It does not authorize a production deployment, billing change, paid service, or marketplace submission.

## Current release position

The repository has open drafts with overlapping dependencies:

| PR | Current purpose | Review implication |
| --- | --- | --- |
| #64 | Subscription/dunning consolidation, AI quota and rate-limit hardening | Planned first in the current release notes; remains a draft and awaits independent quota review and owner acceptance gates. Annual billing is inert until separately configured. |
| #65 | Cloudflare Durable Object quota preparation | Stacked on #64 and not deployed. It is hosting preparation, not a production migration. |
| #66 | Onboarding skip, mobile touch targets, accurate subscription/SEO copy and an Agensi skill package | Covers the requested commercial UX slice. Keep this work and its existing reconciliation intact; do not open a duplicate for those same changes. |
| #67 | Reconciliation preview of #66 onto #64 | Staging-only, explicitly not a merge candidate. |

The existing monthly offer is presented in code as FishAI Pro AI catch-photo estimation at $7.99 CAD/month after a 7-day trial. Do not treat the displayed terms as verified live terms while production is disabled. Keep manual catch logging, spots, weather, solunar tools, tackle, privacy controls and data export in the free core.

## Implemented in this follow-up

The app now has a local JSON backup and validated restore for catches, saved spots, tackle and the angler profile. It excludes billing identity, auth/session data, app secrets and weather cache. Import is size-limited, schema-checked, previewed before use, requires explicit replacement confirmation, and rolls back the four storage writes if local storage rejects a write.

This is a portability and retention improvement, not cross-device sync. The backup stays local until the angler chooses where to save or share the file, and it may contain exact coordinates, photos and notes. Treat the file as sensitive. Keep backup, restore, CSV export and manual logbook use free.

## Recommended sequence

### 1. Restore and verify the customer path

Resolve the Vercel deployment pause first. In a safe test environment, verify the first-visit flow, a free catch entry, photo upload disclosure, AI quota behavior, checkout price/currency/trial, cancellation, account recovery and Android layouts. Do not complete a real purchase. Keep customer acquisition and any spend paused until a real user can reach a functioning product.

### 2. Close the existing release train

Keep the documented order: independently review and accept #64, reconcile #66 onto the accepted base, then rebase/review #65 according to its own release gate. Treat #67 only as a staging aid. Re-run the aggregate suite on the exact final head and report the deployment separately; a passing build or merged PR is not evidence of a working production app.

Before enabling paid features, verify the exact Stripe monthly amount, currency, trial, renewal disclosure and customer-portal actions in a test deployment. Do not configure the annual price or change active customer billing as part of this roadmap.

### 3. Measure activation before expanding Pro

After service returns, collect privacy-safe counts for: first report, first catch saved, second visit within seven days, backup download/restore use, Pro trial starts and paid conversion. Keep exact locations, catch notes, images and personal identifiers out of analytics. Use a short measurement window to learn whether the report, logbook or personal insights drive repeat use.

Keep the current Pro boundary narrow until data shows a useful reason to expand it. The next possible paid feature is advanced personal trip comparisons after a minimum sample threshold, with visible sample counts and uncertainty. Basic catch history, data export, backup/restore and safety/regulation links remain free.

### 4. Marketplace test: one focused offer

Agensi is a marketplace for agent skills, separate from FishAI Pro. The repository has a prepared Great Lakes Fishing Trip Planner at a proposed one-time $5 price; Botlog also records a FishAI Catch Logger packet with a $9.99 USD target. These offers overlap enough that they should not both be submitted as an untested first experiment.

**Recommendation:** prepare one focused Great Lakes Trip Planner listing first, then compare the Catch Logger packet only if buyer feedback shows the first offer is not solving the strongest problem. Keep it self-contained and explicit about what is and is not checked live. Use one real example input/output and run a separate content, rights and security review. Do not advertise FishAI or link buyers to an external FishAI purchase path in Agensi listing text.

Agensi's current creator documentation says creators receive 70% of net sale price, with 30% retained as its platform fee; paid publication requires an enabled payout method. One-time skills under $5 can only be bought using Agensi balance, while $5 and above can be bought by card. New submissions receive an automated security scan and manual review. A paid skill is covered by Agensi's 30-day guarantee; one-time buyers are not promised future updates. Confirm the current rules again immediately before any submission. No payout setup or listing is authorized here.

### 5. Consider LoRA Factory only after the data and evaluation gates

Do not connect FishAI customer photos or catch logs to a training job by default. A future opt-in pilot should require explicit participant consent, clear image rights, location/EXIF removal, a documented species/label source, a held-out test set, class coverage and confidence calibration. Compare a LoRA against the current model on those same held-out images before considering product use.

Start with a narrow image-classification improvement only if the chosen base model and inference provider support the LoRA format. Do not use a LoRA to make regulation, weather, access or size claims; those need current sourced data or a clearly labeled estimate. Keep training cost, model license, rollback, delete requests and export rights documented. No automatic publication to Agensi or FishAI is part of this step.

### 6. SEO after production is reachable

PR #66 already corrects currency/Pro claims and adds SEO/LLM-readable copy. After production is restored, verify each indexable fishing guide has a distinct title, description and canonical; compare all real guide routes with the sitemap; and improve only pages that remain thin with genuinely useful, location-specific material. Avoid unsupported catch-success, accuracy or competitor-superiority claims. Measure Search Console impressions/clicks and app starts before expanding content volume.

## Decision gates

- **Before marketing:** production and checkout smoke checks pass; the app is reachable on Android; privacy and subscription text match live behavior.
- **Before a new Pro gate:** the feature exists, user value is measured, legal/data controls are tested, and price/entitlement changes receive separate owner authorization.
- **Before Agensi submission:** choose one package, verify authorship and rights, validate its listing against current rules, complete any required payout setup, then obtain the separate publish authorization.
- **Before LoRA use:** consented/licensed dataset, documented labels, held-out evaluation win, supported inference path, bounded training cost and verified rollback/deletion.
- **Before production changes:** separate deployment authorization and a tested rollback plan.
