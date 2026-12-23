// @vitest-environment jsdom

/**
 * The other tabs in the Candidate D look (D9, tokens only), as the real
 * widget renders them, kept in `test/fixtures/candidate-d-other-dom.json` for
 * the Chromium layout suite (candidateDOther.browser.test.tsx): the shown
 * tab panel with its hidden parts dropped, and the receipt and toasts.
 * Fails when the fixture is stale (React ids canonicalised);
 * `UPDATE_FIXTURES=1 npx vitest run src/pages/trade/candidateDOtherDom.test.tsx`
 * rewrites the states that ran and keeps the others.
 *
 * States: Ramp's Buy and Cash out, Transfer, Claim, Activity (connected), a
 * swap receipt (SwapResult in the flow modal's frame) and four toasts (one of
 * each tone and a long error); dense ones: twelve Activity rows across the
 * statuses and one of them expanded, a claims list of six over three tokens
 * and networks with its errors and the first details open, the Wrap modal
 * (Activity's assets strip opens it), and Transfer's send quote, where the
 * swap card moves into the send panel (Trade's `send-swap-mount`). Times
 * are pinned (a fixed clock, UTC) so the rows' dates hold.
 */

// The expanded row prints a local date: one zone wherever this runs.
process.env.TZ = "UTC";

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { useEffect } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub, TEST_ACCOUNT } from "./harness.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { configureWidget } from "../../config.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { SwapResult } from "../../components/swap-flow/SwapResult.js";
import { ToastProvider, useToast } from "../../components/Toast.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { StealthClaims } from "../../components/StealthClaims.js";
import { WrapModal } from "../../components/WrapModal.js";
import { STORAGE_KEYS } from "../../constants.js";
import type { SwapActivityItem } from "../../types/activity.js";
import type { IntentStatus } from "../../types/intent.js";
import type { ChainStealthPayment } from "../../hooks/useStealthScanner.js";
import { quoteWire } from "../../test/intentHarness.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { XOCHI_TYPES } from "@xochi/signer";
import { showHistory } from "../../test/history.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 2 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/candidate-d-other-dom.json");
type State =
  | "buy"
  | "cashout"
  | "transfer"
  | "claim"
  | "activity"
  | "receipt"
  | "toast"
  | "activityRows"
  | "activityExpanded"
  | "claimsList"
  | "wrap"
  | "sendQuote";
const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as Partial<Record<State, string>>;
const captured: Partial<Record<State, string>> = {};
const update = process.env.UPDATE_FIXTURES === "1";

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    look: "candidate-d",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});
beforeEach(() => {
  clearWalletSession();
  window.localStorage.clear();
  intentAPI.clearQuoteCache();
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  clearWalletSession();
});
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ ...stored, ...captured }, null, 2)}\n`);
});

/** React's ids renumbered by first appearance (they count every useId). */
const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

const check = (state: State, element: Element | null): void => {
  if (!element) throw new Error(`nothing to capture for ${state}`);
  const copy = element.cloneNode(true) as Element;
  for (const hidden of Array.from(copy.querySelectorAll("[hidden]"))) hidden.remove();
  for (const image of Array.from(copy.querySelectorAll("img"))) image.removeAttribute("src");
  for (const styled of Array.from(copy.querySelectorAll<HTMLElement>("[style]")))
    if (styled.getAttribute("style")?.includes("url(")) styled.removeAttribute("style");
  captured[state] = copy.outerHTML;
  if (!update) expect(withIds(captured[state])).toBe(withIds(stored[state] ?? ""));
};

const bar = (): HTMLElement => screen.getByRole("tablist", { name: "Widget sections" });
const shownPanel = (): Element | null =>
  document.querySelector('.launch-screen > [role="tabpanel"]:not([hidden])');

const open = async (entry: string, connected = false): Promise<void> => {
  await renderTrade(<Trade look={FULL_LOOK} />, { connected });
  await act(async () => {
    fireEvent.click(within(bar()).getByRole("tab", { name: entry }));
  });
};

function Toasts() {
  const { showToast } = useToast();
  useEffect(() => {
    showToast("Address copied", "success");
    showToast("Couldn't reach the network. Try again.", "error");
    showToast("Quote refreshed", "info");
    showToast(
      "Your wallet rejected the signature request; nothing was sent and no funds moved.",
      "error",
    );
  }, [showToast]);
  return null;
}

const NOW = Date.parse("2026-06-01T12:00:00Z");
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC_ARB = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const USDC_L1 = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI_BASE = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";

/** An Activity row, Base to Arbitrum, `hours` old. */
const row = (
  i: number,
  status: SwapActivityItem["status"],
  intentStatus: IntentStatus,
): SwapActivityItem => ({
  id: `xi_fixture_${i}`,
  type: "swap",
  timestamp: NOW - (i + 1) * 3_600_000,
  status,
  intentStatus,
  data: {
    fromChainId: 8453,
    toChainId: 42161,
    fromToken: USDC_BASE,
    toToken: USDC_ARB,
    fromAmount: `${(i + 1) * 12_345_678}`,
    toAmount: `${(i + 1) * 12_300_000}`,
    tier: "Standard",
    feeRate: 0.22,
    txHash: `0x${String(i).padStart(2, "0").repeat(32)}`,
    isCrossChain: true,
  },
});

const payment = (
  chainId: number,
  tokenAddress: string,
  amount: string,
  logIndex: number,
): ChainStealthPayment =>
  ({
    chainId,
    tokenAddress,
    amount,
    stealthPrivKey: new Uint8Array(32),
    announcement: {
      stealthAddress: "0x1234567890123456789012345678901234567890",
      blockNumber: 10,
      txHash: "0x10",
      logIndex,
      schemeId: 1,
      caller: TEST_ACCOUNT,
      ephemeralPubKey: "0x",
      metadata: "0x",
    },
  }) as ChainStealthPayment;

const META = `st:eth:0x${vectors[0].spending_pub.slice(2)}${vectors[0].viewing_pub.slice(2)}`;

describe("Candidate D other tabs fixture", () => {
  it("matches Ramp's Buy", async () => {
    await open("Ramp");
    check("buy", shownPanel());
  });

  it("matches Ramp's Cash out", async () => {
    await open("Ramp");
    const ramp = screen.getByRole("tablist", { name: "Ramp" });
    await act(async () => {
      fireEvent.click(within(ramp).getByRole("tab", { name: "Cash out" }));
    });
    check("cashout", shownPanel());
  });

  it("matches Transfer", async () => {
    await open("Transfer");
    check("transfer", shownPanel());
  });

  it("matches Claim", async () => {
    await open("Claim", true);
    check("claim", shownPanel());
  });

  it("matches Activity", async () => {
    await open("Activity", true);
    await screen.findByRole("tab", { name: "Activity", selected: true }, WAIT);
    // The account's jazzicon, not the comp's crossed-box placeholder.
    const mark = document.querySelector<HTMLElement>(".wallet-overview__account-mark");
    expect(mark?.querySelectorAll("svg.address-mark__jazzicon rect")).toHaveLength(4);
    check("activity", shownPanel());
  });

  it("matches a swap receipt", () => {
    render(
      <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Swap">
        <div className="modal-content swap-flow-modal swap-flow-modal--done">
          <SwapResult
            variant="success"
            fromChainId={8453}
            toChainId={42161}
            isCrossChain
            txHash={`0x${"ab".repeat(32)}`}
            receivedAmount="19.9"
            toSymbol="USDC"
            fillMs={12_000}
            onRetry={() => undefined}
            onClose={() => undefined}
          />
        </div>
      </div>,
    );
    check("receipt", document.querySelector(".modal-overlay"));
  });

  it("matches toasts", async () => {
    render(
      <ToastProvider>
        <Toasts />
      </ToastProvider>,
    );
    await screen.findAllByRole("alert");
    check("toast", document.querySelector(".toast-container"));
  });
  it("matches twelve Activity rows across the statuses, and one expanded", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const statuses: [SwapActivityItem["status"], IntentStatus][] = [
      ["pending", "settling"],
      ["completed", "completed"],
      ["failed", "failed"],
      ["expired", "expired"],
      ["completed", "refunded"],
      ["pending", "pending"],
      ["pending", "awaiting_deposit"],
      ["pending", "executing"],
      ["pending", "bridging"],
      ["failed", "failed"],
      ["completed", "completed"],
      ["pending", "settling"],
    ];
    window.localStorage.setItem(
      `${STORAGE_KEYS.localActivityPrefix}${TEST_ACCOUNT.toLowerCase()}`,
      JSON.stringify(statuses.map(([status, intent], i) => row(i, status, intent))),
    );
    await open("Activity", true);
    showHistory();
    const rows = await screen.findAllByRole("button", { name: /USDC/ }, WAIT);
    await waitFor(
      () =>
        expect(document.querySelectorAll(".activity-feed button.activity-line")).toHaveLength(12),
      WAIT,
    );
    check("activityRows", shownPanel());
    const first = document.querySelector<HTMLElement>(".activity-feed button.activity-line");
    expect(rows.length).toBeGreaterThan(0);
    await act(async () => {
      first?.click();
    });
    await waitFor(() => expect(document.querySelector(".activity-open")).not.toBeNull(), WAIT);
    check("activityExpanded", shownPanel());
  });

  it("matches a claims list of six over three tokens and networks", () => {
    render(
      <div role="tabpanel" id="r-panel-claims" className="widget-panel">
        <section className="launch-stealth" aria-label="Stealth receiving">
          <StealthClaims
            payments={[
              payment(1, USDC_L1, "1250000", 0),
              payment(1, USDC_L1, "2000000", 1),
              payment(8453, USDC_BASE, "3000000", 0),
              payment(8453, USDC_BASE, "123456789", 2),
              payment(8453, DAI_BASE, "4000000000000000000", 1),
              payment(42161, USDC_ARB, "999999999999", 3),
            ]}
            isClaiming={false}
            action="scan"
            busy={null}
            onAction={() => undefined}
            walletAddress={TEST_ACCOUNT}
            authority={{}}
            waiting={[]}
            error="Claim failed: the relayer is busy. Try again in a minute."
            scanError="Some balances are unavailable"
            hasScanned={false}
            onClaim={async () => ({ success: true })}
            onClaimAll={async () => ({ claimed: 0, failed: 0, pending: 0 })}
          />
        </section>
      </div>,
    );
    const details = document.querySelector("#r-panel-claims details");
    expect(details).not.toBeNull();
    details?.setAttribute("open", "");
    check("claimsList", document.querySelector("#r-panel-claims"));
  });

  it("matches the Wrap modal", async () => {
    await renderTrade(<WrapModal open onClose={() => undefined} />, { connected: true });
    await screen.findByRole("dialog", { name: /wrap/i }, WAIT);
    check("wrap", document.querySelector('.modal-overlay[aria-labelledby="wrap-modal-title"]'));
  });

  it("matches Transfer's send quote, the swap card in the send panel", async () => {
    // A still clock: the quote's countdown reads the same every run.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/intent/quote": {
          answer: (request) => {
            const r = request as Record<string, unknown>;
            return quoteWire({
              to_amount: "4990000",
              min_to_amount: "4990000",
              claim_info: { factory_address: SIMPLE_ACCOUNT_FACTORY, salt: 0 },
              settlement_options: [{ type: "stealth", available: true }],
              eip712: {
                domain: { name: "Xochi", version: "3", chainId: r.from_chain_id },
                types: XOCHI_TYPES,
                primaryType: "XochiIntent",
                message: {
                  wallet: r.wallet,
                  fromChainId: r.from_chain_id,
                  toChainId: r.to_chain_id,
                  fromToken: r.from_token,
                  toToken: r.to_token,
                  fromAmount: r.from_amount,
                  toAmount: "4990000",
                  recipient: r.wallet,
                  settlementPreference: r.settlement_preference,
                  deadline: Math.floor(NOW / 1000) + 300,
                },
              },
            });
          },
        },
      }),
    );
    await renderTrade(<Trade look={FULL_LOOK} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 10_000_000n,
    });
    await act(async () => {
      fireEvent.click(within(bar()).getByRole("tab", { name: "Transfer" }));
    });
    const form = within(screen.getByRole("form", { name: "Send" }));
    fireEvent.change(form.getByLabelText("Amount"), { target: { value: "5" } });
    fireEvent.change(form.getByLabelText("To"), { target: { value: META } });
    await waitFor(() => expect(form.queryByText("Looking up…")).toBeNull(), WAIT);
    fireEvent.click(form.getByRole("button", { name: "Send" }));
    const card = await screen.findByRole("region", { name: "Send quote" }, WAIT);
    await waitFor(() => expect(card.querySelector(".cd-quote")).not.toBeNull(), WAIT);
    check("sendQuote", shownPanel());
  });

  it("opens Candidate D's picker from Transfer's Network and Asset", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true, walletChainId: 8453 });
    await act(async () => {
      fireEvent.click(within(bar()).getByRole("tab", { name: "Transfer" }));
    });
    const form = within(screen.getByRole("form", { name: "Send" }));
    fireEvent.click(await form.findByRole("button", { name: /^Network / }, WAIT));
    const networks = await screen.findByRole("dialog", { name: "Select Network, From" }, WAIT);
    expect(networks.classList.contains("cd-picker")).toBe(true);
    fireEvent.keyDown(networks, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".cd-picker")).toBeNull(), WAIT);
    fireEvent.click(form.getByRole("button", { name: / - Change token$/ }));
    const tokens = await screen.findByRole("dialog", { name: "Select Token, From" }, WAIT);
    expect(tokens.classList.contains("cd-picker")).toBe(true);
    expect(document.querySelector(".token-search-modal")).toBeNull();
  });
});
