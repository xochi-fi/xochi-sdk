// @vitest-environment jsdom

/**
 * The prove lock an issuer refusal sets: it holds while the retry time is
 * pending, ticks, lifts on time, and belongs to the wallet that asked.
 */

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";

import type { CredentialRefusal } from "./request.js";
import { useRefusalLock } from "./useRefusalLock.js";

const ALICE: Address = "0x1111111111111111111111111111111111111111";
const BOB: Address = "0x2222222222222222222222222222222222222222";
const START = Date.UTC(2026, 11, 6, 15, 5, 0);

const rateLimited: CredentialRefusal = {
  status: 429,
  code: "RATE_LIMITED_HOLDER",
  rawCode: null,
  message: "rate limited",
  retryAfterSeconds: 3,
};

describe("useRefusalLock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const render = (holder: Address | undefined = ALICE) =>
    renderHook(({ who }: { who: Address | undefined }) => useRefusalLock(who), {
      initialProps: { who: holder } as { who: Address | undefined },
    });

  it("locks until the retry time, ticking, then lifts on time", () => {
    const { result } = render();
    expect(result.current).toMatchObject({ refusal: null, waiting: false });
    expect(result.current.locked()).toBe(false);

    act(() => result.current.refuse(ALICE, rateLimited, START + 3_000));
    expect(result.current).toMatchObject({
      refusal: rateLimited,
      retryAtMs: START + 3_000,
      waiting: true,
      nowMs: START,
    });
    expect(result.current.locked()).toBe(true);

    act(() => void vi.advanceTimersByTime(1_000));
    expect(result.current).toMatchObject({ waiting: true, nowMs: START + 1_000 });

    act(() => void vi.advanceTimersByTime(2_000));
    expect(result.current).toMatchObject({ waiting: false, nowMs: START + 3_000 });
    expect(result.current.locked()).toBe(false);
    // The copy stays (it still says when); only the lock lifts.
    expect(result.current.refusal).toBe(rateLimited);
    // No timer is left running once the lock lifted.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never locks without a retry time", () => {
    const { result } = render();
    act(() =>
      result.current.refuse(ALICE, { ...rateLimited, code: "BAD_SIGNATURE", status: 403 }, null),
    );
    expect(result.current).toMatchObject({ waiting: false, retryAtMs: null });
    expect(result.current.refusal?.code).toBe("BAD_SIGNATURE");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops the refusal and the lock when the wallet changes, and does not restore them", () => {
    const { result, rerender } = render();
    act(() => result.current.refuse(ALICE, rateLimited, START + 60_000));
    expect(result.current.locked()).toBe(true);

    rerender({ who: BOB });
    expect(result.current).toMatchObject({ refusal: null, retryAtMs: null, waiting: false });
    expect(result.current.locked()).toBe(false);

    rerender({ who: ALICE });
    expect(result.current).toMatchObject({ refusal: null, waiting: false });

    rerender({ who: undefined });
    expect(result.current.refusal).toBeNull();
  });

  it("ignores a refusal recorded for a wallet that is no longer connected", () => {
    const { result } = render(BOB);
    act(() => result.current.refuse(ALICE, rateLimited, START + 60_000));
    expect(result.current).toMatchObject({ refusal: null, waiting: false });
    expect(result.current.locked()).toBe(false);
  });

  it("keeps each chain's refusal for the same wallet across chain switches", () => {
    const { result, rerender } = renderHook(
      ({ chain }: { chain: number }) => useRefusalLock(ALICE, chain),
      { initialProps: { chain: 84532 } },
    );
    act(() => result.current.refuse(ALICE, rateLimited, START + 60_000));
    rerender({ chain: 11155111 });
    expect(result.current).toMatchObject({ refusal: null, waiting: false });
    expect(result.current.locked()).toBe(false);
    rerender({ chain: 84532 });
    expect(result.current).toMatchObject({ refusal: rateLimited, waiting: true });
    expect(result.current.locked()).toBe(true);
    // Clearing on Sepolia leaves Base's lock.
    rerender({ chain: 11155111 });
    act(() => result.current.clear());
    rerender({ chain: 84532 });
    expect(result.current.locked()).toBe(true);
  });

  it("clears on a new attempt", () => {
    const { result } = render();
    act(() => result.current.refuse(ALICE, rateLimited, START + 60_000));
    act(() => result.current.clear());
    expect(result.current).toMatchObject({ refusal: null, waiting: false });
  });
});
