// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  parseCapabilities,
  ROUTE_READINESS_UNAVAILABLE,
  TOKENS,
  type RouteModelOptions,
  type RouteToken,
  type SelectableChainId,
  type SolverCapabilities,
} from "@xochi/client";
import { useLiveRouteModel } from "./useLiveRouteModel.js";
import { MAX_TIMEOUT_MS } from "./useTimeoutAt.js";

const OBSERVED = "2026-11-29T16:00:00Z";
const VALID_UNTIL = "2026-11-29T16:01:00Z";
const VALID_UNTIL_MS = Date.parse(VALID_UNTIL);

const chains = [8453, 42161] as const;
const usdc = (chainId: (typeof chains)[number]): RouteToken => {
  const token = TOKENS[chainId]?.find((t) => t.symbol === "USDC");
  if (!token) throw new Error(`no USDC on ${chainId}`);
  return { ...token, chainId };
};
const OPTIONS: RouteModelOptions = {
  chainEnabledForRole: () => true,
  presentationTokens: Object.fromEntries(chains.map((id) => [id, [usdc(id)]])) as Partial<
    Record<SelectableChainId, readonly RouteToken[]>
  >,
};

function caps(validUntil: string): SolverCapabilities {
  const check = (status: string, reason: string) => ({
    status,
    reason,
    observed_at: OBSERVED,
    valid_until: validUntil,
  });
  const parsed = parseCapabilities({
    chains: chains.map((chain_id) => ({ chain_id, chain_name: String(chain_id), vm_type: "evm" })),
    tokens: [
      {
        symbol: "USDC",
        decimals: 6,
        roles: ["origin", "destination"],
        addresses: Object.fromEntries(chains.map((id) => [id, usdc(id).address])),
      },
    ],
    routes: [
      {
        origin: { chain_id: 8453, token: "USDC" },
        destination: { kind: "chain", chain_id: 42161, token: "USDC" },
        privacy_modes: ["public"],
      },
    ],
    stealth_chains: [],
    route_availability: [
      {
        origin: { chain_id: 8453, token: "USDC" },
        destination: { kind: "chain", chain_id: 42161, token: "USDC" },
        mode: "public",
        checks: {
          origin_price: check("active", "price_observed"),
          destination_price: check("active", "price_observed"),
          gas: { status: "unknown", reason: "not_evaluated" },
          venue: { status: "unknown", reason: "not_evaluated" },
          spendable_balance: check("unavailable", "balance_depleted"),
        },
      },
    ],
  });
  if (parsed === null) throw new Error("fixture did not parse");
  return parsed;
}

const hintOf = (model: ReturnType<typeof useLiveRouteModel>) => {
  const availability = model.resolve(
    { chainId: 8453, token: usdc(8453) },
    { kind: "chain", chainId: 42161, token: usdc(42161) },
  );
  return availability.status === "available" ? (availability.readinessHint ?? null) : availability;
};

describe("useLiveRouteModel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(VALID_UNTIL_MS - 30_000);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("rebuilds the model right after valid_until with one timeout", () => {
    const capabilities = caps(VALID_UNTIL);
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useLiveRouteModel(capabilities, "live", OPTIONS);
    });
    const first = result.current;
    const rendersBefore = renders;
    expect(hintOf(first)).toEqual({ reason: ROUTE_READINESS_UNAVAILABLE });
    expect(vi.getTimerCount()).toBe(1);

    act(() => vi.advanceTimersByTime(30_000));
    expect(result.current).toBe(first);
    expect(renders).toBe(rendersBefore);

    // Only the timer re-renders: without it nothing would, and the held
    // model and everything memoized from it would stay grey.
    act(() => vi.advanceTimersByTime(1));
    expect(renders).toBeGreaterThan(rendersBefore);
    expect(result.current).not.toBe(first);
    expect(hintOf(result.current)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("re-arms instead of firing early when the wait exceeds setTimeout's limit", () => {
    // 30 days out: past 2^31-1 ms, which setTimeout would overflow.
    const far = new Date(VALID_UNTIL_MS + 30 * 86_400_000).toISOString();
    const capabilities = caps(far);
    const { result } = renderHook(() => useLiveRouteModel(capabilities, "live", OPTIONS));
    const first = result.current;

    act(() => vi.advanceTimersByTime(MAX_TIMEOUT_MS));
    expect(result.current).toBe(first);
    expect(hintOf(result.current)).toEqual({ reason: ROUTE_READINESS_UNAVAILABLE });
    expect(vi.getTimerCount()).toBe(1);

    act(() => vi.advanceTimersByTime(Date.parse(far) - Date.now() + 1));
    expect(result.current).not.toBe(first);
    expect(hintOf(result.current)).toBeNull();
  });

  it("re-arms on new data and clears the timer on unmount", () => {
    let capabilities = caps(VALID_UNTIL);
    const { rerender, unmount } = renderHook(() =>
      useLiveRouteModel(capabilities, "live", OPTIONS),
    );
    expect(vi.getTimerCount()).toBe(1);
    capabilities = caps("2026-11-29T16:05:00Z");
    rerender();
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("schedules nothing on a stale matrix", () => {
    const capabilities = caps(VALID_UNTIL);
    renderHook(() => useLiveRouteModel(capabilities, "stale", OPTIONS));
    expect(vi.getTimerCount()).toBe(0);
  });
});
