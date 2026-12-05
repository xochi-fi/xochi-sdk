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

  it("gives back a released event", () => {
    const limiter = new SlidingWindowLimiter(1, 60_000);
    expect(limiter.take("a", 0).allowed).toBe(true);
    limiter.release("a");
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
