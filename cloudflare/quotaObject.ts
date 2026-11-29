// Durable Object shell for FishAI's per-account Gemini quota.
//
// PREPARATION ONLY (feat/cloudflare-compat): this class is not deployed,
// no wrangler deploy has been run, and the Node server does not call it
// yet. It exists so the durable backend is written, tested at the core
// level, and ready for the owner's hosting decision.
//
// Architecture adapted from Freebuff's SportsEdge PR #65 (one Durable
// Object per provider account via idFromName(accountIdentity), limits
// held authoritatively by the object, day computed by the object).
// Re-implemented for FishAI; no SportsEdge code or service dependency.
//
// The account identity is the object name: callers resolve key slots to
// account identities with the same mapping as the Node guard
// (GEMINI_KEY_n_ACCOUNT_ID / GEMINI_ACCOUNT_ID / shared default in
// server/utils/providerQuota.ts), so two keys on one Google Cloud project
// resolve to this one object and share its budget.

import { QuotaAccountCore, type QuotaStorageAdapter } from './quotaCore.js';

// Minimal structural types for the Durable Object runtime, declared
// locally so this repo does not need @cloudflare/workers-types yet.
interface DurableObjectStorageLike {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}
interface DurableObjectStateLike {
  storage: DurableObjectStorageLike;
}
export interface QuotaObjectEnv {
  /** Authoritative per-account daily request ceiling. Set as a Worker var. */
  GEMINI_DAILY_REQUEST_LIMIT?: string;
  /** Per-account cooldown after a provider quota error, ms. */
  GEMINI_QUOTA_COOLDOWN_MS?: string;
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export class FishAIQuotaAccount {
  private core: QuotaAccountCore;

  constructor(state: DurableObjectStateLike, env: QuotaObjectEnv) {
    const storage: QuotaStorageAdapter = {
      get: (key) => state.storage.get(key),
      put: (key, value) => state.storage.put(key, value),
    };
    this.core = new QuotaAccountCore(
      storage,
      { dailyRequests: positiveInt(env.GEMINI_DAILY_REQUEST_LIMIT, 1000) },
      positiveInt(env.GEMINI_QUOTA_COOLDOWN_MS, 60_000),
    );
  }

  /**
   * POST /reserve  { requestId: string }  -> QuotaCoreResult
   * POST /quota-failure                    -> { ok: true } (opens cooldown)
   * The day is computed here from the object's clock, never from the body.
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
    if (url.pathname.endsWith('/quota-failure')) {
      await this.core.recordQuotaFailure(Date.now());
      return json({ ok: true });
    }
    if (url.pathname.endsWith('/reserve')) {
      let body: { requestId?: unknown };
      try {
        body = (await request.json()) as { requestId?: unknown };
      } catch {
        return json({ error: 'invalid JSON body' }, 400);
      }
      if (typeof body.requestId !== 'string' || body.requestId.length === 0 || body.requestId.length > 256) {
        return json({ error: 'requestId is required (string, 1..256 chars)' }, 400);
      }
      const result = await this.core.reserve(body.requestId, Date.now());
      return json(result, result.allowed ? 200 : 429);
    }
    return json({ error: 'not found' }, 404);
  }
}
