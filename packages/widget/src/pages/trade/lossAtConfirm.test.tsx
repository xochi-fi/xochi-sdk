// @vitest-environment jsdom

/** A quote that turns bad while its review is open is not signed (useSwapFlow's `handleConfirmSwap`). */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { XOCHI_TYPES } from "@xochi/signer";
import { quoteWire } from "../../test/intentHarness.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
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
function venue(now: { payout: string; costBps?: number }) {
  const signed: string[] = [];
  const quotes = { count: 0 };
  const seconds = Math.floor(Date.now() / 1000);
  const api = apiStub({
    "/api/capabilities": L1_STEALTH_CAPABILITIES,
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
      const { message } = JSON.parse(params[1]) as { message: { toAmount: string } };
      signed.push(message.toAmount);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: `0x${"ab".repeat(64)}1b` }));
    }
    return api(input, init);
  });
  return { signed, quotes };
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
/** The check's own words, on the page and not in a dialog. */
const guard = () =>
  Array.from(
    document.querySelector(".error-display--liquidity .error-text")?.children ?? [],
    (el) => el.textContent,
  );
const RATE = ["Rate too low", "Over 50% below market."];
const COSTS = ["Amount too small", "Over 50% would go to costs. Increase the amount."];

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
  expect(guard()).toEqual(words);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(guard()).toEqual(words);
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

it("signs nothing on Transfer's quote page either", async () => {
  const now = { payout: "19900000000000000000" };
  const { signed, quotes } = venue(now);
  await renderTrade(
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
    />,
    connected,
  );
  const review = await openReview();
  now.payout = "2000000000000000000";
  await refresh(quotes);
  fireEvent.click(review.getByRole("button", { name: /^Confirm/ }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
  expect(guard()).toEqual(RATE);
  expect(signed).toEqual([]);
});
