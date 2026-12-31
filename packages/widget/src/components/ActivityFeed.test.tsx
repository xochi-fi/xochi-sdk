// @vitest-environment jsdom
import { atomic } from "@xochi/client";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { apiStub, renderTrade, TEST_ACCOUNT } from "../pages/trade/harness.js";
import { ROUTE_RECEIVED } from "../test/routePort.js";
import type { RampOperationSummary } from "../ramp/recovery/summaries.js";
import { ActivityFeed } from "./ActivityFeed.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  [{ terminal: true }, "Done", "26 USD paid"],
  [{}, "Pending", "26 USD paid"],
  [{ payout_state: "held" }, "Held", "Held by Peer"],
  [{ abandoned: true }, "Unconfirmed", "Dismissed. Don’t pay again."],
  [{ state: "action_required" }, "Pending", "Waiting for you"],
] as const)("shows a Wise Buy %o as %s", async (changes, status, detail) => {
  vi.stubGlobal("fetch", apiStub({}));
  const at = new Date().toISOString();
  const purchase: RampOperationSummary = {
    operation_id: "purchase_local",
    direction: "onramp",
    wallet: TEST_ACCOUNT.toLowerCase(),
    rail: { id: "wise", label: "Wise" },
    pay: { asset: { kind: "fiat", currency: "USD", decimals: 6 }, atomic: atomic("26000000") },
    receive: ROUTE_RECEIVED,
    quote_expires_at: at,
    submitted: true,
    state: "completed",
    terminal: false,
    created_at: at,
    updated_at: at,
    ...changes,
  };
  await renderTrade(
    <ActivityFeed
      activities={[]}
      localHistory={{ sends: [], purchases: [purchase], cashOuts: [] }}
      isLoading={false}
      error={null}
      hasMore={false}
      isConnected
      connectedWallet={TEST_ACCOUNT}
      needsSignIn={false}
      isSigningIn={false}
      onSignIn={vi.fn()}
      onRefresh={vi.fn()}
      onLoadMore={vi.fn()}
      onOpenPurchase={vi.fn()}
      embedded
    />,
    { connected: true },
  );
  fireEvent.click(document.querySelector("button.activity-line")!);
  expect(screen.getByText(status)).toBeTruthy();
  expect(screen.getByText(detail)).toBeTruthy();
});
