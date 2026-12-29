import { describe, expect, it } from "vitest";
import { amountAt, amountScale, quarterStops, stopOf } from "./amountScale.js";

const usdc = (value: number) => BigInt(Math.round(value * 1e6));

describe("the amounts a slider stops at", () => {
  it.each([
    // The right end, the step between round amounts.
    [100, 1],
    [137.42, 1],
    [250, 2],
    [1.5, 0.01],
    [9_999.99, 50],
    [900_000, 5_000],
  ])("steps up to %d by %d, at most 1%% of it", (high, step) => {
    const scale = amountScale(usdc(1), usdc(high));
    expect(scale.step).toBe(usdc(step));
    expect(scale.step * 100n).toBeLessThanOrEqual(scale.high);
    for (let stop = 1; stop < scale.last; stop++) {
      expect(amountAt(scale, stop) % scale.step).toBe(0n);
      expect(amountAt(scale, stop)).toBeGreaterThan(amountAt(scale, stop - 1));
    }
  });

  it("ends on the exact amounts, cents included", () => {
    const scale = amountScale(usdc(1), 137_420_001n);
    expect(amountAt(scale, 0)).toBe(usdc(1));
    expect(amountAt(scale, 1)).toBe(usdc(2));
    expect(amountAt(scale, scale.last - 1)).toBe(usdc(137));
    expect(amountAt(scale, scale.last)).toBe(137_420_001n);
  });

  it("keeps every digit of an 18-decimal balance, from 0", () => {
    const high = 1_234_567_890_123_456_789n;
    const scale = amountScale(0n, high);
    expect(amountAt(scale, scale.last)).toBe(high);
    expect(amountAt(scale, 0)).toBe(0n);
    expect(amountAt(scale, 1)).toBe(10n ** 16n);
  });

  it("finds the stop of an amount, and an end only at or past it", () => {
    const scale = amountScale(usdc(1), usdc(100));
    for (let stop = 0; stop <= scale.last; stop++)
      expect(stopOf(scale, amountAt(scale, stop))).toBe(stop);
    expect(stopOf(scale, usdc(25.4))).toBe(stopOf(scale, usdc(25)));
    expect(stopOf(scale, usdc(0.5))).toBe(0);
    expect(stopOf(scale, usdc(1.01))).toBe(1);
    expect(stopOf(scale, usdc(99.99))).toBe(scale.last - 1);
    expect(stopOf(scale, usdc(5_000))).toBe(scale.last);
  });

  it("puts its dots at the quarters of the right end, none on an end", () => {
    const quarters = (low: number, high: number) => {
      const scale = amountScale(usdc(low), usdc(high));
      return quarterStops(scale).map((stop) => Number(amountAt(scale, stop)) / 1e6);
    };
    expect(quarters(1, 100)).toEqual([25, 50, 75]);
    expect(quarters(1, 137.42)).toEqual([34, 69, 103]);
    expect(quarters(1, 3)).toEqual([1.5, 2.26]);
  });

  it.each([0n, 5n])("is one stop, the left end, with a right end of %d not above it", (high) => {
    const scale = amountScale(5n, high);
    expect(scale.last).toBe(0);
    expect(amountAt(scale, 0)).toBe(5n);
    for (const amount of [0n, 5n, 9n]) expect(stopOf(scale, amount)).toBe(0);
    expect(quarterStops(scale)).toEqual([]);
  });

  it("still has both ends with nothing round between them", () => {
    const scale = amountScale(1n, 2n);
    expect([amountAt(scale, 0), amountAt(scale, scale.last)]).toEqual([1n, 2n]);
    expect(quarterStops(scale)).toEqual([]);
  });
});
