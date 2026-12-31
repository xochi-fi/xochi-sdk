// @vitest-environment jsdom

/**
 * Market-rate figures need a live market rate (xochi#568).
 *
 * `/api/prices` serves static FALLBACK_PRICES when DeFi Llama fails (and for any
 * coin Llama omits), and those can be months stale (ETH 3200 against a sampled
 * ~2248). Graded against them, the receipt printed a fake gap to market and the
 * excessiveSlippage guard could refuse a fill on it. Both now read only a DeFi
 * Llama print, up to 45 minutes old on screen and 5 hours old for the guard; a
 * fallback, peg or older print is unpriced. The market row names the age of its
 * reference.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { QuoteResponseSchema, mapQuoteResponse } from "@xochi/client";
import { QuoteDetails } from "../../components/QuoteDetails.js";
import { quoteWire } from "../../test/intentHarness.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { candidateD, lossWords } from "../../test/look.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";

// Longest test: one renderTrade and two waits (two quotes landing).
vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 2 }) });

beforeEach(() => {
  intentAPI.clearQuoteCache();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

const aged = (seconds: number) => ({
  prices: { USDC: 1, USDT: 1 },
  live: true,
  sources: { USDC: "defillama", USDT: "defillama" },
  updated_at: { USDC: nowSeconds() - seconds, USDT: nowSeconds() - seconds },
});

/** The ways `/api/prices` can answer for the USD stablecoins below. */
const PRICE_FEEDS = {
  live: () => ({
    prices: { USDC: 1, USDT: 1 },
    live: true,
    sources: { USDC: "defillama", USDT: "defillama" },
    updated_at: { USDC: nowSeconds() - 30, USDT: nowSeconds() - 90 },
  }),
  fallback: () => ({
    prices: { USDC: 1, USDT: 1 },
    live: false,
    sources: { USDC: "fallback", USDT: "fallback" },
    updated_at: {},
  }),
  /** Too old for the screen (46 minutes). */
  stale: () => aged(46 * 60),
  /** 4 h 59 min and 5 h 01 min: either side of the loss check's own limit. */
  oldForCheck: () => aged(299 * 60),
  tooOldForCheck: () => aged(301 * 60),
  /** An outage: the worker's last good prints, kept with their own source and time. */
  kept: () => ({ ...aged(120 * 60), live: false }),
  /** 30 seconds old, read on a device whose clock is 6 minutes slow. */
  slowClock: () => aged(30 - 6 * 60),
};

// ============================================================
// QuoteDetails: the gap line and the market row
// ============================================================

type ReceiptProps = ComponentProps<typeof QuoteDetails>;

/**
 * 1000 USDC in, 998 USDT out: a 2 USDT gap against $1 prints. Cross-asset,
 * since a same-asset route makes no market comparison at all.
 */
const receiptProps: ReceiptProps = {
  quote: mapQuoteResponse(QuoteResponseSchema.parse(quoteWire({ to_amount: "998000000" }))),
  fromAmount: "1000000000",
  fromSymbol: "USDC",
  fromDecimals: 6,
  toSymbol: "USDT",
  toDecimals: 6,
  fromChainId: 8453,
  toChainId: 42161,
  settlement: "public",
  approval: "none",
  trustScore: 0,
  look: "classic",
};

/** Render the receipt and resolve once the price feed has landed in the cache. */
async function receiptWithFeed(feed: unknown): Promise<HTMLElement> {
  vi.stubGlobal("fetch", apiStub({ "/api/prices": { body: feed } }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={client}>
      <QuoteDetails {...receiptProps} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(client.getQueryData(["prices"])).toBeDefined(), WAIT);
  return container;
}

const marketRow = (container: HTMLElement): Element | undefined =>
  [...container.querySelectorAll(".quote-row-label")].find((el) => el.textContent === "Market")
    ?.parentElement ?? undefined;
const gapLine = (container: HTMLElement): string | null =>
  container.querySelector(".quote-gap")?.textContent ?? null;

describe("the market comparison needs a live price (xochi#568)", () => {
  it("shows the gap and the age of the older print", async () => {
    const container = await receiptWithFeed(PRICE_FEEDS.live());
    await waitFor(() => expect(marketRow(container)).toBeDefined(), WAIT);
    expect(gapLine(container)).toBe("0.2% below market (~$2.00)");
    // USDT's print is the older one (90s), so the row is as fresh as it.
    expect(marketRow(container)?.textContent).toContain("1m ago");
    expect(container.querySelector(".quote-source")?.getAttribute("aria-label")).toMatch(
      /DeFi Llama/,
    );
  });

  it("compares nothing against a fallback price", async () => {
    const container = await receiptWithFeed(PRICE_FEEDS.fallback());
    expect(marketRow(container)).toBeUndefined();
    expect(gapLine(container)).toBeNull();
  });

  it("compares nothing against a stale print, 46 minutes old", async () => {
    const container = await receiptWithFeed(PRICE_FEEDS.stale());
    expect(marketRow(container)).toBeUndefined();
    expect(gapLine(container)).toBeNull();
  });
});

// ============================================================
// SwapPanel: the excessiveSlippage signing guard
// ============================================================

/** The pay-amount field. Queried by id: its placeholder is a bare "0". */
const payAmount = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>("#swap-pay-amount");
  if (!input) throw new Error("pay amount field not rendered");
  return input;
};

/**
 * Quote 1000 USDC for 100 USDT (or USDC): a 90% loss against $1 prints, past
 * any protection ceiling.
 */
async function quoteLosingTrade(
  feed: unknown,
  {
    buy = "USDT",
    costBps,
    toAmount = "100000000",
    canSolve = true,
    connected = true,
  }: {
    buy?: string;
    costBps?: number;
    toAmount?: string;
    canSolve?: boolean;
    connected?: boolean;
  } = {},
): Promise<void> {
  window.history.replaceState({}, "", `/?fromChain=8453&toChain=42161&sell=USDC&buy=${buy}`);
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/prices": { body: feed },
      "/api/intent/quote": {
        body: QuoteResponseSchema.parse(
          quoteWire({
            to_amount: toAmount,
            min_to_amount: toAmount,
            cost_bps: costBps,
            ...(!connected && { preview: true }),
            ...(!canSolve && { can_solve: false, error: "No liquidity." }),
          }),
        ),
      },
    }),
  );
  await renderTrade(<SwapPanel />, { connected, tokenBalance: 5_000_000_000n });
  fireEvent.change(payAmount(), { target: { value: "1000" } });
}

const BAD_RATE = ["Rate too low", "Over 50% below market."];
/** With a wallet connected Candidate D gives no step: `Max` may stand under it. */
const costs = (connected = true) => [
  "Amount too small",
  candidateD() && connected
    ? "Over 50% would go to costs."
    : "Over 50% would go to costs. Increase the amount.",
];

describe("the excessiveSlippage guard needs a live price (xochi#568)", () => {
  it.each([
    ["recent", "live"],
    ["4 h 59 min old", "oldForCheck"],
    ["2 h old, kept through an outage,", "kept"],
    ["fresh, dated ahead of a slow device clock,", "slowClock"],
  ] as const)("arms against a %s DeFi Llama print", async (_label, feed) => {
    await quoteLosingTrade(PRICE_FEEDS[feed]());
    await waitFor(() => expect(lossWords()).toEqual(BAD_RATE), WAIT);
  });

  it.each([
    ["a fallback price", "fallback"],
    ["a print 5 h 01 min old", "tooOldForCheck"],
  ] as const)("does not arm against %s", async (_label, feed) => {
    await quoteLosingTrade(PRICE_FEEDS[feed]());
    // The quote headline renders only under a fillable quote (canSolve), so
    // once it exists the quote has landed and the guard has had its say on it.
    await waitFor(() => {
      // Classic's headline, or Candidate D's quote rows.
      if (!document.querySelector(".quote-headline, .cd-quote"))
        throw new Error("quote not landed");
    }, WAIT);
    expect(lossWords()).toBeNull();
  });

  it("needs no price for the same token on both sides", async () => {
    await quoteLosingTrade({ prices: {}, live: false }, { buy: "USDC" });
    await waitFor(() => expect(lossWords()).toEqual(BAD_RATE), WAIT);
  });
});

describe("a payout of nothing", () => {
  it("is a total loss, with no rate needed", async () => {
    await quoteLosingTrade(PRICE_FEEDS.fallback(), { toAmount: "0" });
    await waitFor(() => expect(lossWords()).toEqual(BAD_RATE), WAIT);
    expect(document.querySelector<HTMLButtonElement>(".submit-btn")?.disabled).toBe(true);
  });

  it("on a refused quote leaves the refusal's own reason", async () => {
    await quoteLosingTrade(PRICE_FEEDS.live(), { toAmount: "0", canSolve: false });
    await waitFor(() => expect(document.querySelector(".error-title")).not.toBeNull(), WAIT);
    expect(lossWords()).toBeNull();
  });
});

describe("what the guard says", () => {
  // A 90% loss: fees must exceed 45% of input to account for most of it.
  it.each([
    ["rate", 4500, BAD_RATE],
    ["costs", 4500.01, costs()],
  ] as const)("names the %s", async (_cause, costBps, says) => {
    await quoteLosingTrade(PRICE_FEEDS.live(), { costBps });
    await waitFor(() => expect(lossWords()).toEqual(says), WAIT);
    // Candidate D says it in the quote's card.
    expect(document.querySelector(".cd-quote .cd-quote__loss") !== null).toBe(candidateD());
    const submit = document.querySelector<HTMLButtonElement>(".submit-btn");
    expect(submit?.textContent).toBe(says[0]);
    expect(submit?.disabled).toBe(true);
    // Classic's card says the loss too: costs are named only where they are the cause.
    if (candidateD()) return;
    expect(document.querySelector(".quote-rate-flag")?.textContent).toMatch(
      says === BAD_RATE
        ? /% less than you send\.$/
        : /% less than you send, mostly network cost\. Increase the amount\.$/,
    );
  });

  it("says to increase the amount while no wallet is connected", async () => {
    await quoteLosingTrade(PRICE_FEEDS.live(), { costBps: 8000, connected: false });
    await waitFor(() => expect(lossWords()).toEqual(costs(false)), WAIT);
  });

  it("goes with the quote it is about, and is said again with the next", async () => {
    await quoteLosingTrade(PRICE_FEEDS.live());
    await waitFor(() => expect(lossWords()).toEqual(BAD_RATE), WAIT);
    fireEvent.change(payAmount(), { target: { value: "" } });
    await waitFor(() => expect(lossWords()).toBeNull(), WAIT);
    fireEvent.change(payAmount(), { target: { value: "1000" } });
    await waitFor(() => expect(lossWords()).toEqual(BAD_RATE), WAIT);
  });
});

describe("a quote refused for its costs", () => {
  /** What the worker answers over its cost limit: the terms, not solvable. */
  const refusal = (from: string, to: string, costBps: number) => ({
    ...quoteWire({ from_amount: from, to_amount: to, min_to_amount: to, cost_bps: costBps }),
    can_solve: false,
    estimated_gas_cost: "0.22",
    error: "Amount too small for this route.",
    error_category: "amount_too_small",
    high_fee_acknowledgement_required: true,
  });

  it("is graded on its own pay amount, not the quote before it", async () => {
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/prices": { body: PRICE_FEEDS.live() },
        "/api/intent/quote": {
          answer: (request) => {
            const from = (request as { from_amount: string }).from_amount;
            return from === "2000000"
              ? refusal(from, "1780000", 1100)
              : quoteWire({ from_amount: from, to_amount: "99780000" });
          },
        },
      }),
    );
    await renderTrade(<SwapPanel enableHighFeeAcknowledgement />, { connected: true });
    fireEvent.change(payAmount(), { target: { value: "100" } });
    await waitFor(() => {
      if (!document.querySelector(".quote-headline, .cd-quote"))
        throw new Error("quote not landed");
    }, WAIT);
    fireEvent.change(payAmount(), { target: { value: "2" } });
    expect(
      await screen.findByText("High fee for this small transfer", undefined, WAIT),
    ).toBeTruthy();
    expect(lossWords()).toBeNull();
  });
});
