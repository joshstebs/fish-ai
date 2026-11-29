// Bounded in-flight request deduplication (single-flight).
//
// Pattern: Freebuff's SportsEdge data-engine pipeline (PR #63/#65 line)
// puts single-flight dedupe in the provider path so identical concurrent
// requests share one dispatch instead of multiplying provider spend. This
// is FishAI's own small implementation of that step for the vision route.
//
// Accounting choice: a joined request performs NO provider dispatch and
// takes NO quota reservation of its own. One actual dispatch chain runs,
// with one reservation per attempt it makes, and every joined caller
// receives that chain's result. Once the chain settles, the fingerprint
// is forgotten: a later identical request is a new dispatch.
//
// Bound: at most MAX_ENTRIES fingerprints are tracked. Beyond that, a
// request runs un-deduplicated (its own dispatch, its own reservations,
// still quota-guarded) rather than growing the map or being refused:
// dedup is a spend optimisation, not an entitlement gate.

import { createHash } from 'node:crypto';

export class SingleFlight<T> {
  private entries = new Map<string, Promise<T>>();

  constructor(private maxEntries = 256) {}

  run(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(key);
    if (existing) return existing;
    if (this.entries.size >= this.maxEntries) {
      return fn();
    }
    const promise = (async () => fn())();
    this.entries.set(key, promise);
    const clear = () => {
      if (this.entries.get(key) === promise) this.entries.delete(key);
    };
    promise.then(clear, clear);
    return promise;
  }

  /** Number of fingerprints currently in flight (test/introspection). */
  size(): number {
    return this.entries.size;
  }
}

/** Stable fingerprint for a vision request: same photo + options, same key. */
export function visionRequestFingerprint(parts: {
  imageBase64: string;
  mimeType: string;
  location?: string;
  referenceObjectHint?: string;
}): string {
  return createHash('sha256')
    .update(`${parts.mimeType}\n${parts.location ?? ''}\n${parts.referenceObjectHint ?? ''}\n`)
    .update(parts.imageBase64)
    .digest('hex');
}
