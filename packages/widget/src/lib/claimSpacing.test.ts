/** Claim-all spacing: random 30 s to 15 min gaps between claims, none for "Claim all now". */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLAIM_SPACING_MAX_MS,
  CLAIM_SPACING_MIN_MS,
  claimSpacingDelay,
  runSpaced,
  secureRandom,
} from "./claimSpacing.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("claimSpacingDelay", () => {
  it("stays within 30 s to 15 min", () => {
    expect(CLAIM_SPACING_MIN_MS).toBe(30_000);
    expect(CLAIM_SPACING_MAX_MS).toBe(900_000);
    expect(claimSpacingDelay(() => 0)).toBe(30_000);
    expect(claimSpacingDelay(() => 0.999999999)).toBe(900_000);
    expect(claimSpacingDelay(() => 0.5)).toBe(465_000);
    for (let i = 0; i < 200; i++) {
      const ms = claimSpacingDelay();
      expect(ms).toBeGreaterThanOrEqual(CLAIM_SPACING_MIN_MS);
      expect(ms).toBeLessThanOrEqual(CLAIM_SPACING_MAX_MS);
    }
  });

  it("draws from the CSPRNG", () => {
    const spy = vi.spyOn(crypto, "getRandomValues");
    const r = secureRandom();
    expect(spy).toHaveBeenCalled();
    expect(r).toBeGreaterThanOrEqual(0);
    expect(r).toBeLessThan(1);
  });
});

describe("runSpaced (fake timers)", () => {
  it("claims the first at once, then waits a random gap before each next one", async () => {
    vi.useFakeTimers();
    const claimed: string[] = [];
    const waits: [number, number][] = [];
    const randoms = [0, 1];
    const run = runSpaced(
      ["a", "b", "c"],
      (item) => {
        claimed.push(item);
        return Promise.resolve("continue");
      },
      {
        now: false,
        random: () => randoms.shift()!,
        signal: new AbortController().signal,
        onWait: (ms, remaining) => waits.push([ms, remaining]),
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(claimed).toEqual(["a"]);
    expect(waits).toEqual([[30_000, 2]]);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(claimed).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(claimed).toEqual(["a", "b"]);
    expect(waits).toEqual([
      [30_000, 2],
      [900_000, 1],
    ]);

    await vi.advanceTimersByTimeAsync(899_999);
    expect(claimed).toEqual(["a", "b"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toBe(3);
    expect(claimed).toEqual(["a", "b", "c"]);
    // No timer is left behind after the last claim.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("Claim all now: no gaps", async () => {
    vi.useFakeTimers();
    const claimed: string[] = [];
    const onWait = vi.fn();
    const ran = await runSpaced(
      ["a", "b", "c"],
      (item) => {
        claimed.push(item);
        return Promise.resolve("continue");
      },
      { now: true, signal: new AbortController().signal, onWait },
    );
    expect(ran).toBe(3);
    expect(claimed).toEqual(["a", "b", "c"]);
    expect(onWait).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops during a gap when aborted, and on a claim that says stop", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const claimed: string[] = [];
    const run = runSpaced(
      ["a", "b"],
      (item) => {
        claimed.push(item);
        return Promise.resolve("continue");
      },
      { now: false, random: () => 0.5, signal: controller.signal },
    );
    await vi.advanceTimersByTimeAsync(10_000);
    controller.abort();
    expect(await run).toBe(1);
    expect(claimed).toEqual(["a"]);
    expect(vi.getTimerCount()).toBe(0);

    const stopped = await runSpaced(["x", "y"], () => Promise.resolve("stop"), {
      now: true,
      signal: new AbortController().signal,
    });
    expect(stopped).toBe(1);
  });
});
