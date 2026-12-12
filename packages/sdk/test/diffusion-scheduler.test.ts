/**
 * DiffusionScheduler unit tests.
 */

import { afterEach, describe, it, expect, vi } from "vitest";
import { scheduleDiffusion } from "../src/diffusion-scheduler.js";
import { MAX_DIFFUSION_WINDOW } from "../src/execution-orchestrator.js";
import type { SubTrade } from "../src/split.js";
import type { VenueId } from "../src/venue-router.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Pin every CSPRNG word to `word`: 0 gives the low bound, 2^32 - 1 the high bound. */
function pinRandom(word: number) {
  return vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(<T>(array: T): T => {
    (array as Uint32Array).fill(word);
    return array;
  });
}

function timestamps(n: number, window: number): number[] {
  return scheduleDiffusion(makeTrades(n), makeVenues(n), window).map((st) => st.targetTimestamp);
}

function makeTrades(n: number): SubTrade[] {
  return Array.from({ length: n }, (_, i) => ({ index: i, amount: 100n }));
}

function makeVenues(n: number, venue: VenueId = "public"): VenueId[] {
  return Array.from({ length: n }, () => venue);
}

describe("scheduleDiffusion", () => {
  it("sets all timestamps to 0 when diffusionWindow is 0", () => {
    const result = scheduleDiffusion(makeTrades(5), makeVenues(5), 0);

    expect(result).toHaveLength(5);
    for (const st of result) {
      expect(st.targetTimestamp).toBe(0);
    }
  });

  it("produces timestamps within [0, diffusionWindow]", () => {
    const window = 300;
    const result = scheduleDiffusion(makeTrades(5), makeVenues(5), window);

    for (const st of result) {
      expect(st.targetTimestamp).toBeGreaterThanOrEqual(0);
      expect(st.targetTimestamp).toBeLessThanOrEqual(window);
    }
  });

  it("enforces 12-second minimum spacing", () => {
    const result = scheduleDiffusion(makeTrades(5), makeVenues(5), 300);

    for (let i = 1; i < result.length; i++) {
      const gap = result[i].targetTimestamp - result[i - 1].targetTimestamp;
      expect(gap).toBeGreaterThanOrEqual(12);
    }
  });

  it("throws when window too short for minimum spacing", () => {
    // 10 sub-trades need 9 * 12 = 108s minimum
    expect(() => scheduleDiffusion(makeTrades(10), makeVenues(10), 100)).toThrow("too short");
  });

  it("handles single sub-trade", () => {
    const result = scheduleDiffusion(makeTrades(1), makeVenues(1), 60);
    expect(result).toHaveLength(1);
    expect(result[0].targetTimestamp).toBeGreaterThanOrEqual(0);
    expect(result[0].targetTimestamp).toBeLessThanOrEqual(60);
  });

  it("preserves sub-trade data (index, amount, venue)", () => {
    const trades = makeTrades(3);
    const venues: VenueId[] = ["public", "stealth", "shielded"];
    const result = scheduleDiffusion(trades, venues, 120);

    for (let i = 0; i < 3; i++) {
      expect(result[i].index).toBe(trades[i].index);
      expect(result[i].amount).toBe(trades[i].amount);
      expect(result[i].venue).toBe(venues[i]);
    }
  });

  it("returns empty for empty input", () => {
    const result = scheduleDiffusion([], [], 60);
    expect(result).toHaveLength(0);
  });

  it("timestamps are integers (rounded)", () => {
    const result = scheduleDiffusion(makeTrades(5), makeVenues(5), 300);
    for (const st of result) {
      expect(Number.isInteger(st.targetTimestamp)).toBe(true);
    }
  });

  // -- Validation --

  it("throws on negative diffusionWindow", () => {
    expect(() => scheduleDiffusion(makeTrades(2), makeVenues(2), -1)).toThrow(
      "diffusionWindow must be a finite number >= 0",
    );
  });

  it.each([NaN, Infinity])("throws on non-finite diffusionWindow %s", (window) => {
    expect(() => scheduleDiffusion(makeTrades(2), makeVenues(2), window)).toThrow(
      "diffusionWindow must be a finite number >= 0",
    );
  });

  it("throws when subTrades and venues length mismatch", () => {
    expect(() => scheduleDiffusion(makeTrades(3), makeVenues(2), 60)).toThrow(
      "must equal venues length",
    );
  });

  // -- Jitter produces non-uniform spacing --
  // This is statistical, so we run it with enough sub-trades to detect uniformity.
  it("does not produce perfectly uniform spacing for N >= 4", () => {
    const n = 8;
    const window = 600;
    const result = scheduleDiffusion(makeTrades(n), makeVenues(n), window);

    const gaps: number[] = [];
    for (let i = 1; i < result.length; i++) {
      gaps.push(result[i].targetTimestamp - result[i - 1].targetTimestamp);
    }

    // Stratified jitter over the slack: gaps should vary. Check that not all gaps are identical.
    const allSame = gaps.every((g) => g === gaps[0]);
    expect(allSame).toBe(false);
  });

  // -- Exact boundary: every window the validation accepts must schedule --
  // The sampler is random, so each case is drawn many times.
  it.each([
    [2, 12],
    [4, 36],
    [4, 40],
    [5, 48],
    [10, 108.9],
  ])("never throws and keeps spacing for n=%i at window %ss", (n, window) => {
    for (let draw = 0; draw < 2000; draw++) {
      const result = scheduleDiffusion(makeTrades(n), makeVenues(n), window);
      expect(result).toHaveLength(n);
      expect(result[0].targetTimestamp).toBeGreaterThanOrEqual(0);
      expect(result[n - 1].targetTimestamp).toBeLessThanOrEqual(window);
      for (let i = 1; i < n; i++) {
        expect(result[i].targetTimestamp - result[i - 1].targetTimestamp).toBeGreaterThanOrEqual(
          12,
        );
      }
    }
  });

  it("schedules exactly at the gaps when the window has no slack", () => {
    const result = scheduleDiffusion(makeTrades(4), makeVenues(4), 36);
    expect(result.map((st) => st.targetTimestamp)).toEqual([0, 12, 24, 36]);
  });

  // -- XIP-2 scheduling vectors. Bounds hold for every draw: the low bound is
  // all r_i = 0, the high bound all r_i = 2^32 - 1. --

  it.each([
    // S1
    [5, 300, [0, 62, 124, 187, 249], [50, 112, 175, 237, 299]],
    // end to end, step 4
    [5, 600, [0, 122, 244, 367, 489], [110, 232, 355, 477, 599]],
    // S7
    [1, 300, [0], [299]],
  ])("n=%i, window=%i: low and high bounds", (n, window, lo, hi) => {
    pinRandom(0);
    expect(timestamps(n, window)).toEqual(lo);
    vi.restoreAllMocks();
    pinRandom(0xffffffff);
    expect(timestamps(n, window)).toEqual(hi);
  });

  it("S2 / S5: a window with no slack schedules exactly at the 12 s gaps", () => {
    expect(timestamps(5, 48)).toEqual([0, 12, 24, 36, 48]);
    expect(timestamps(10, 108)).toEqual([0, 12, 24, 36, 48, 60, 72, 84, 96, 108]);
  });

  it("S3: n=5, window=47 throws (needs 48)", () => {
    expect(() => timestamps(5, 47)).toThrow("need >= 48s");
  });

  // The scheduler's own bounds are the 12 s floor and a finite, non-negative
  // window; MAX_DIFFUSION_WINDOW is planExecution's (S8 is tested there).
  it("schedules a window above MAX_DIFFUSION_WINDOW (the bound is planExecution's)", () => {
    expect(timestamps(5, MAX_DIFFUSION_WINDOW + 1).at(-1)).toBeLessThanOrEqual(
      MAX_DIFFUSION_WINDOW + 1,
    );
  });

  // -- Normative: jitter comes from crypto.getRandomValues, one 32-bit word per leg --
  it("draws its jitter from crypto.getRandomValues, never Math.random", () => {
    const random = vi.spyOn(Math, "random");
    const csprng = vi.spyOn(globalThis.crypto, "getRandomValues");

    timestamps(7, 600);

    expect(random).not.toHaveBeenCalled();
    expect(csprng).toHaveBeenCalledTimes(1);
    const drawn = csprng.mock.calls[0][0];
    expect(drawn).toBeInstanceOf(Uint32Array);
    expect((drawn as Uint32Array).length).toBe(7);
  });

  // -- Normative: the schedule is advisory; the SDK never sleeps, sets timers or blocks --
  it("returns synchronously without setting a timer, even for the longest window", () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");

    const result = scheduleDiffusion(makeTrades(10), makeVenues(10), MAX_DIFFUSION_WINDOW);

    expect(Array.isArray(result)).toBe(true);
    expect(result.at(-1)?.targetTimestamp).toBeGreaterThan(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });
});
