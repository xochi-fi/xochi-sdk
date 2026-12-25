/**
 * The order screens in each state a user can meet: Buy, the move after it,
 * Cash out, Activity, the report popover, Confirm, Deposit, Transfer and
 * Receive. Real components over in-memory providers; no network, no wallet.
 *
 * `flowStatesDom.test.tsx` records each one for the Chromium audit, and a
 * browser page can call the same functions to look at them.
 */

import { useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  createMemoryRampOperationStore,
  mapQuoteResponse,
  TRON_CHAIN_ID,
  type QuoteResponseWire,
  type RampLegSnapshot,
} from "@xochi/client";
import {
  computeMetaAddressFromKeys,
  deriveStealthKeys,
  STEALTH_DERIVE_MESSAGE,
} from "@xochi/signer";
import { BugReport } from "../components/BugReport.js";
import { ResumeOnramp } from "../ramp/recovery/ResumeOnramp.js";
import { listRampSummaries } from "../ramp/recovery/summaries.js";
import { SwapFlowModal, type IntentView } from "../components/SwapFlowModal.js";
import { DepositInstructions } from "../components/swap-flow/DepositInstructions.js";
import { STORAGE_KEYS } from "../constants.js";
import type { SwapActivityItem } from "../types/activity.js";
import { DEFAULT_DESTINATION } from "../types/intent.js";
import { Trade } from "../pages/Trade.js";
import { FULL_LOOK } from "../pages/trade/embedParams.js";
import {
  apiStub,
  harnessReceipts,
  renderTrade,
  signAsTestAccount,
  TEST_ACCOUNT,
} from "../pages/trade/harness.js";
import { OfframpPortContext } from "../ramp/offramp/port.js";
import { BuyOnramp } from "../ramp/peer/BuyOnramp.js";
import { OnrampRoute } from "../ramp/route/OnrampRoute.js";
import { RampRouteSteps, type RampRouteStepsProps } from "../ramp/route/RampRouteSteps.js";
import vectors from "../lib/reverse-stealth-vectors.json";
import { buyerHarness } from "./buyerPort.js";
import { showHistory } from "./history.js";
import { quoteWire } from "./intentHarness.js";
import { memoryOfframpPort } from "./offrampPort.js";
import { openRampPicker } from "./openRampPicker.js";
import { routeHarness, ROUTE_RECEIVED, ROUTE_WALLET } from "./routePort.js";
import { WAIT } from "./waitBudget.js";

const OTHER = `st:eth:0x${vectors[0].spending_pub.slice(2)}${vectors[0].viewing_pub.slice(2)}`;
const RECIPIENT = "0x2222222222222222222222222222222222222222";
const TX = `0x${"5a".repeat(32)}`;
const REVOLUT = { id: "revolut", label: "Revolut" };
const noop = () => {};

const serve = (...args: Parameters<typeof apiStub>) => {
  globalThis.fetch = apiStub(...args) as typeof fetch;
};
const click = async (name: string | RegExp, at: { getByRole: typeof screen.getByRole } = screen) =>
  act(async () => {
    fireEvent.click(at.getByRole("button", { name }));
  });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const tab = async (name: string) => {
  const bar = within(screen.getByRole("tablist", { name: "Widget sections" }));
  await act(async () => {
    fireEvent.click(bar.getByRole("tab", { name: new RegExp(`^${name}`) }));
  });
};

/** A panel's card inside the widget frame. */
const framed = (children: ReactNode) => (
  <main className="launch-screen launch-screen--full">
    <div className="widget-panel" role="tabpanel" id="flow-panel-onramp">
      <div className="send-card">{children}</div>
    </div>
  </main>
);

// --- Buy ---

async function buying(rail?: string) {
  const h = await buyerHarness(Date.now(), undefined, undefined, rail);
  render(
    framed(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} onReset={noop} />),
  );
  await click("Hold to buy", {
    getByRole: (await screen.findByText("You pay"), screen.getByRole),
  });
  return h;
}
const paying = async (rail?: string) => {
  const h = await buying(rail);
  await screen.findByRole("button", { name: "Capture payment in Peer" }, WAIT);
  return h;
};
const captured = async (h: Awaited<ReturnType<typeof buying>>) => {
  await click("Capture payment in Peer");
  await act(async () => h.extension.deliver(h.goodCapture()));
};

/** The page reloaded while Peer's answer was missing: resume, still unknown. */
async function resumed() {
  const h = await buyerHarness(Date.now());
  const store = createMemoryRampOperationStore();
  h.setSignalError(new Error("receipt_unknown"));
  h.chain.findable = false;
  const buy = render(
    framed(
      <BuyOnramp
        intent={h.intent}
        offer={h.offer}
        runtime={h.runtime}
        store={store}
        onReset={noop}
      />,
    ),
  );
  await screen.findByText("You pay");
  await click("Hold to buy");
  await screen.findByText("Payment unconfirmed", {}, WAIT);
  buy.unmount();
  const summary = listRampSummaries()[0];
  render(
    framed(
      <ResumeOnramp
        summary={summary}
        connected={summary.wallet}
        runtime={h.createRuntime(summary.wallet)}
        store={store}
      />,
    ),
  );
  await screen.findByText("Payment unconfirmed", {}, WAIT);
  await screen.findByRole("button", { name: "Dismiss" }, WAIT);
  return h;
}

// --- The move after a Buy ---

const FORM = (
  <div className="move-form">
    <label className="flow-line move-form__to">
      <span>Move to</span>
      <select aria-label="Move to">
        <option>USDT on Ethereum</option>
      </select>
    </label>
  </div>
);
async function move(
  leg: Partial<Omit<RampLegSnapshot, "name">> | undefined,
  props: Partial<RampRouteStepsProps> = {},
) {
  const h = await routeHarness();
  const state = leg?.state ?? "not_started";
  h.driver.now = Date.now();
  render(
    framed(
      <RampRouteSteps
        snapshot={{
          ...h.snapshot,
          ...(leg ? { xochi: { state, recoverable: true, ...leg, name: "xochi" as const } } : {}),
          allowed_actions: ["execute_route", "recover_route", "check_status", "skip_route"],
        }}
        rail={REVOLUT}
        received={ROUTE_RECEIVED}
        target={{ symbol: "USDT", chainId: 1, amount: "24.5" }}
        mode="Public"
        form={FORM}
        formReady
        preview={state === "action_required" ? await h.driver.quote() : undefined}
        onAction={noop}
        onDone={noop}
        {...props}
      />,
    ),
  );
}
const stealthOther = { mode: "Stealth", recipientValue: OTHER } as const;

async function moveForm(fail: boolean) {
  serve({
    "/api/intent/quote": {
      answer: () => {
        throw new Error("no quote");
      },
    },
  });
  const h = await routeHarness();
  function Move() {
    const [snapshot, setSnapshot] = useState(h.snapshot);
    return (
      <OnrampRoute
        snapshot={snapshot}
        onSnapshot={setSnapshot}
        store={h.store}
        peer={h.peer}
        received={ROUTE_RECEIVED}
        wallet={ROUTE_WALLET}
        rail={REVOLUT}
      />
    );
  }
  await renderTrade(framed(<Move />), { connected: true, walletChainId: 8453 });
  await waitFor(() => {
    if (screen.getByRole<HTMLButtonElement>("button", { name: "Get quote" }).disabled)
      throw new Error("routes loading");
  }, WAIT);
  fireEvent.click(screen.getByRole("radio", { name: "Stealth" }));
  fireEvent.click(screen.getByRole("radio", { name: "Someone else" }));
  type("Recipient’s Stealth address", OTHER);
  if (!fail) return;
  await click("Get quote");
  await screen.findByText("Move failed", {}, WAIT);
}

// --- Cash out ---

async function cashOut(options: { short?: boolean } = {}) {
  serve({});
  const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise", "revolut"] });
  if (options.short) port.spendable = async () => 1_250_000n;
  await renderTrade(
    <OfframpPortContext value={port}>
      <Trade look={FULL_LOOK} embed={{ initialTab: "trade", initialMode: "offramp" }} />
    </OfframpPortContext>,
    { connected: true, tokenBalance: 100_000_000n },
  );
  type("USDC to cash out", options.short ? "5.5" : "25");
  if (options.short) {
    await screen.findByText(/^Need /, {}, WAIT);
    await screen.findAllByRole("button", { name: /^Use .* on Arbitrum/ }, WAIT);
    return port;
  }
  const apps = await openRampPicker("Payout app");
  fireEvent.click(await within(apps).findByRole("button", { name: /Wise/ }, WAIT));
  await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
  type(/Your own .* account/, "my-own-handle");
  await click("Hold to cash out");
  await screen.findByText("Finding a buyer", {}, WAIT);
  return port;
}
async function cashOutAt(facts: Record<string, unknown>, headline: string) {
  const port = await cashOut();
  Object.assign(port.maker.facts, facts);
  await click("Check status");
  await screen.findByText(headline, {}, WAIT);
}
async function cashOutSlow() {
  await cashOut();
  const real = Date.now;
  Date.now = () => real() + 31 * 60_000;
  try {
    await click("Check status");
    await screen.findByText("Still finding a buyer", {}, WAIT);
  } finally {
    Date.now = real;
  }
}

// --- Activity and reports ---

const TOKENS = {
  base: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  arbitrum: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
} as const;
const swap = (
  i: number,
  intentStatus: SwapActivityItem["intentStatus"],
  data: Partial<SwapActivityItem["data"]> = {},
): SwapActivityItem => ({
  id: `xi_flow_${i}`,
  type: "swap",
  timestamp: Date.now() - (i + 1) * 3_600_000,
  status: ["failed", "expired", "refunded"].includes(intentStatus) ? "failed" : "completed",
  intentStatus,
  data: {
    fromChainId: 8453,
    toChainId: 42161,
    fromToken: TOKENS.base,
    toToken: TOKENS.arbitrum,
    fromAmount: "1234567891",
    toAmount: "1230000000",
    tier: "Standard",
    feeRate: 0.22,
    txHash: TX,
    isCrossChain: true,
    ...data,
  },
});
async function activity(open?: number) {
  serve({});
  window.localStorage.setItem(
    `${STORAGE_KEYS.localActivityPrefix}${TEST_ACCOUNT.toLowerCase()}`,
    JSON.stringify([
      swap(0, "completed"),
      swap(1, "failed", { substatus: "not_executed", fromAmount: "5000000" }),
      swap(2, "failed", { fromAmount: "25000000" }),
      swap(3, "refunded", { fromAmount: "40000000" }),
      swap(4, "expired", { fromAmount: "7500000" }),
      swap(5, "completed", {
        fromAmount: "3000000",
        settlementType: "stealth",
        sendRecipientDisplay: { mode: "Stealth", label: "alice.eth" },
      }),
    ]),
  );
  await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
  await tab("Activity");
  showHistory();
  const lines = () => document.querySelectorAll<HTMLElement>("button.activity-line");
  await waitFor(() => {
    if (lines().length !== 6) throw new Error("rows loading");
  }, WAIT);
  if (open !== undefined)
    await act(async () => {
      lines()[open]!.click();
    });
}

const flow = (over: Partial<IntentView>, props: Record<string, unknown> = {}) => {
  serve({});
  const quote = mapQuoteResponse(quoteWire({ cost_bps: 22 }) as unknown as QuoteResponseWire);
  const intent: IntentView = {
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
    unlimitedApproval: false,
    setUnlimitedApproval: noop,
    notExecuted: false,
    awaitingPull: false,
    isSigningPull: false,
    quoteExpiresIn: 40,
    raceEvents: [],
    fillMs: null,
    attestedDeposit: null,
    pollExhausted: false,
    receipt: { phase: "confirm", signing: { kind: "ready", signatures: 1 } },
    ...over,
  };
  return renderTrade(
    <SwapFlowModal
      open
      intent={intent}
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
      onConfirm={noop}
      onCancelSign={noop}
      onRetry={noop}
      onClose={noop}
      {...props}
    />,
  );
};
const failedSwap = () =>
  flow({
    status: "failed",
    error: "Fill failed",
    notExecuted: true,
    receipt: { phase: "failed", signing: { kind: "unavailable" } } as IntentView["receipt"],
  });

const deposit = (props: Partial<Parameters<typeof DepositInstructions>[0]> = {}) =>
  render(
    <>
      {framed(null)}
      <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Deposit">
        <div className="modal-content swap-flow-modal">
          <div className="modal-header">
            <h3 className="modal-title">Deposit</h3>
          </div>
          <div className="swap-flow-body">
            <DepositInstructions
              depositAddress="TByzQxR5N4jJ9wD8m6Yb3s2Kf1H7cV0aQ1"
              fromAmount="1000000000"
              fromSymbol="USDT"
              fromDecimals={6}
              fromChainId={TRON_CHAIN_ID}
              toSymbol="USDC"
              toChainId={8453}
              receivedAmount="998"
              payoutAddress={RECIPIENT}
              depositDeadline={Math.floor(Date.now() / 1000) + 1500}
              {...props}
            />
          </div>
        </div>
      </div>
    </>,
  );

async function transfer(sent: boolean) {
  serve({}, { walletResults: { eth_sendTransaction: TX } });
  harnessReceipts.set(TX as `0x${string}`, "success");
  await renderTrade(<Trade look={FULL_LOOK} />, { connected: true, tokenBalance: 100_000_000n });
  await tab("(Send|Transfer)");
  await screen.findByRole("form", { name: "Send" }, WAIT);
  const form = within(screen.getByRole("form", { name: "Send" }));
  fireEvent.change(form.getByLabelText("Amount"), { target: { value: "12.5" } });
  fireEvent.change(form.getByLabelText("To"), { target: { value: RECIPIENT } });
  await waitFor(() => {
    if (!document.querySelector(".send-mode"))
      throw new Error(`recipient loading ${document.querySelector("form")?.textContent}`);
  }, WAIT);
  await click("Send", within(screen.getByRole("form", { name: "Send" })));
  await screen.findByRole("region", { name: "Review send" }, WAIT);
  if (!sent) return;
  await click(/^(Confirm in wallet|Switch to)/);
  await screen.findByRole("region", { name: "Send submitted" }, WAIT);
  await screen.findByRole("button", { name: "New send" }, WAIT);
}

async function receive() {
  serve({});
  window.localStorage.setItem(
    `${STORAGE_KEYS.stealthPrefix}${TEST_ACCOUNT.toLowerCase()}:1`,
    JSON.stringify(
      computeMetaAddressFromKeys(deriveStealthKeys(signAsTestAccount(STEALTH_DERIVE_MESSAGE)), 1),
    ),
  );
  await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
  await tab("(Send|Transfer)");
  await click("Receive");
  await screen.findByRole("img", { name: "Stealth address QR code" }, WAIT);
}

const running = (over: object) => ({
  progress: { steps: 3, step: 1, state: "running" as const, label: "Moving", ...over },
});

export const FLOW_STATES: Record<string, () => Promise<unknown>> = {
  buyPay: () => paying(),
  // Revolut: the payment link, its QR button and the rules, each panel open.
  buyPayRevolut: () => paying("revolut"),
  buyPayRevolutRules: async () => {
    await paying("revolut");
    await click("Payment rules");
  },
  buyPayRevolutQr: async () => {
    await paying("revolut");
    await click("Payment QR code");
  },
  buyChecking: async () => {
    const h = await paying();
    h.holdFulfill();
    await captured(h);
    await screen.findByText(/^(Confirm in wallet|Checking payment)$/, {}, WAIT);
  },
  buyHeld: async () => {
    const h = await paying();
    h.setPayout("held");
    await captured(h);
    await screen.findByText("Held by Peer", {}, WAIT);
  },
  buyChoose: async () => {
    const h = await paying();
    await click("Capture payment in Peer");
    // Paid in SGD (the live 0.19.18 purchase), plus an older USD payment.
    const message = h.goodCapture();
    const row = message.metadata[0];
    message.metadata = [
      { ...row, currency: "SGD", amount: "25.99" },
      { ...row, amount: "12.5", recipient: "someone-else" },
    ];
    await act(async () => h.extension.deliver(message));
    await screen.findByText("Pick your payment", {}, WAIT);
  },
  buyCancelled: async () => {
    await paying();
    await click("Cancel order");
    await click("Yes, cancel");
    await screen.findByText("Order cancelled", {}, WAIT);
  },
  buyResumeUnknown: resumed,
  buyResumeClosed: async () => {
    const h = await resumed();
    h.chain.findable = true;
    h.chain.cancelled = true;
    await click("Check status");
    await screen.findByText("Cancelled or expired", {}, WAIT);
  },
  moveForm: () => moveForm(false),
  moveFailedStealth: () => moveForm(true),
  moveQuoted: () => move({ state: "action_required" }),
  moveRunning: () => move({ state: "processing" }, running({})),
  moveSlow: () =>
    move({ state: "processing" }, running({ state: "slow", label: "Slower than usual" })),
  moveDoubt: () => move({ state: "in_doubt" }),
  moveFailed: () => move({ state: "failed" }),
  moveDone: () => move({ state: "completed" }, { transaction: { chainId: 1, hash: TX } }),
  moveClaim: () => move({ state: "completed" }, { mode: "Stealth", claim: { onOpen: noop } }),
  moveSent: () => move({ state: "completed" }, { ...stealthOther, payeeOther: true }),
  moveKept: () => move({ state: "skipped" }),
  cashFund: () => cashOut({ short: true }),
  cashFinding: () => cashOut(),
  cashSlow: cashOutSlow,
  cashPartial: () =>
    cashOutAt(
      { remaining: "15000000", unmatched: "10000000", filled: "10000000", activeIntents: 1 },
      "10 of 25 paid · 10 to withdraw",
    ),
  cashPaid: () =>
    cashOutAt(
      { remaining: "0", unmatched: "0", filled: "25000000", activeIntents: 0, closed: true },
      "Paid",
    ),
  activity: () => activity(),
  activityFailed: () => activity(1),
  activityUnconfirmed: () => activity(2),
  activityReport: async () => {
    await activity(1);
    await click("Report a bug", within(document.querySelector<HTMLElement>(".activity-open")!));
  },
  report: async () => {
    render(framed(<BugReport screen="quote_failed" code="af0c360e" />));
    await click("Report a bug");
  },
  swapFailed: failedSwap,
  swapFailedReport: async () => {
    await failedSwap();
    await click("Report a bug");
  },
  confirm: () => flow({}),
  confirmStealthSend: () =>
    flow(
      {},
      {
        destination: {
          ...DEFAULT_DESTINATION,
          type: "stealth",
          sendRecipientDisplay: { mode: "Stealth", label: "alice.eth" },
        },
        recipientLabel: "alice.eth",
        recipientValue: OTHER,
      },
    ),
  deposit: async () => deposit({ refundAddress: "TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC" }),
  depositNoRefund: async () => deposit(),
  depositClosed: async () => deposit({ depositDeadline: 1 }),
  transferReview: () => transfer(false),
  transferSent: () => transfer(true),
  receiveStealth: receive,
};
