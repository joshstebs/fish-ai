// Client identity for rate limiting.
//
// The FIRST entry of X-Forwarded-For is whatever the caller chose to send, so
// keying a rate limit on it lets a caller rotate fake addresses and dodge the
// per-IP caps on the free AI tier, owner-verify, and billing endpoints. Behind
// our edge (Vercel / Express), the LAST entry is the hop our own proxy
// appended, so that is the trustworthy client address. x-real-ip and the
// socket address are the fallbacks when no forwarded chain exists.
export function trustedClientIp(req: any): string {
  const xff = req?.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const hops = xff.split(',').map((hop) => hop.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  const real = req?.headers?.['x-real-ip'];
  if (typeof real === 'string' && real.trim()) return real.trim();
  return req?.socket?.remoteAddress || 'unknown';
}
