// @vitest-environment jsdom
/**
 * Buy with a stored purchase that was never submitted (xochi prod, 2026-11-30):
 * the stale "Not submitted" card hid the rails behind "Finish the purchase
 * above first". Unsubmitted purchases are no longer stored, and one an
 * earlier version stored is purged on load.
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
const {
  dismissRampSummary,
  getRampSummary,
  markRampOperationLive,
  undismissRampSummary,
  upsertRampSummary,
} = await import("../../ramp/recovery/summaries.js");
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
  window.history.replaceState(null, "", "/");
});

it("ignores a stored unsubmitted purchase and keeps the rails open", () => {
  // As an earlier version left it: written at review, never submitted.
  window.localStorage.setItem("xochi_local_ramps", JSON.stringify([summary()]));
  render(<BuyPanel active />);
  expect(screen.queryByRole("heading", { name: /Not submitted|Quote expired/ })).toBeNull();
  expect(screen.queryByText("Finish the purchase above first")).toBeNull();
  expect(screen.getByText("Payment apps")).toBeTruthy();
  expect(getRampSummary("op_stale")).toBeUndefined();
});

it("keeps a handed-off draft behind this wallet's submitted purchase", () => {
  window.history.replaceState(
    null,
    "",
    "/embed?initialTab=trade&initialMode=onramp#peer-buy?amount=6&currency=USD&rail=revolut",
  );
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

it("shows a reopened purchase only after the one under way in Buy", () => {
  upsertRampSummary(summary({ operation_id: "op_old", submitted: true, state: "in_doubt" }));
  dismissRampSummary("op_old");
  upsertRampSummary(summary({ operation_id: "op_live", submitted: true, state: "in_doubt" }));
  markRampOperationLive("op_live");
  render(<BuyPanel active />);
  act(() => void undismissRampSummary("op_old"));
  expect(screen.getByText("Payment apps")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Resume purchase" })).toBeNull();
  act(() => {
    upsertRampSummary({ ...getRampSummary("op_live")!, state: "completed", terminal: true });
    markRampOperationLive("op_live", false);
  });
  expect(screen.getByRole("heading", { name: "Resume purchase" })).toBeTruthy();
  expect(screen.queryByText("Payment apps")).toBeNull();
});

it("offers no new purchase while a reopened one waits behind a finished one", () => {
  upsertRampSummary(summary({ operation_id: "op_old", submitted: true, state: "in_doubt" }));
  dismissRampSummary("op_old");
  upsertRampSummary(summary({ operation_id: "op_done", submitted: true, state: "in_doubt" }));
  render(<BuyPanel active />);
  act(() =>
    upsertRampSummary({ ...getRampSummary("op_done")!, state: "completed", terminal: true }),
  );
  expect(screen.getByText("Payment apps")).toBeTruthy();
  act(() => void undismissRampSummary("op_old"));
  expect(screen.queryByText("Payment apps")).toBeNull();
});

it("never reopens a finished purchase", () => {
  upsertRampSummary(summary({ submitted: true, state: "failed", terminal: true, abandoned: true }));
  expect(undismissRampSummary("op_stale")).toBe(false);
  expect(getRampSummary("op_stale")?.abandoned).toBe(true);
});
