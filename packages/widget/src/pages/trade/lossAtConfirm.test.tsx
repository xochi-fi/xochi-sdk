// @vitest-environment jsdom

/**
 * `Confirm` signs the quote its review shows (useSwapFlow's `handleConfirmSwap`): not one
 * that turned bad while the review was open, nor one that landed and is not drawn yet.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { parseUnits } from "viem";
import { XOCHI_TYPES } from "@xochi/signer";
import { quoteWire } from "../../test/intentHarness.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { candidateD, lossWords } from "../../test/look.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { findTokenBySymbol } from "./config.js";
import { apiStub, harnessTokenBalance, L1_STEALTH_CAPABILITIES, renderTrade } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 4 }) });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  intentAPI.clearQuoteCache();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  harnessTokenBalance.override = undefined;
  window.history.replaceState({}, "", "/");
});

const RECIPIENT = `0x${"5".repeat(40)}`;

/** Quotes 20 USDC at `now.payout`, and every signature the wallet is asked for. */
function venue(now: { payout: string; costBps?: number }, capabilities = L1_STEALTH_CAPABILITIES) {
  const signed: string[] = [];
  const debits: string[] = [];
  const quotes = { count: 0 };
  const seconds = Math.floor(Date.now() / 1000);
  const api = apiStub({
    "/api/capabilities": capabilities,
    "/api/prices": {
      body: {
        prices: { USDC: 1, DAI: 1 },
        live: true,
        sources: { USDC: "defillama", DAI: "defillama" },
        updated_at: { USDC: seconds, DAI: seconds },
      },
    },
    "/api/intent/quote": {
      answer: (body) => {
        quotes.count += 1;
        const r = body as Record<string, string>;
        return quoteWire({
          from_amount: r.from_amount,
          to_amount: now.payout,
          min_to_amount: now.payout,
          cost_bps: now.costBps,
          recipient_tag: r.recipient_tag,
          recipient_address: r.recipient_tag ? RECIPIENT : undefined,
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
              toAmount: now.payout,
              recipient: r.recipient_tag ? RECIPIENT : r.wallet,
              settlementPreference: r.settlement_preference,
              deadline: Math.floor(Date.now() / 1000) + 300,
            },
          },
        });
      },
    },
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body === "string" && init.body.includes("eth_signTypedData_v4")) {
      const { id, params } = JSON.parse(init.body) as { id: number; params: [string, string] };
      const { message } = JSON.parse(params[1]) as {
        message: { fromAmount: string; toAmount: string };
      };
      debits.push(message.fromAmount);
      signed.push(message.toAmount);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: `0x${"ab".repeat(64)}1b` }));
    }
    return api(input, init);
  });
  return { signed, quotes, debits };
}

const connected = { connected: true, walletChainId: 8453, tokenBalance: 100_000_000n };
const mainButton = () => document.querySelector<HTMLButtonElement>(".submit-btn")!;
const openReview = async () => {
  await waitFor(() => expect(mainButton().disabled).toBe(false), WAIT);
  fireEvent.click(mainButton());
  return within(await screen.findByRole("dialog", {}, WAIT));
};
/** To just past the refresh, ten seconds before the quote's 60 are up. */
const refresh = async (quotes: { count: number }) => {
  const before = quotes.count;
  await act(() => vi.advanceTimersByTimeAsync(55_000));
  await waitFor(() => expect(quotes.count).toBeGreaterThan(before), WAIT);
  await act(() => vi.advanceTimersByTimeAsync(500));
};
const RATE = ["Rate too low", "Over 50% below market."];
const COSTS = [
  "Amount too small",
  candidateD() ? "Over 50% would go to costs." : "Over 50% would go to costs. Increase the amount.",
];

it.each([
  ["a bad rate", { payout: "2000000" }, RATE],
  ["a payout of 0", { payout: "0" }, RATE],
  ["costs that take most of it", { payout: "2000000", costBps: 9000 }, COSTS],
])("signs nothing when the review's quote refreshes to %s", async (_, bad, words) => {
  const now = { payout: "19900000" };
  const { signed, quotes } = venue(now);
  window.history.replaceState({}, "", "/?fromChain=8453&toChain=42161&sell=USDC&buy=USDC");
  await renderTrade(<SwapPanel />, connected);
  fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "20" } });
  const review = await openReview();
  Object.assign(now, bad);
  await refresh(quotes);
  fireEvent.click(review.getByRole("button", { name: "Confirm swap" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
  expect(lossWords()).toEqual(words);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(lossWords()).toEqual(words);
  expect(signed).toEqual([]);
});

it("still signs a refreshed quote that is good", async () => {
  const now = { payout: "19900000" };
  const { signed, quotes } = venue(now);
  window.history.replaceState({}, "", "/?fromChain=8453&toChain=42161&sell=USDC&buy=USDC");
  await renderTrade(<SwapPanel />, connected);
  fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "20" } });
  const review = await openReview();
  now.payout = "19800000";
  await refresh(quotes);
  fireEvent.click(review.getByRole("button", { name: "Confirm swap" }));
  await waitFor(() => expect(signed).toEqual(["19800000"]), WAIT);
});

const TRANSFER = (
  <SwapPanel
    sendRecipient={{ kind: "zkmoney", input: "mira.zk.money", shieldedAlias: "mira" }}
    prefill={{
      nonce: 1,
      fromChainId: 8453,
      toChainId: 1,
      fromToken: findTokenBySymbol(8453, "USDC")!.address,
      toToken: findTokenBySymbol(1, "DAI")!.address,
      fromAmount: "20000000",
      settlement: "public",
      recipientTag: "mira",
    }}
  />
);

it("signs nothing on Transfer's quote page either", async () => {
  const now = { payout: "19900000000000000000" };
  const { signed, quotes } = venue(now);
  await renderTrade(TRANSFER, connected);
  const review = await openReview();
  now.payout = "2000000000000000000";
  await refresh(quotes);
  fireEvent.click(review.getByRole("button", { name: /^Confirm/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
  expect(lossWords()).toEqual(RATE);
  expect(signed).toEqual([]);
});

it.each([
  ["Swap", <SwapPanel />, "19900000", "19800000"],
  ["Transfer", TRANSFER, "19900000000000000000", "19800000000000000000"],
])(
  "%s: signs nothing while a new quote is not drawn, then the one shown",
  async (tab, panel, first, next) => {
    const now = { payout: first };
    const { signed, quotes } = venue(now);
    window.history.replaceState({}, "", "/?fromChain=8453&toChain=42161&sell=USDC&buy=USDC");
    await renderTrade(panel, connected);
    if (tab === "Swap")
      fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "20" } });
    const review = await openReview();
    const confirm = review.getByRole<HTMLButtonElement>("button", { name: /^Confirm/ });
    const shown = () => screen.getByRole("dialog").textContent;
    expect(shown()).toContain("19.9");
    now.payout = next;
    const before = quotes.count;
    // React draws when the outer `act` ends: the press comes after the quote, before the draw.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(55_000);
      expect(quotes.count).toBeGreaterThan(before);
      await vi.advanceTimersByTimeAsync(500);
      expect(shown()).toContain("19.9");
      confirm.click();
    });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(signed).toEqual([]);
    expect(shown()).toContain("19.8");
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(signed).toEqual([next]), WAIT);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(signed).toEqual([next]);
  },
);

function route(sell: string, buy: string) {
  const body = L1_STEALTH_CAPABILITIES.body as { capabilities: { tokens: unknown[] } };
  return {
    body: {
      ...body,
      capabilities: {
        ...body.capabilities,
        tokens: [
          ...body.capabilities.tokens,
          {
            symbol: "WETH",
            roles: ["origin", "destination"],
            decimals: 18,
            addresses: {
              8453: findTokenBySymbol(8453, "WETH")!.address,
              42161: findTokenBySymbol(42161, "WETH")!.address,
            },
          },
        ],
        routes: [
          {
            origin: { chain_id: 8453, token: sell },
            destination: { kind: "chain", chain_id: 42161, token: buy },
            privacy_modes: ["public"],
          },
        ],
      },
    },
  };
}

it.each([
  ["WETH", "1987654321000987654", "1.987654321000987654", "1967777777790977778", "1.9677"],
  ["WETH", "823456789123", "0.000000823456789123", "815222221232", "<0.000001"],
  ["WETH", "1234500000000000000000", "1,234.5", "1200000000000000000000", "1,200"],
  ["USDC", "1230000", "1.23", "1220000", "1.22"],
])(
  "reviews the exact %s debit sent to the wallet for %s units",
  async (symbol, raw, pay, payout, get) => {
    const { decimals } = findTokenBySymbol(8453, symbol)!;
    const { signed, debits } = venue({ payout }, route(symbol, symbol));
    window.history.replaceState(
      {},
      "",
      `/?fromChain=8453&toChain=42161&sell=${symbol}&buy=${symbol}`,
    );
    await renderTrade(<SwapPanel />, { ...connected, tokenBalance: BigInt(raw) });
    fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "2000" } });
    await waitFor(() => expect(mainButton().textContent).toBe("Max"), WAIT);
    fireEvent.click(mainButton());
    const review = await openReview();
    const amounts = Array.from(
      document.querySelectorAll(".tx-preview-amount-value"),
      (el) => el.textContent,
    );
    expect(amounts).toEqual([pay, get]);
    fireEvent.click(review.getByRole("button", { name: /^Confirm/ }));
    await waitFor(() => expect(signed).toEqual([payout]), WAIT);
    expect(debits).toEqual([parseUnits(amounts[0]!.replaceAll(",", ""), decimals).toString()]);
  },
);

for (const [sell, buy, whole] of [
  ["USDC", "DAI", 20n],
  ["DAI", "USDC", 20n],
  ["USDC", "USDC", 20n],
  ["WETH", "WETH", 1n],
] as const) {
  const from = findTokenBySymbol(8453, sell)!;
  const to = findTokenBySymbol(42161, buy)!;
  const half = (whole * 10n ** BigInt(to.decimals)) / 2n;
  it.each([-1n, 0n, 1n])(`${sell} to ${buy}: half plus %s at entry and Confirm`, async (delta) => {
    const target = String(half + delta);
    const now = { payout: target };
    const { signed, quotes } = venue(now, route(sell, buy));
    const prefill = {
      nonce: 1,
      fromChainId: 8453,
      toChainId: 42161,
      fromToken: from.address,
      toToken: to.address,
      fromAmount: String(whole * 10n ** BigInt(from.decimals)),
      settlement: "public",
    } as const;
    await renderTrade(<SwapPanel prefill={prefill} />, {
      ...connected,
      tokenBalance: 100n * 10n ** BigInt(from.decimals),
    });
    if (delta < 0n) {
      await waitFor(() => expect(lossWords()).toEqual(RATE), WAIT);
      expect(mainButton().disabled).toBe(true);
    } else {
      await waitFor(() => expect(mainButton().disabled).toBe(false), WAIT);
      expect(lossWords()).toBeNull();
    }
    now.payout = String(half * 2n);
    await refresh(quotes);
    const review = await openReview();
    now.payout = target;
    await refresh(quotes);
    fireEvent.click(review.getByRole("button", { name: /^Confirm/ }));
    if (delta < 0n) {
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
      expect(lossWords()).toEqual(RATE);
      expect(signed).toEqual([]);
    } else {
      await waitFor(() => expect(signed).toEqual([target]), WAIT);
    }
  });
}
