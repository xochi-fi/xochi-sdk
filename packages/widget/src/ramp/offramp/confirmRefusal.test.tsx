// @vitest-environment jsdom

/**
 * A refused cash-out approval, end to end over S5's real maker adapter and S4's
 * real command client: the order card is the only message, and the refusal
 * still reaches the host as one coded report.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { toDiagFailureEvent, type XochiWidgetEvent } from "@xochi/widget-lib";

const sent: XochiWidgetEvent[] = [];
vi.mock("../../lib/hostBridge.js", () => ({
  hostBridge: {
    peerExtension: () => null,
    onPeerExtension: () => () => {},
    emit: (event: XochiWidgetEvent) => {
      if (event.name === "diag:failure" && toDiagFailureEvent(event) === null)
        throw new TypeError("refused");
      sent.push(event);
    },
  },
}));

const { openRampPicker } = await import("../../test/openRampPicker.js");
const { apiStub, renderTrade, TEST_ACCOUNT } = await import("../../pages/trade/harness.js");
const { WAIT, testBudget } = await import("../../test/waitBudget.js");
const { memoryOfframpPort } = await import("../../test/offrampPort.js");
const { PaymentAppSend } = await import("./PaymentAppSend.js");
const { OfframpPortContext } = await import("./port.js");
const { clearWalletSession } = await import("../../lib/walletSession.js");
type TestOfframpPort = ReturnType<typeof memoryOfframpPort>;

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 8 }) });

async function reviewAndConfirm(port: TestOfframpPort, beforeConfirm: () => void) {
  await renderTrade(
    <OfframpPortContext value={port}>
      <PaymentAppSend active />
    </OfframpPortContext>,
    { connected: true },
  );
  fireEvent.change(await screen.findByLabelText("USDC to cash out", {}, WAIT), {
    target: { value: "25" },
  });
  await openRampPicker("Payout app");
  fireEvent.click(await screen.findByRole("button", { name: /Wise/ }, WAIT));
  fireEvent.click(screen.getByRole("button", { name: "Get estimate" }));
  await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
  const form = within(screen.getByRole("form", { name: "Payout account" }));
  fireEvent.change(form.getByLabelText(/Your own .* account/), {
    target: { value: "synthetic-own-handle-42" },
  });
  fireEvent.click(form.getByLabelText(/account is mine/));
  fireEvent.click(form.getByRole("button", { name: "Use this account" }));
  fireEvent.click(screen.getByLabelText(/I accept the terms/));
  beforeConfirm();
  fireEvent.click(screen.getByRole("button", { name: "Confirm cash-out" }));
  return screen.findByRole("region", { name: "Cash-out order" }, WAIT);
}

const reports = () =>
  sent.filter((e) => e.name === "diag:failure" && e.flow === "cashout" && e.stage === "review");

beforeEach(() => {
  sent.length = 0;
  clearWalletSession();
  window.localStorage.clear();
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("words a refusal once, on the card, and reports it under its own code", async () => {
  const port = memoryOfframpPort({ account: TEST_ACCOUNT });
  // Peer asks for seller setup between the estimate and the click. S4 re-reads the
  // offers at approve, sees the rail is no longer available and refuses quote_changed.
  const order = await reviewAndConfirm(port, () => {
    port.maker.ready.sellerSetup = "required";
  });
  await within(order).findByText("Terms changed. Nothing deposited.", {}, WAIT);
  await waitFor(() => expect(reports()).toHaveLength(1), WAIT);
  expect(reports()[0]).toEqual({
    name: "diag:failure",
    kind: "failure",
    flow: "cashout",
    stage: "review",
    code: "estimate_changed",
  });
  // Nothing moved, so the host hears the operation end and clears its progress notice.
  expect(sent.filter((e) => e.name === "ramp:terminal")).toMatchObject([{ peer: "failed" }]);
  expect(sent.filter((e) => e.name === "ramp:recovery-required")).toEqual([]);
  // The card is the one message: no notice line restates or contradicts it.
  expect(screen.queryByText(/Estimate changed|Estimate expired|Peer declined/)).toBeNull();
  expect(port.signed).toEqual([]);
});
