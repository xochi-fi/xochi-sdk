// @vitest-environment jsdom

/**
 * A sign ceremony refused before funds could move is shown on the confirm
 * surface, with the quote still on it (xochi-widget#12, #13). The machine side
 * (the refusal is raised, the intent stays `quoted`, `view()` reports it in the
 * receipt's signing slot) is pinned in packages/machine/src/machine.test.ts;
 * this pins what the user reads off that slot.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ViewportInsets } from "@xochi/widget-lib";
import { startHostBridge } from "../../lib/hostBridge.js";
import { mapQuoteResponse, type SignRefusal } from "@xochi/client";
import { renderTrade, apiStub } from "./harness.js";
import { SwapFlowModal, type IntentView } from "../../components/SwapFlowModal.js";
import { DEFAULT_DESTINATION } from "../../types/intent.js";
import { quoteWire } from "../../test/intentHarness.js";
import { testBudget } from "../../test/waitBudget.js";
import type { QuoteResponseWire } from "@xochi/client";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 0 }) });

beforeEach(() => {
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const quote = mapQuoteResponse(quoteWire() as unknown as QuoteResponseWire);

const intentView = (refusal: SignRefusal | null): IntentView => ({
  status: "quoted",
  error: null,
  refundReason: null,
  intentId: quote.intentId ?? null,
  quoteId: quote.quoteId ?? null,
  txHash: null,
  receivingTxHash: null,
  settlementTxHash: null,
  settlementChainId: null,
  substatus: null,
  quote,
  permitType: "erc3009",
  approval: "none",
  approvalMayNeedReset: false,
  notExecuted: false,
  unlimitedApproval: false,
  setUnlimitedApproval: () => {},
  awaitingPull: false,
  isSigningPull: false,
  quoteExpiresIn: 40,
  raceEvents: [],
  fillMs: null,
  attestedDeposit: null,
  pollExhausted: false,
  receipt: {
    phase: "confirm",
    signing: refusal ? { kind: "refused", refusal } : { kind: "ready", signatures: 1 },
  },
});

function confirmSheet(
  intent: IntentView,
  onRetry: () => void,
  onConfirm?: () => void,
  { open = true, compactApproval = intent.approval === "required" } = {},
) {
  return (
    <SwapFlowModal
      open={open}
      intent={intent}
      compactApproval={compactApproval}
      fromAmount="1000000"
      fromSymbol="USDC"
      fromDecimals={6}
      toSymbol="WETH"
      toDecimals={18}
      receivedAmount="0.0005"
      fromChainId={8453}
      toChainId={42161}
      destination={DEFAULT_DESTINATION}
      isCrossChain
      onConfirm={onConfirm ?? (() => {})}
      onCancelSign={() => {}}
      onRetry={onRetry}
      onClose={() => {}}
    />
  );
}
const openConfirm = (refusal: SignRefusal | null, onRetry = () => {}) =>
  renderTrade(confirmSheet(intentView(refusal), onRetry));

const notice = (): string => document.querySelector(".swap-flow-notice")?.textContent ?? "";

describe("a refused sign ceremony is shown, with the quote kept", () => {
  it("names the chain to switch to", async () => {
    await openConfirm({ kind: "wrong_chain", chainId: 8453 });
    // This consumer mounted the modal already open, so the original trap applies.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    expect(notice()).toBe("Switch to Base, then confirm.");
    // Still the confirm surface over the same quote.
    expect(screen.getByRole("heading", { name: "Review swap" })).toBeTruthy();
  });

  it("offers a new quote when the payout did not match", async () => {
    let retried = 0;
    await openConfirm({ kind: "payout_mismatch" }, () => {
      retried += 1;
    });
    expect(notice()).toContain("Quote didn't match the screen. Nothing signed.");
    expect(screen.getByRole("heading", { name: "Review swap" })).toBeTruthy();
    screen.getByRole("button", { name: "New quote" }).click();
    expect(retried).toBe(1);
  });

  it("offers a new quote when the wallet changed", async () => {
    await openConfirm({ kind: "wallet_changed" });
    expect(notice()).toContain("Wallet changed.");
  });

  it("says nothing moved when the payment authorization pointed elsewhere", async () => {
    let retried = 0;
    await openConfirm({ kind: "pull_unpinned" }, () => {
      retried += 1;
    });
    expect(notice()).toContain("Unsafe payment address. Nothing signed or moved.");
    expect(screen.getByRole("heading", { name: "Review swap" })).toBeTruthy();
    screen.getByRole("button", { name: "New quote" }).click();
    expect(retried).toBe(1);
  });

  it("says the token needs approval first", async () => {
    await openConfirm({ kind: "approval_required" });
    expect(notice()).toBe("Approve USDC first. Press Confirm.");
    // Approving and pressing Confirm clears it; a new quote would not help.
    expect(screen.queryByRole("button", { name: "New quote" })).toBeNull();
  });

  it("shows nothing when nothing was refused", async () => {
    await openConfirm(null);
    expect(document.querySelector(".swap-flow-notice")).toBeNull();
  });
});

it("keeps a network recheck actionable but moves focus off expired Confirm until a fresh quote", async () => {
  const confirm = vi.fn();
  const refresh = vi.fn();
  const ready: IntentView = {
    ...intentView(null),
    permitType: "permit2",
    approval: "required",
  };
  let update: (view: IntentView) => void;
  function Review() {
    const [intent, setIntent] = useState(ready);
    update = setIntent;
    return confirmSheet(intent, refresh, confirm);
  }
  await renderTrade(<Review />);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Confirm swap" });
  expect(button.querySelector("time")).toBeTruthy();
  act(() =>
    update({ ...ready, receipt: intentView({ kind: "wrong_chain", chainId: 8453 }).receipt }),
  );
  expect(notice()).toBe("Switch to Base, then confirm.");
  expect(button.classList.contains("cd-approval__recheck")).toBe(true);
  button.focus();
  fireEvent.click(button);
  expect(confirm).toHaveBeenCalledOnce();
  act(() => update({ ...ready, status: "expired", quoteExpiresIn: 0 }));
  const retry = screen.getByRole("button", { name: "Refresh" });
  expect(document.activeElement).toBe(retry);
  expect(button.disabled).toBe(true);
  expect(button.querySelector("time")).toBeNull();
  fireEvent.click(button);
  expect(confirm).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(retry);
  expect(refresh).toHaveBeenCalledOnce();
  act(() => update({ ...ready, status: "quoting" }));
  expect(button.disabled).toBe(true);
  act(() => update(ready));
  expect(button.disabled).toBe(false);
  expect(button.querySelector("time")).toBeTruthy();
  expect(notice()).toBe("");
  expect(confirm).toHaveBeenCalledOnce();
});

it("takes focus only for an opening compact approval and owns it until dismissal", async () => {
  const ready: IntentView = { ...intentView(null), permitType: "permit2", approval: "required" };
  const closed = { open: false, compactApproval: true, intent: ready };
  let show: (state: typeof closed) => void;
  function Review() {
    const [state, setState] = useState(closed);
    show = setState;
    return confirmSheet(state.intent, () => {}, undefined, state);
  }
  const trigger = document.createElement("button");
  document.body.append(trigger);
  try {
    const { unmount } = await renderTrade(<Review />);
    const close = () => screen.getByRole("button", { name: "Close" });
    const confirm = () => screen.getByRole("button", { name: "Confirm swap" });
    const open = { ...closed, open: true };
    const wide = { ...open, compactApproval: false };
    const covered = { ...open, intent: { ...ready, approval: "covered" as const } };
    // The compact feature must not take over a different opening, even
    // if the frame or allowance changes underneath that review.
    for (const start of [wide, covered, { ...open, intent: intentView(null) }]) {
      trigger.focus();
      act(() => show(start));
      expect(document.activeElement).toBe(trigger);
      confirm().focus();
      act(() => show(open));
      expect(document.activeElement).toBe(confirm());
      act(() => show(closed));
    }
    trigger.focus();
    act(() => show(open));
    expect(document.activeElement).toBe(close());
    fireEvent.keyDown(close(), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(confirm());
    for (const next of [wide, covered, open]) {
      act(() => show(next));
      expect(document.activeElement).toBe(confirm());
      fireEvent.keyDown(confirm(), { key: "Tab" });
      expect(document.activeElement).toBe(close());
      confirm().focus();
    }
    close().focus();
    act(() =>
      show({
        ...open,
        intent: {
          ...ready,
          status: "signing",
          receipt: { ...ready.receipt, phase: "awaiting-wallet" },
        },
      }),
    );
    expect(document.activeElement).toBe(close());
    act(() => show(open));
    confirm().focus();
    act(() => show({ ...open, intent: { ...ready, status: "expired", quoteExpiresIn: 0 } }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Refresh" }));
    close().focus();
    fireEvent.keyDown(close(), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    act(() => show(closed));
    expect(document.activeElement).toBe(trigger);
    act(() => show(open));
    expect(document.activeElement).toBe(close());
    unmount();
    expect(document.activeElement).toBe(trigger);
  } finally {
    trigger.remove();
  }
});

it.each(["width", "allowance"])(
  "recovers focus on expiry after a late %s change without overriding the user",
  async (change) => {
    const ready: IntentView = {
      ...intentView(null),
      permitType: "permit2",
      approval: change === "width" ? "required" : "unknown",
    };
    const retry = vi.fn();
    const closed = {
      open: false,
      compactApproval: change !== "width",
      intent: change === "width" ? ready : { ...ready, approval: "covered" as const },
    };
    let show: (state: typeof closed) => void;
    function Review() {
      const [state, setState] = useState(closed);
      show = setState;
      return confirmSheet(state.intent, retry, undefined, state);
    }
    await renderTrade(<Review />);
    act(() => show({ ...closed, open: true }));
    const confirm = screen.getByRole("button", { name: "Confirm swap" });
    confirm.focus();
    const current = { open: true, compactApproval: true, intent: ready };
    const expire = () =>
      act(() => show({ ...current, intent: { ...ready, status: "expired", quoteExpiresIn: 0 } }));
    const showReady = () => act(() => show(current));
    showReady();
    expect(document.activeElement).toBe(confirm);
    expire();
    const refresh = screen.getByRole("button", { name: "Refresh" });
    expect(document.activeElement).toBe(refresh);
    fireEvent.click(refresh);
    expect(retry).toHaveBeenCalledOnce();
    act(() =>
      show({
        ...current,
        intent: { ...ready, status: "quoting", error: "Quote expired", quoteExpiresIn: 0 },
      }),
    );
    expect(document.activeElement).toBe(refresh);
    showReady();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    cancel.focus();
    expire();
    expect(document.activeElement).toBe(cancel);
    const choice = screen.getByRole("checkbox", { name: "Unlimited approval" });
    screen.getByRole("button", { name: "Refresh" }).focus();
    choice.focus();
    showReady();
    expect(document.activeElement).toBe(choice);
  },
);

it.each(["width", "replacement", "allowance"])(
  "fits the first compact view after expiry following a change of %s",
  async (change) => {
    vi.stubGlobal("parent", { postMessage: vi.fn() });
    vi.stubGlobal("innerHeight", 434);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const lease = startHostBridge();
    try {
      let report: ((value: ViewportInsets) => void) | undefined;
      vi.spyOn(lease.bridge!, "onViewport").mockImplementation((listener) => {
        report = listener;
        listener({ top: 0, bottom: 0, room: 200 }); // Synchronous replay from another height.
        return () => {
          report = undefined;
        };
      });
      const ready: IntentView = {
        ...intentView(null),
        permitType: "permit2",
        approval: change === "allowance" ? "covered" : "required",
      };
      const replacement = { ...ready, quote: { ...quote } };
      let show: (state: { intent: IntentView; phone: boolean }) => void;
      function Review() {
        const [state, setState] = useState({ intent: ready, phone: change !== "width" });
        show = setState;
        return (
          <div id="root">
            {confirmSheet(state.intent, vi.fn(), undefined, { compactApproval: state.phone })}
          </div>
        );
      }
      await renderTrade(<Review />);
      const panel = document.querySelector<HTMLElement>(".swap-flow-modal")!;
      const root = document.getElementById("root")!;
      Object.defineProperty(panel, "scrollHeight", { value: 462 });
      panel.style.margin = "8px";
      const room = (room: number) => act(() => report?.({ top: 0, bottom: 0, room }));
      if (change === "replacement") {
        room(73);
        act(() => show({ intent: { ...ready, status: "quoting" }, phone: false }));
        act(() => show({ intent: replacement, phone: false }));
      }
      const expired: IntentView = {
        ...(change === "replacement" ? replacement : ready),
        status: "expired",
        quoteExpiresIn: 0,
      };
      act(() => show({ intent: expired, phone: change === "allowance" }));
      expect(root.style.minHeight).toBe("");
      if (change === "allowance") room(73);
      act(() => show({ intent: { ...expired, approval: "unknown" }, phone: true }));
      if (change !== "allowance") {
        expect(root.style.minHeight).toBe("");
        room(73);
      }
      expect(root.style.minHeight).toBe("478px");
    } finally {
      lease.stop();
    }
  },
);
