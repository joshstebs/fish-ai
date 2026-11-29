// FishAI Cloudflare Worker entry point (PREPARATION ONLY, not deployed).
//
// What works in this stub:
// - POST /api/quota/reserve and /api/quota/quota-failure are routed to the
//   per-account Durable Object. The account identity comes from the
//   `x-fishai-account` header (resolved by the caller with the same
//   mapping as server/utils/providerQuota.ts) and selects the object via
//   idFromName, so every instance shares one authoritative budget.
// - Static assets are served from the ASSETS binding (the Vite build in
//   ../dist) when the deployment provides one.
//
// What does NOT work yet (see cloudflare/README.md for the full list):
// - Every other /api/* route is still the Express app in server/. Those
//   routes return 501 here on purpose rather than pretending to be ported.

import { FishAIQuotaAccount } from './quotaObject.js';

export { FishAIQuotaAccount };

interface WorkerEnv {
  QUOTA?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  ASSETS?: { fetch(request: Request): Promise<Response> };
  GEMINI_DAILY_REQUEST_LIMIT?: string;
  GEMINI_QUOTA_COOLDOWN_MS?: string;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/quota/reserve' || url.pathname === '/api/quota/quota-failure') {
      if (!env.QUOTA) return json({ error: 'quota binding is not configured' }, 501);
      const account = request.headers.get('x-fishai-account') || 'gemini-shared';
      const stub = env.QUOTA.get(env.QUOTA.idFromName(account));
      const action = url.pathname.endsWith('/reserve') ? '/reserve' : '/quota-failure';
      return stub.fetch(new Request(`https://quota.internal${action}`, request));
    }
    if (url.pathname.startsWith('/api/')) {
      return json(
        { error: 'This API route is not ported to Workers yet. See cloudflare/README.md.', code: 'NOT_PORTED' },
        501,
      );
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return json({ error: 'static assets binding is not configured' }, 501);
  },
};
