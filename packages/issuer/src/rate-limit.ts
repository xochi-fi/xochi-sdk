/**
 * Sliding-window rate limits (in memory) for the three budgets the issuer
 * keeps: per client IP, per holder and global. Every accepted credential costs
 * the publisher a transaction, so the global budget bounds gas spend whatever
 * the spread of IPs and wallets.
 *
 * Counts live in memory: a restart starts every window afresh. That is
 * acceptable for a testnet issuer, since each request still needs a fresh
 * nonce signed by the holder, and the global budget caps the spend between
 * restarts. The number of tracked keys is bounded; past the bound the least
 * recently used key is dropped.
 */

export interface RateDecision {
  allowed: boolean;
  /** Seconds until the oldest counted event leaves the window (when refused). */
  retryAfterSeconds: number;
  /** The timestamp counted (when allowed): what `releaseAt` gives back. */
  at?: number;
}

export class SlidingWindowLimiter {
  private readonly events = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;

  constructor(limit: number, windowMs: number, maxKeys = 50_000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }

  /** Count one event for `key` at `nowMs` if the window has room; otherwise refuse it. */
  take(key: string, nowMs: number): RateDecision {
    const since = nowMs - this.windowMs;
    const recent = (this.events.get(key) ?? []).filter((at) => at > since);
    if (recent.length >= this.limit) {
      this.events.delete(key);
      this.events.set(key, recent);
      const oldest = recent[0] ?? nowMs;
      return { allowed: false, retryAfterSeconds: Math.ceil((oldest - since) / 1_000) };
    }
    recent.push(nowMs);
    this.events.delete(key);
    this.events.set(key, recent);
    while (this.events.size > this.maxKeys) {
      const eldest = this.events.keys().next();
      if (eldest.done === true) break;
      this.events.delete(eldest.value);
    }
    return { allowed: true, retryAfterSeconds: 0, at: nowMs };
  }

  /** Whether `key` has room at `nowMs`, without counting an event. */
  peek(key: string, nowMs: number): RateDecision {
    const since = nowMs - this.windowMs;
    const recent = (this.events.get(key) ?? []).filter((at) => at > since);
    if (recent.length < this.limit) return { allowed: true, retryAfterSeconds: 0 };
    const oldest = recent[0] ?? nowMs;
    return { allowed: false, retryAfterSeconds: Math.ceil((oldest - since) / 1_000) };
  }

  /**
   * Give back exactly the event `take` counted at `at` for `key` (its request
   * was refused or refunded), never another request's later event.
   */
  releaseAt(key: string, at: number): void {
    const events = this.events.get(key);
    const index = events?.lastIndexOf(at) ?? -1;
    if (events !== undefined && index >= 0) events.splice(index, 1);
  }

  get trackedKeys(): number {
    return this.events.size;
  }
}
