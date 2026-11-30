// @vitest-environment jsdom
/**
 * Buy with a stored purchase that was never submitted (xochi prod, 2026-11-30):
 * the stale "Not submitted" card must not hide the rails behind "Finish the
 * purchase above first", and once its quote expires it is abandoned.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const ACCOUNT = "0x1111111111111111111111111111111111111111";

vi.mock("wagmi", async (original) => ({
  ...(await original<typeof import("wagmi")>()),
  useAccount: () => ({ address: "0x1111111111111111111111111111111111111111", chainId: 8453 }),
  useSwitchChain: () => ({ switchChain: () => {}, isPending: false }),
  useWalletClient: () => ({ data: undefined }),
  usePublicClient: () => undefined,
}));
vi.mock("../../lib/rampHostGate.js", () => ({
  useRampHostGate: () => "ready",
  RAMP_HOST_GATE_COPY: { pending: "Waiting for host page", legacy: "Not on this site." },
}));
vi.mock("../../ramp/availability/RampRails.js", () => ({
  RampRails: () => <p>Payment apps</p>,
}));

const { BuyPanel } = await import("./BuyPanel.js");
const { getRampSummary, upsertRampSummary } = await import("../../ramp/recovery/summaries.js");
type Summary = Parameters<typeof upsertRampSummary>[0];

function summary(overrides: Partial<Summary> = {}): Summary {
  const at = new Date().toISOString();
  return {
    operation_id: "op_stale",
    direction: "onramp",
    wallet: ACCOUNT,
    rail: { id: "revolut", label: "revolut" },
    pay: { asset: { kind: "fiat", currency: "USD", decimals: 6 }, atomic: "6304792" as never },
    receive: {
      asset: {
        kind: "crypto",
        chain_id: "eip155:8453",
        asset_id: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        symbol: "USDC",
        decimals: 6,
      },
      atomic: "6000000" as never,
    },
    quote_expires_at: new Date(Date.now() + 60_000).toISOString(),
    submitted: false,
    state: "quoted",
    terminal: false,
    created_at: at,
    updated_at: at,
    ...overrides,
  };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps the rails open beside an unsubmitted purchase", () => {
  upsertRampSummary(summary());
  render(<BuyPanel active />);
  expect(screen.getByRole("heading", { name: "Not submitted" })).toBeTruthy();
  expect(screen.getByText("Payment apps")).toBeTruthy();
  expect(screen.queryByText("Finish the purchase above first")).toBeNull();
});

it("abandons an unsubmitted purchase whose quote already expired", () => {
  upsertRampSummary(summary({ quote_expires_at: new Date(Date.now() - 1).toISOString() }));
  render(<BuyPanel active />);
  expect(getRampSummary("op_stale")?.abandoned).toBe(true);
  expect(screen.queryByRole("heading", { name: /Not submitted|Quote expired/ })).toBeNull();
  expect(screen.getByText("Payment apps")).toBeTruthy();
});

it("abandons an unsubmitted purchase when its quote expires on screen", () => {
  vi.useFakeTimers();
  upsertRampSummary(summary({ quote_expires_at: new Date(Date.now() + 5_000).toISOString() }));
  render(<BuyPanel active />);
  expect(screen.getByRole("heading", { name: "Not submitted" })).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(5_002);
  });
  expect(getRampSummary("op_stale")?.abandoned).toBe(true);
  expect(screen.queryByRole("heading", { name: /Not submitted|Quote expired/ })).toBeNull();
});

it("still holds new purchases behind this wallet's submitted one", () => {
  upsertRampSummary(
    summary({
      submitted: true,
      state: "action_required",
      quote_expires_at: new Date(Date.now() - 1).toISOString(),
    }),
  );
  render(<BuyPanel active />);
  expect(screen.getByText("Finish the purchase above first")).toBeTruthy();
  expect(screen.queryByText("Payment apps")).toBeNull();
  expect(getRampSummary("op_stale")?.abandoned).toBeUndefined();
});
