# FishAI on Cloudflare: compatibility preparation

Branch `feat/cloudflare-compat`. **Preparation only.** Nothing here is
deployed, no DNS has changed, no paid plan has been enabled, and
`wrangler deploy` must not be run without the owner's explicit approval.
The example config is `wrangler.toml.example` at the repo root (named so
wrangler ignores it).

## What is in this directory

- `quotaCore.ts`: the Durable Object accounting core. Pure logic over a
  minimal storage adapter, unit tested in plain Node
  (`quotaCore.test.ts`, in the repo test script). Semantics mirror
  `server/utils/providerQuota.ts`: atomic serialized reservations,
  authoritative per-account limits, replay protection with per-day
  request-id tombstones, corrupt state fails closed, bounded storage.
- `quotaObject.ts`: the Durable Object class (`FishAIQuotaAccount`), a
  thin shell over the core. One instance per provider-account identity
  via `idFromName(accountId)`, which is what makes the budget
  authoritative across every Worker instance and isolate.
- `worker.ts`: Worker entry stub. Routes `/api/quota/reserve` and
  `/api/quota/quota-failure` to the object, serves static assets, and
  returns an honest 501 for every API route that is not ported yet.

Provenance: the architecture is adapted from Freebuff's SportsEdge PR
#65 durable quota implementation (one object per account, authoritative
limits, atomic reservations, idempotency, fail-closed), re-implemented
for FishAI. No SportsEdge code is copied and FishAI does not depend on
the SportsEdge quota service at runtime.

## API port surface

| Surface | Status on Workers | Notes |
|---|---|---|
| Static site (Vite build, prerendered SEO pages) | Ready | Workers Static Assets from `dist/`; `vercel.json` rewrites need translating to asset routing |
| `POST /api/quota/*` | Implemented here | Durable Object backend for the quota guard |
| `/api/ai/*` (vision) | Not ported | Express router today; the `@google/genai` SDK and the other provider fetches need Workers compatibility testing; provider calls are fetch-based, so a port is plausible but unverified |
| `/api/billing/*` (Stripe) | Not ported | Stripe SDK works in Workers in principle, but the webhook's raw body comes from an Express `express.json` verify hook today; in Workers the raw body is available directly via `request.text()`, and signature verification must be re-implemented and re-tested there |
| `/api/auth/*`, `/api/operations`, `/api/mail/*`, `/api/ontario-data` | Not ported | Small Express routes; session cookies use HMAC (WebCrypto in Workers, `node:crypto` needs the `nodejs_compat` flag or a port) |
| File-backed stores (`GEMINI_QUOTA_STORE_FILE`, `DUNNING_STORE_FILE`) | Do not port | `node:fs` does not exist in Workers. On Cloudflare the quota store is this Durable Object; dunning would need a second object or D1/KV-backed store, not yet written |

Node APIs used by the current server that block a drop-in port: Express
itself (no Node HTTP server in Workers), `node:fs` (file stores),
`node:crypto` HMAC/randomUUID (available only behind `nodejs_compat` or
via WebCrypto). Nothing in this branch changes the Express server.

## Cost and allowance verification (checked 2026-11-29)

Sources, Cloudflare's official documentation, checked 2026-11-29:

- Workers pricing: https://developers.cloudflare.com/workers/platform/pricing/
- Durable Objects pricing: https://developers.cloudflare.com/durable-objects/platform/pricing/

Verified figures:

- Workers Free: 100,000 requests/day, 10 ms CPU per invocation, static
  asset requests free and unlimited. Past a free limit, operations fail
  with an error; nothing is billed.
- Workers Paid: $5 USD/month minimum per account, 10 million requests
  and 30 million CPU ms included per month, then $0.30 per million
  requests and $0.02 per million CPU ms.
- Durable Objects on Free (SQLite-backed classes only; key-value backed
  classes are Paid-only): 100,000 requests/day, 13,000 GB-s/day
  duration, 5 million SQLite rows read/day, 100,000 rows written/day,
  5 GB total stored data.
- Durable Objects on Paid: 1 million requests/month included, then
  $0.15 per million; 400,000 GB-s/month included, then $12.50 per
  million GB-s; 50 million rows written/month included, then $1.00 per
  million; 5 GB-month storage included, then $0.20 per GB-month.

Projected FishAI usage against those allowances:

- The quota object receives one request per Gemini attempt. FishAI's own
  default budget caps Gemini at 1,000 requests/day per account, so even
  at the cap the object sees at most about 2,000 requests/day across two
  accounts: roughly 2% of the Free plan's 100,000/day. Duration is
  milliseconds per reservation against 13,000 GB-s/day. Stored state is
  a few KB per account against 5 GB.
- The static site is free on both plans (static asset requests are free
  and unlimited).
- Verdict: the quota backend and the static site fit the Workers FREE
  plan with wide headroom, at $0. No paid plan is needed for them.
- The one real constraint is the Free plan's 10 ms CPU per Worker
  invocation if the whole Express API were ported: network wait does not
  count as CPU, but route logic, JSON work and Stripe verification would
  need measuring. If a full API port ever outgrows that, Workers Paid is
  $5 USD/month per account (not per Worker). That is a recommendation
  input only; nothing has been signed up for or enabled.

## Before any deployment (owner decision, not done here)

- Decide the topology: Cloudflare for static plus quota only, full API
  port, or stay on Vercel/Oracle (the file stores cover single-host).
- If deploying: copy the example config, set secrets with
  `wrangler secret put`, run the quota acceptance tests against a
  staging object, and only then consider production.
