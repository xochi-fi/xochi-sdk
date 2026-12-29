// @vitest-environment jsdom

import { useState } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { UseIntentReturn } from "../../hooks/useIntent.js";
import { DEFAULT_DESTINATION } from "../../types/intent.js";
import { useCapabilities } from "../../hooks/useCapabilities.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { quoteWire } from "../../test/intentHarness.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { TEST_ACCOUNT, L1_STEALTH_CAPABILITIES, apiStub, renderTrade } from "./harness.js";
import { TOKENS } from "./config.js";
import { SwapPanel } from "./SwapPanel.js";
import { useSwapFlow, type UseSwapFlowResult } from "./useSwapFlow.js";
import { mapQuoteResponse, QuoteResponseSchema } from "@xochi/client";
import { listLocalSwaps } from "../../lib/localActivity.js";
import { XOCHI_TYPES } from "@xochi/signer";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 4 }) });

const BASE = 8453;
const ARBITRUM = 42161;
const ETHEREUM = 1;
const noop = (): void => {};

type CapabilityRoute = {
  origin: { chain_id: number; token: string };
  destination: { kind: string; chain_id?: number; token: string };
  privacy_modes: string[];
};

type CapabilityEnvelope = {
  source: "live";
  capabilities: Record<string, unknown> & { routes: CapabilityRoute[] };
};

const liveCapabilities = L1_STEALTH_CAPABILITIES.body as CapabilityEnvelope;
const isSelectedRoute = (route: CapabilityRoute): boolean =>
  route.origin.chain_id === BASE &&
  route.origin.token === "USDC" &&
  route.destination.kind === "chain" &&
  route.destination.chain_id === ARBITRUM &&
  route.destination.token === "USDC";

const revokedCapabilities = (kind: "privacy" | "route"): CapabilityEnvelope => ({
  ...liveCapabilities,
  capabilities: {
    ...liveCapabilities.capabilities,
    routes:
      kind === "route"
        ? liveCapabilities.capabilities.routes.filter((route) => !isSelectedRoute(route))
        : liveCapabilities.capabilities.routes.map((route) =>
            isSelectedRoute(route) ? { ...route, privacy_modes: ["shielded"] } : route,
          ),
  },
});

const stealthOnlyCapabilities: CapabilityEnvelope = {
  ...liveCapabilities,
  capabilities: {
    ...liveCapabilities.capabilities,
    routes: liveCapabilities.capabilities.routes.map((route) =>
      route.origin.chain_id === BASE &&
      route.origin.token === "USDC" &&
      route.destination.kind === "chain" &&
      route.destination.chain_id === ETHEREUM &&
      route.destination.token === "USDC"
        ? { ...route, privacy_modes: ["stealth"] }
        : route,
    ),
  },
};

const signableQuote = (request: Record<string, unknown>) =>
  quoteWire({
    to_amount: "4990000",
    min_to_amount: "4965000",
    eip712: {
      domain: { name: "Xochi", version: "3", chainId: request.from_chain_id },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        wallet: request.wallet,
        fromChainId: request.from_chain_id,
        toChainId: request.to_chain_id,
        fromToken: request.from_token,
        toToken: request.to_token,
        fromAmount: request.from_amount,
        toAmount: "4990000",
        recipient: request.wallet,
        settlementPreference: request.settlement_preference,
        deadline: Math.floor(Date.now() / 1000) + 300,
      },
    },
  });

function RefreshCapabilities() {
  const { retry } = useCapabilities();
  return <button onClick={retry}>Refresh capabilities</button>;
}

const payAmount = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>("#swap-pay-amount");
  if (!input) throw new Error("pay amount field not rendered");
  return input;
};

const submitButton = (): HTMLButtonElement => {
  const button = document.querySelector<HTMLButtonElement>(".submit-btn");
  if (!button) throw new Error("submit button not rendered");
  return button;
};

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
});

describe("exact settlement authority", () => {
  it("does not request Public on a stealth-only exact route", async () => {
    let quoteCalls = 0;
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/capabilities": { body: stealthOnlyCapabilities },
        "/api/intent/quote": {
          answer: (request) => {
            quoteCalls += 1;
            return signableQuote(request as Record<string, unknown>);
          },
        },
      }),
    );

    const baseUsdc = TOKENS[BASE].find((token) => token.symbol === "USDC");
    const ethereumUsdc = TOKENS[ETHEREUM].find((token) => token.symbol === "USDC");
    if (!baseUsdc || !ethereumUsdc) throw new Error("USDC fixture missing");
    await renderTrade(
      <SwapPanel
        prefill={{
          nonce: 1,
          fromChainId: BASE,
          toChainId: ETHEREUM,
          fromToken: baseUsdc.address,
          toToken: ethereumUsdc.address,
          fromAmount: "",
          settlement: "public",
        }}
      />,
      {
        connected: true,
        walletChainId: BASE,
        tokenBalance: 10n ** 12n,
      },
    );
    await waitFor(() => expect(submitButton().textContent).toBe("Try another route"), WAIT);

    vi.useFakeTimers();
    fireEvent.change(payAmount(), { target: { value: "5" } });
    await act(async () => vi.advanceTimersByTimeAsync(1_000));

    expect(quoteCalls).toBe(0);
    expect(submitButton().disabled).toBe(true);
  });

  it.each(["privacy", "route"] as const)(
    "drops an open confirmation when %s authority is revoked",
    async (revocation) => {
      let capabilities = liveCapabilities;
      let executeCalls = 0;
      const walletMethods: string[] = [];
      const rest = apiStub(
        {
          "/api/intent/quote": {
            answer: (request) => signableQuote(request as Record<string, unknown>),
          },
        },
        { onWalletRpc: (method) => walletMethods.push(method) },
      );
      vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/capabilities")) {
          return Promise.resolve(
            new Response(JSON.stringify(capabilities), {
              headers: { "content-type": "application/json" },
            }),
          );
        }
        if (url.includes("/api/intent/execute")) executeCalls += 1;
        return rest(input, init);
      });

      await renderTrade(
        <>
          <SwapPanel />
          <RefreshCapabilities />
        </>,
        { connected: true, walletChainId: BASE, tokenBalance: 10n ** 12n },
      );
      fireEvent.change(payAmount(), { target: { value: "5" } });
      await waitFor(() => expect(submitButton().textContent).toBe("Bridge USDC"), WAIT);
      fireEvent.click(submitButton());
      await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy(), WAIT);

      capabilities = revokedCapabilities(revocation);
      fireEvent.click(screen.getByRole("button", { name: "Refresh capabilities" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
      expect(walletMethods).not.toContain("eth_signTypedData_v4");
      expect(executeCalls).toBe(0);
    },
  );
});

let latestFlow: UseSwapFlowResult | null = null;
let flowOpen = true;
let openAuthorityFlow = noop;
let revokeFlowAuthority = noop;

const flowIntent = (
  status: "quoted" | "signing" | "executing",
  sign: UseIntentReturn["sign"],
  reset: () => void,
): UseIntentReturn => ({
  status,
  quote: null,
  error: null,
  refundReason: null,
  txHash: null,
  receivingTxHash: null,
  settlementTxHash: null,
  settlementChainId: null,
  substatus: null,
  reconciling: false,
  intentId: "xi_authority",
  quoteId: "xq_authority",
  quotedAddress: TEST_ACCOUNT,
  quotedFromAmount: "5000000",
  quotedAmount: "5000000",
  quotedSide: "pay",
  declinedRequest: null,
  attestedDeposit: null,
  pollExhausted: false,
  legsWithheld: null,
  escrow: null,
  longTailTerms: null,
  receipt: {
    phase: status === "quoted" ? "confirm" : "submitting",
    quote: { kind: "ready", executable: true, refreshing: false, expiresInSec: 30 },
    payout: { kind: "none" },
    cost: { kind: "none" },
    settlement: {
      mode: "public",
      label: "Public",
      recipient: "visible",
      amount: "visible",
      recipientAction: "none",
    },
    signing: status === "quoted" ? { kind: "ready", signatures: 1 } : { kind: "submitted" },
  },
  isLoading: status === "executing",
  canSign: status === "quoted",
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
  sign,
  cancelSign: () => false,
  signPull: noop,
  reset,
  resume: noop,
  awaitingPull: false,
  isSigningPull: false,
  quoteExpiresIn: null,
  refreshQuote: noop,
  raceEvents: [],
  fillMs: null,
});

function FlowAuthorityProbe({
  sign,
  reset,
  status = "quoted",
  heldQuote = null,
  recipientTag,
  amountBigInt = 5_000_000n,
  hostRecipientCurrent = true,
  cancelSign = () => false,
}: {
  sign: UseIntentReturn["sign"];
  reset: () => void;
  status?: "quoted" | "signing" | "executing";
  heldQuote?: UseIntentReturn["quote"];
  recipientTag?: string;
  amountBigInt?: bigint;
  hostRecipientCurrent?: boolean;
  cancelSign?: () => boolean;
}) {
  const [authorized, setAuthorized] = useState(true);
  const [open, setOpen] = useState(false);
  openAuthorityFlow = () => setOpen(true);
  revokeFlowAuthority = () => setAuthorized(false);
  flowOpen = open;
  const toToken =
    recipientTag === undefined
      ? TOKENS[ARBITRUM][0]
      : TOKENS[ETHEREUM].find((token) => token.symbol === "DAI");
  if (!toToken) throw new Error("missing destination token for authority probe");
  latestFlow = useSwapFlow({
    prefill: null,
    intent: { ...flowIntent(status, sign, reset), quote: heldQuote, cancelSign },
    isConnected: true,
    address: TEST_ACCOUNT,
    connectedChainId: BASE,
    fromChainId: BASE,
    toChainId: recipientTag === undefined ? ARBITRUM : ETHEREUM,
    fromToken: TOKENS[BASE][0],
    toToken,
    routeCheck: { status: "supported" },
    snapshotRoute: vi.fn(),
    applyRoute: noop,
    amount: "5",
    amountBigInt,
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
    selectedSettlement: "public",
    settlement: "public",
    settlementFix: authorized ? null : "route",
    destination:
      recipientTag === undefined ? DEFAULT_DESTINATION : { ...DEFAULT_DESTINATION, recipientTag },
    hostRecipientCurrent,
    recipientMissing: false,
    recipientInvalid: false,
    restoreSettlement: noop,
    clearRecipient: noop,
    restoreRecipientTag: noop,
    restoreRefundAddress: noop,
    stealthPayee: "self",
    restoreStealthRecipient: noop,
    flowOpen: open,
    setFlowOpen: setOpen,
    resumed: null,
    setResumed: noop,
  });
  return null;
}

describe("confirmation dispatch boundary", () => {
  it.each(["quoted", "signing", "executing"] as const)(
    "revokes host recipient authority when the hold is %s",
    async (status) => {
      const sign = vi.fn();
      const reset = vi.fn();
      const cancelSign = vi.fn(() => true);
      vi.stubGlobal("fetch", apiStub({}));
      const probe = (current: boolean) => (
        <FlowAuthorityProbe
          sign={sign}
          reset={reset}
          cancelSign={cancelSign}
          status={status}
          hostRecipientCurrent={current}
        />
      );
      let revoke = noop;
      function HostRecipientProbe() {
        const [current, setCurrent] = useState(true);
        revoke = () => setCurrent(false);
        return probe(current);
      }
      await renderTrade(<HostRecipientProbe />, { connected: true });
      act(() => openAuthorityFlow());
      act(() => revoke());
      expect(flowOpen).toBe(status === "executing");
      expect(cancelSign).toHaveBeenCalledTimes(status === "signing" ? 1 : 0);
      expect(reset).toHaveBeenCalledTimes(status === "executing" ? 0 : 1);
      if (status === "quoted") act(() => latestFlow?.handleConfirmSwap());
      expect(sign).not.toHaveBeenCalled();
    },
  );

  it("refuses confirmation when the input amount no longer matches the held quote", async () => {
    let signs = 0;
    let resets = 0;
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(
      <FlowAuthorityProbe
        amountBigInt={6_000_000n}
        sign={() => {
          signs += 1;
          return true;
        }}
        reset={() => {
          resets += 1;
        }}
      />,
      { connected: true },
    );
    act(() => openAuthorityFlow());
    act(() => latestFlow?.handleConfirmSwap());
    expect(flowOpen).toBe(false);
    expect(resets).toBeGreaterThan(0);
    expect(signs).toBe(0);
  });

  it("rechecks settlement authority immediately before sign", async () => {
    let signs = 0;
    let resets = 0;
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(
      <FlowAuthorityProbe
        sign={() => {
          signs += 1;
          return true;
        }}
        reset={() => {
          resets += 1;
        }}
      />,
      { connected: true },
    );

    act(() => openAuthorityFlow());
    act(() => revokeFlowAuthority());
    act(() => latestFlow?.handleConfirmSwap());

    expect(flowOpen).toBe(false);
    expect(resets).toBeGreaterThan(0);
    expect(signs).toBe(0);
  });

  const acceptedTagQuote = () =>
    mapQuoteResponse(
      QuoteResponseSchema.parse(
        quoteWire({
          recipient_tag: "alice",
          recipient_address: "0x2222222222222222222222222222222222222222",
        }),
      ),
    );

  it("binds the accepted tag through funding and persistence, not later form edits", async () => {
    const heldQuote = acceptedTagQuote();
    const sign = vi.fn(() => true);
    const reset = vi.fn();
    vi.stubGlobal("fetch", apiStub({}));
    let advance = noop;
    function TagOrderProbe() {
      const [dispatched, setDispatched] = useState(false);
      advance = () => setDispatched(true);
      return (
        <FlowAuthorityProbe
          sign={sign}
          reset={reset}
          status={dispatched ? "executing" : "quoted"}
          heldQuote={dispatched ? null : heldQuote}
          recipientTag={dispatched ? "mallory" : "alice"}
        />
      );
    }
    await renderTrade(<TagOrderProbe />, { connected: true });
    await act(async () => latestFlow?.handleMarketSubmit());
    expect(flowOpen).toBe(true);
    expect(latestFlow?.flowDestination.recipientTag).toBe("alice");
    act(() => latestFlow?.handleConfirmSwap());
    expect(sign).toHaveBeenCalledOnce();
    act(() => advance());
    expect(reset).not.toHaveBeenCalled();
    expect(latestFlow?.flowDestination.recipientTag).toBe("alice");
    expect(
      listLocalSwaps(TEST_ACCOUNT).find((order) => order.id === "xi_authority")?.data.recipientTag,
    ).toBe("alice");
  });

  it("hands over the quote it drew, and keeps no start time or destination unless signing began", async () => {
    const heldQuote = acceptedTagQuote();
    const sign = vi.fn(() => false);
    vi.stubGlobal("fetch", apiStub({}));
    let edit = noop;
    function RefreshedProbe() {
      const [tag, setTag] = useState("alice");
      edit = () => setTag("bob");
      return (
        <FlowAuthorityProbe
          sign={sign}
          reset={noop}
          heldQuote={tag === "alice" ? heldQuote : null}
          recipientTag={tag}
        />
      );
    }
    await renderTrade(<RefreshedProbe />, { connected: true });
    await act(async () => latestFlow?.handleMarketSubmit());
    act(() => latestFlow?.handleConfirmSwap());
    expect(sign.mock.calls).toEqual([[heldQuote]]);
    expect(latestFlow?.executionStartTime).toBeNull();
    sign.mockReturnValue(true);
    act(() => latestFlow?.handleConfirmSwap());
    expect(latestFlow?.executionStartTime).not.toBeNull();
    act(() => edit());
    expect(latestFlow?.flowDestination.recipientTag).toBe("alice");
  });

  it.each([false, true])("refuses a stale tag quote with review open: %s", async (reviewOpen) => {
    const heldQuote = acceptedTagQuote();
    const sign = vi.fn();
    const reset = vi.fn();
    vi.stubGlobal("fetch", apiStub({}));
    let edit = noop;
    function EditedTagProbe() {
      const [tag, setTag] = useState("alice");
      edit = () => setTag("bob");
      return (
        <FlowAuthorityProbe sign={sign} reset={reset} heldQuote={heldQuote} recipientTag={tag} />
      );
    }
    await renderTrade(<EditedTagProbe />, { connected: true });
    if (reviewOpen) {
      await act(async () => latestFlow?.handleMarketSubmit());
      expect(flowOpen).toBe(true);
    }
    act(() => edit());
    if (reviewOpen) act(() => latestFlow?.handleConfirmSwap());
    else await act(async () => latestFlow?.handleMarketSubmit());
    expect(reset).toHaveBeenCalled();
    expect(flowOpen).toBe(false);
    expect(sign).not.toHaveBeenCalled();
  });

  it("does not cancel an order after execution may have dispatched", async () => {
    let resets = 0;
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(
      <FlowAuthorityProbe
        status="executing"
        sign={() => true}
        reset={() => {
          resets += 1;
        }}
      />,
      { connected: true },
    );
    act(() => openAuthorityFlow());

    act(() => revokeFlowAuthority());

    expect(flowOpen).toBe(true);
    expect(resets).toBe(0);
  });
});
