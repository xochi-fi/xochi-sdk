// @vitest-environment jsdom

/**
 * The flow's own status poll can see a private swap's TERMINAL status-only
 * answer (`legs_withheld: true`, SPEC §5.1) before the activity feed's poll
 * does. Its capture write then turns the record terminal, and the feed never
 * polls a terminal record again, so the served verdict has to ride that write
 * or the row's wallet sign-in offer never appears. Before the flow has read
 * the intent at all, its write must leave the feed's verdict alone.
 *
 * `useSwapFlow` is driven with the intent it would get from `useIntent`; the
 * capture write, the stored record and the feed row are all real.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import type { IntentStatus } from "../../types/intent.js";
import { renderTrade, apiStub, TEST_ACCOUNT } from "./harness.js";
import { useSwapFlow } from "./useSwapFlow.js";
import { TOKENS } from "./config.js";
import type { UseIntentReturn } from "../../hooks/useIntent.js";
import { listLocalSwaps, mergeHistorySwap, refreshLocalSwaps } from "../../lib/localActivity.js";
import { IntentTimeline } from "../../components/IntentTimeline.js";
import { ActivityFeed } from "../../components/ActivityFeed.js";
import { LINKS_SIGN_IN_LABEL } from "../../components/LinksSignIn.js";
import { STORAGE_KEYS } from "../../constants.js";
import { testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 2, waits: 0 }) });

const INTENT_ID = "xi_flow_capture";
const noop = (): void => {};

/** A dispatched stealth intent as `useIntent` reports it, overridden per step. */
const intentAt = (status: IntentStatus, legsWithheld: boolean | null): UseIntentReturn => ({
  status,
  quote: null,
  error: null,
  refundReason: null,
  txHash: null,
  receivingTxHash: null,
  settlementTxHash: null,
  settlementChainId: null,
  substatus: null,
  legsWithheld,
  escrow: null,
  longTailTerms: null,
  reconciling: false,
  intentId: INTENT_ID,
  quoteId: "xq_flow_capture",
  quotedAddress: TEST_ACCOUNT,
  quotedFromAmount: "5000000",
  quotedAmount: "5000000",
  quotedSide: "pay",
  declinedRequest: null,
  attestedDeposit: null,
  pollExhausted: false,
  receipt: {
    phase: status === "completed" ? "success" : "settling",
    quote: { kind: "none" },
    payout: { kind: "none" },
    cost: { kind: "none" },
    settlement: {
      mode: "stealth",
      label: "Stealth",
      recipient: "one_time_address",
      amount: "visible",
      recipientAction: "claim",
    },
    signing: { kind: "unavailable" },
  },
  isLoading: false,
  canSign: false,
  canAllocateDepositRoute: false,
  feeRate: "0.22",
  tierName: "Standard",
  permitType: "none",
  approval: "none",
  approvalMayNeedReset: false,
  notExecuted: false,
  unlimitedApproval: false,
  setUnlimitedApproval: noop,
  isApproving: false,
  requestQuote: noop,
  acknowledgeHighFee: noop,
  signInForHighFeeReview: async () => false,
  dismissHighFeeReview: noop,
  holdQuotes: () => undefined,
  allocateDepositRoute: () => Promise.resolve(false),
  sign: () => true,
  cancelSign: () => false,
  signPull: noop,
  reset: noop,
  resume: noop,
  awaitingPull: false,
  isSigningPull: false,
  quoteExpiresIn: null,
  refreshQuote: noop,
  raceEvents: [],
  fillMs: null,
});

let setIntent: (next: UseIntentReturn) => void = noop;

/** The swap panel's flow group with nothing but its capture write observable. */
function FlowProbe({
  initial,
  payee = "self",
  showTimeline = false,
}: {
  initial: UseIntentReturn;
  payee?: "self" | "other";
  showTimeline?: boolean;
}) {
  const [intent, set] = useState(initial);
  setIntent = set;
  const flow = useSwapFlow({
    prefill: null,
    intent,
    isConnected: true,
    address: TEST_ACCOUNT,
    connectedChainId: 8453,
    fromChainId: 8453,
    toChainId: 42161,
    fromToken: TOKENS[8453][0],
    toToken: TOKENS[42161][0],
    routeCheck: { status: "supported" },
    snapshotRoute: vi.fn(),
    applyRoute: noop,
    amount: "5",
    amountBigInt: 5_000_000n,
    sliding: false,
    slideAsks: false,
    insufficientBalance: false,
    currentBalance: 5_000_000n,
    balanceFills: true,
    routeMaxOffered: false,
    excessiveSlippage: false,
    lossCopy: { title: "", line: "", reason: "", cause: "rate" },
    orderOutOfBounds: false,
    setAmount: noop,
    anchorReceive: noop,
    selectedSettlement: "stealth",
    settlement: "stealth",
    settlementFix: null,
    destination: { type: "stealth", chainId: 42161, shielded: false },
    recipientMissing: false,
    recipientInvalid: false,
    restoreSettlement: noop,
    clearRecipient: noop,
    restoreRecipientTag: noop,
    restoreRefundAddress: noop,
    stealthPayee: payee,
    restoreStealthRecipient: noop,
    flowOpen: true,
    setFlowOpen: noop,
    resumed: null,
    setResumed: noop,
  });
  return showTimeline ? (
    <IntentTimeline
      status={intent.status}
      isCrossChain
      fromChainId={8453}
      toChainId={42161}
      txHash={null}
      fillStartedAt={flow.fillStartedAt}
      expectedFillSeconds={flow.expectedFillSeconds}
    />
  ) : null;
}

const stored = () => listLocalSwaps(TEST_ACCOUNT).find((r) => r.id === INTENT_ID);

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

it("keeps the open timeline running even when persisting Activity fails", async () => {
  const setItem = Storage.prototype.setItem;
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key.startsWith(STORAGE_KEYS.localActivityPrefix)) throw new Error("storage unavailable");
    setItem.call(this, key, value);
  });
  const log = vi.spyOn(console, "error").mockImplementation(noop);
  try {
    await renderTrade(<FlowProbe initial={intentAt("awaiting_deposit", null)} showTimeline />, {
      connected: true,
    });
    vi.useFakeTimers();
    act(() => vi.advanceTimersByTime(700_000));
    act(() => setIntent(intentAt("settling", null)));
    expect(stored()).toBeUndefined();
    expect(screen.queryByText("This is taking longer than usual.")).toBeNull();
    act(() => vi.advanceTimersByTime(90_000));
    expect(screen.getByText("This is taking longer than usual.")).toBeTruthy();
  } finally {
    vi.useRealTimers();
    write.mockRestore();
    log.mockRestore();
  }
});

it("shows the original quote's fill bound after activity merges with server history", async () => {
  const initial = intentAt("settling", null);
  initial.quote = {
    success: true,
    canSolve: true,
    intentId: INTENT_ID,
    quoteId: "xq_flow_capture",
    toAmount: "4900000",
    minToAmount: "4850000",
    xochiFee: "100000",
    xochiFeeRate: "0.22",
    estimatedGasCost: "0",
    expiry: "2026-01-01T00:00:00.000Z",
    gasless: false,
    settlementOptions: [],
    expectedFillSeconds: 30,
  };
  await renderTrade(<FlowProbe initial={initial} />, { connected: true });
  const record = stored();
  if (!record) throw new Error("expected the captured record");
  const server = { ...record, data: { ...record.data, expectedFillSeconds: undefined } };
  cleanup();

  await renderTrade(
    <ActivityFeed
      activities={[mergeHistorySwap(server, record)]}
      isLoading={false}
      error={null}
      hasMore={false}
      isConnected
      needsSignIn={false}
      isSigningIn={false}
      onSignIn={noop}
      onRefresh={noop}
      onLoadMore={noop}
    />,
    { connected: true },
  );
  vi.useFakeTimers();
  try {
    fireEvent.click(document.querySelector<HTMLElement>("button.activity-line")!);
    // The bar counts against the quote's own fill time, and turns slow past it.
    const line = () => document.querySelector(".step-progress__line")?.textContent;
    expect(line()).toMatch(/^Moving.* of ≈ 0:30$/);
    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(line()).toMatch(/^Slower than usual/);
  } finally {
    vi.useRealTimers();
  }
});

describe("the flow capture carries the served legs_withheld verdict", () => {
  it("keeps the sign-in offer when the flow poll saw the terminal anonymous answer first", async () => {
    await renderTrade(<FlowProbe initial={intentAt("settling", null)} />, { connected: true });
    // Before any status read there is no verdict to persist.
    expect(stored()?.intentStatus).toBe("settling");
    expect(stored()?.legsWithheld).toBeUndefined();

    // The flow poll's terminal anonymous read lands first.
    act(() => setIntent(intentAt("completed", true)));
    expect(stored()?.intentStatus).toBe("completed");
    expect(stored()?.legsWithheld).toBe(true);

    // The feed never polls a terminal record, so this verdict is final.
    const getStatus = vi.fn(() => Promise.resolve(null));
    await refreshLocalSwaps(TEST_ACCOUNT, getStatus, () => true);
    expect(getStatus).not.toHaveBeenCalled();
    cleanup();

    const record = stored();
    if (!record) throw new Error("expected the captured record");
    await renderTrade(
      <ActivityFeed
        activities={[record]}
        isLoading={false}
        error={null}
        hasMore={false}
        isConnected
        connectedWallet={TEST_ACCOUNT}
        needsSignIn
        isSigningIn={false}
        onSignIn={noop}
        onRefresh={noop}
        onLoadMore={noop}
      />,
      { connected: true },
    );
    fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
    fireEvent.click(document.querySelector("button.activity-line") as HTMLElement);
    expect(screen.getByRole("button", { name: LINKS_SIGN_IN_LABEL })).not.toBeNull();
  });

  it("clears a stored verdict when the flow poll reads the owner view", async () => {
    await renderTrade(<FlowProbe initial={intentAt("settling", true)} />, { connected: true });
    expect(stored()?.legsWithheld).toBe(true);

    act(() => setIntent(intentAt("completed", false)));
    expect(stored()?.legsWithheld).toBe(false);
  });

  it("leaves the feed's own verdict alone before the flow poll has read one", async () => {
    await renderTrade(<FlowProbe initial={intentAt("settling", true)} />, { connected: true });
    act(() => setIntent(intentAt("bridging", null)));
    expect(stored()?.legsWithheld).toBe(true);
  });
});

/** A `failed` intent as `useIntent` reports it, ending on `phase`. */
const failedAt = (phase: "failed" | "may-have-moved"): UseIntentReturn => {
  const intent = intentAt("failed", null);
  return {
    ...intent,
    notExecuted: phase === "failed",
    receipt: { ...intent.receipt, phase },
  };
};

// The machine keeps no failure substatus, only its verdict, and the feed never
// polls a terminal record, so the capture write is where a failed row's retry
// is decided.
describe("the flow capture carries the machine's failure verdict", () => {
  it("records a nothing-moved failure as not_executed", async () => {
    await renderTrade(<FlowProbe initial={intentAt("settling", null)} />, { connected: true });
    act(() => setIntent(failedAt("failed")));
    expect(stored()?.intentStatus).toBe("failed");
    expect(stored()?.data.substatus).toBe("not_executed");
  });

  it("does not turn a quote refusal into a retryable execution marker", async () => {
    await renderTrade(<FlowProbe initial={intentAt("settling", null)} />, { connected: true });
    act(() => setIntent({ ...failedAt("failed"), notExecuted: false }));
    expect(stored()?.intentStatus).toBe("failed");
    expect(stored()?.data.substatus).toBeNull();
  });

  it("records no marker on a failure that may have moved funds", async () => {
    await renderTrade(<FlowProbe initial={intentAt("settling", null)} />, { connected: true });
    act(() => setIntent(failedAt("may-have-moved")));
    expect(stored()?.intentStatus).toBe("failed");
    expect(stored()?.data.substatus ?? null).toBeNull();
  });
});

// A Stealth order to someone else's meta-address (Send > Stealth): the row
// keeps only the fact, never their keys, and offers this wallet no claim.
describe("the flow capture of a Stealth send to someone else", () => {
  const feed = (record: NonNullable<ReturnType<typeof stored>>, onClaimNudge = noop) =>
    renderTrade(
      <ActivityFeed
        activities={[record]}
        isLoading={false}
        error={null}
        hasMore={false}
        isConnected
        connectedWallet={TEST_ACCOUNT}
        needsSignIn={false}
        isSigningIn={false}
        onSignIn={noop}
        onRefresh={noop}
        onLoadMore={noop}
        onClaimNudge={onClaimNudge}
      />,
      { connected: true },
    );

  it("stores the marker and no key material, and offers no claim", async () => {
    await renderTrade(<FlowProbe initial={intentAt("settling", null)} payee="other" />, {
      connected: true,
    });
    act(() => setIntent(intentAt("completed", false)));
    const record = stored();
    if (!record) throw new Error("expected the captured record");
    expect(record.data.settlementType).toBe("stealth");
    expect(record.data.stealthPayee).toBe("other");
    const raw = Array.from({ length: window.localStorage.length }, (_, i) => {
      const key = window.localStorage.key(i) ?? "";
      return `${key}=${window.localStorage.getItem(key) ?? ""}`;
    }).join("\n");
    expect(raw).toContain(INTENT_ID);
    expect(raw).not.toMatch(/st:eth|spending|viewing|pub_?key/i);
    cleanup();

    await feed(record);
    fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
    fireEvent.click(document.querySelector("button.activity-line") as HTMLElement);
    expect(screen.queryByRole("button", { name: "View Stealth funds" })).toBeNull();
  });

  it("keeps the claim on the wallet's own Stealth order", async () => {
    await renderTrade(<FlowProbe initial={intentAt("settling", null)} />, { connected: true });
    act(() => setIntent(intentAt("completed", false)));
    const record = stored();
    if (!record) throw new Error("expected the captured record");
    expect(record.data.stealthPayee).toBeUndefined();
    cleanup();

    await feed(record);
    fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
    fireEvent.click(document.querySelector("button.activity-line") as HTMLElement);
    expect(screen.getByRole("button", { name: "View Stealth funds" })).not.toBeNull();
  });
});
