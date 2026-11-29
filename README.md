# FishAI — Personal Fishing Intelligence

A personal fishing assistant that helps you **plan → fish → record → learn → improve**. Every catch you log makes the app smarter for *you*.

## What's inside (13 modules)

| Tab | What it does |
|---|---|
| **Fish Report** | Honest, personalized conditions score for your target species: real live weather (Open-Meteo), real solunar math, and **your** catch history. Every factor is shown with why it helps or hurts, plus confidence and a caveat. |
| **Vision** | AI fish identification + size/weight estimation through the configured vision provider. If no provider is configured, it returns an honest error, and you can correct the species. |
| **Logbook** | Catch log with search/filter/CSV export, plus **Quick Log** for fast manual entry with optional live-weather attach. |
| **Insights** | The personal learning loop: best hours, top lures, top spots, best conditions, species stats, personal bests. Every insight shows its sample size and confidence. |
| **Assistant** | Chat that answers from **your** data: where to fish, what lure, when to go, why you're not catching. Offline rule-based, no fake advice. |
| **Spot Map** | Saved spots with real GPS capture, privacy levels (Private/Friends/Approximate/Public), catch history per spot. |
| Tackle AI, Solunar, Pressure, Tackle Box, Trophies, Livewell, Academy | Rule-based tackle matching; **real** astronomical calculations; **live** barometric pressure + trend; persisted gear inventory (starts empty); achievements computed from real catches; timers; beginner guides. |

## Truthfulness rules (hard requirements)

- **No fabricated data.** A new user starts with an empty logbook, empty spots, empty tackle box.
- Weather is fetched from [Open-Meteo](https://open-meteo.com) (no app API key needed). A weather request sends the selected latitude and longitude to that service. If unavailable, the app says so instead of inventing conditions.
- Moon phase, sunrise/sunset, and solunar windows are computed from orbital math (no hardcoded tables).
- AI vision returns an honest 503 when no supported provider is configured. A requested photo analysis uploads the selected photo to the FishAI API for processing by the configured vision provider.
- Catch, spot, profile and tackle records are stored in the current browser's local storage; there is no cross-device sync or cloud backup. Browser data can be lost when browser storage is cleared or the device is changed. Use the CSV export for catch-log portability.
- Spot privacy levels are local app settings. Do not treat them as a server-side sharing or access-control guarantee.

## Running

```bash
npm install
npm run dev:all        # backend on :3002 + frontend on :5173
```

For AI vision, configure one of the supported provider keys in the server environment. See `server/routes/aiRoutes.ts` for provider order and configuration.

Everything else (weather, solunar, insights, assistant, logbook) works with no keys.

## Stack

Vite + React 18 + TypeScript + Tailwind + Express (`@google/genai` for vision).

## Deploying to Vercel

The repo is Vercel-ready: `api/index.ts` exports the Express app as a serverless function, `vercel.json` rewrites `/api/*` to it and all other routes to the SPA.

**Via git (recommended)**: push to GitHub, then import the repo at vercel.com. Set the env var first:

```
GEMINI_API_KEY=<your key>   (Production)
```

**Via CLI**

```bash
npm i -g vercel
vercel login
vercel env add GEMINI_API_KEY production
vercel --prod
```

Notes:
- Vision (`/api/ai/analyze-fish`) needs a supported provider key; without it the app still works (the vision tab shows an honest 503).
- Function max duration is set to 60s in `vercel.json` (Hobby plan limit) for Gemini's response time.
- No other keys needed: weather is Open-Meteo, solunar is computed locally.

### Shared Gemini quota and provider accounts

All Gemini calls share per-account daily budgets guarded by
`server/utils/providerQuota.ts`. A budget belongs to a provider ACCOUNT, not
to an API key slot: two keys from the same Google Cloud project share one
quota. Configure the mapping explicitly when the keys differ:

- `GEMINI_ACCOUNT_ID`: account identity shared by both keys.
- `GEMINI_KEY_1_ACCOUNT_ID` / `GEMINI_KEY_2_ACCOUNT_ID`: per-key overrides.
- With nothing set, both keys fall back to ONE shared identity
  (`gemini-shared`), the fail-safe direction for keys owned by one person.
- `GEMINI_DAILY_REQUEST_LIMIT`: per-account daily ceiling (default 1000).
- `GEMINI_QUOTA_COOLDOWN_MS`: per-account cooldown after a provider quota
  error (default 60000).
- `GEMINI_QUOTA_STORE_FILE`: persist quota accounting to a JSON file
  (single host, survives restarts). Without it the store is in-memory and
  single-instance only.
- `GEMINI_QUOTA_REQUIRE_DURABLE=1`: refuse all reservations unless a
  durable backend (the file store above, or the Durable Object backend on
  the Cloudflare compatibility branch) is configured.
- `DUNNING_STORE_FILE`: persist failed-payment dunning records the same
  way, so a restart no longer risks a duplicate day-0 email.
- `RATE_LIMIT_MAX_ENTRIES`: hard cap on rate-limit buckets (default
  10000). At capacity, new keys are refused fail-closed; active buckets
  are never evicted.

### Command Center health

Set a server-only `FISH_OPERATIONS_TOKEN` of at least 32 characters, distinct from
`FISH_APP_SECRET`. Authenticated `GET /api/operations` returns a server-side Gemini
configuration flag. Live module metrics require instrumentation. GPS privacy must be
verified on the actual client network and export paths.
