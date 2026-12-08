import { describe, expect, it } from "vitest";

import { SlidingWindowLimiter } from "../src/rate-limit.ts";

describe("sliding window limiter", () => {
  it("allows `limit` events per window, then refuses with the wait until a slot frees", () => {
    const limiter = new SlidingWindowLimiter(2, 60_000);
    expect(limiter.take("a", 0).allowed).toBe(true);
    expect(limiter.take("a", 10_000).allowed).toBe(true);
    expect(limiter.take("a", 20_000)).toEqual({ allowed: false, retryAfterSeconds: 40 });
    expect(limiter.take("b", 20_000).allowed).toBe(true);
    expect(limiter.take("a", 60_001).allowed).toBe(true);
  });

  it("gives back exactly the released event, not a later one", () => {
    const limiter = new SlidingWindowLimiter(2, 60_000);
    const early = limiter.take("a", 1_000);
    expect(limiter.take("a", 2_000).allowed).toBe(true);
    limiter.releaseAt("a", early.at as number);
    // The 2_000 event stays: the window frees at 62_000, not 61_000.
    expect(limiter.take("a", 3_000).allowed).toBe(true);
    expect(limiter.take("a", 61_500)).toEqual({ allowed: false, retryAfterSeconds: 1 });
    expect(limiter.take("a", 62_001).allowed).toBe(true);
  });

  it("gives back a released event", () => {
    const limiter = new SlidingWindowLimiter(1, 60_000);
    const first = limiter.take("a", 0);
    expect(first.allowed).toBe(true);
    limiter.releaseAt("a", first.at as number);
    expect(limiter.take("a", 1).allowed).toBe(true);
  });

  it("bounds the number of tracked keys, dropping the least recently used", () => {
    const limiter = new SlidingWindowLimiter(1, 60_000, 3);
    for (const key of ["a", "b", "c", "d"]) limiter.take(key, 0);
    expect(limiter.trackedKeys).toBe(3);
    expect(limiter.take("a", 1).allowed).toBe(true);
    expect(limiter.take("d", 1).allowed).toBe(false);
  });
});

describe("limiter peek", () => {
  it("reports room without counting", () => {
    const limiter = new SlidingWindowLimiter(1, 60_000);
    expect(limiter.peek("a", 0).allowed).toBe(true);
    expect(limiter.peek("a", 0).allowed).toBe(true);
    limiter.take("a", 0);
    expect(limiter.peek("a", 30_000)).toEqual({ allowed: false, retryAfterSeconds: 30 });
  });
});
