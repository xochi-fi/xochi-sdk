// @vitest-environment jsdom

/**
 * The rate behind an amount the widget fills in, and behind the dollar range a
 * failure report carries. It is the live market price: never the loss check's
 * own rate, which can be hours old and is 1 when both sides are the same token.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QUOTE_LIQUIDITY_HINT_HEADER } from "@xochi/client";
import type { XochiWidgetEvent } from "@xochi/widget-lib";

const sent: XochiWidgetEvent[] = [];
vi.mock("../../lib/hostBridge.js", () => ({
  hostBridge: { emit: (event: XochiWidgetEvent) => void sent.push(event) },
  firstPartyHostOrigin: () => null,
  isFirstPartyHost: () => false,
}));

const { quoteWire } = await import("../../test/intentHarness.js");
const { WAIT, testBudget } = await import("../../test/waitBudget.js");
const { intentAPI } = await import("../../lib/intentAPI.js");
const { findTokenBySymbol } = await import("./config.js");
const { apiStub, renderTrade } = await import("./harness.js");
const { SwapPanel } = await import("./SwapPanel.js");

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

beforeEach(() => {
  sent.length = 0;
  intentAPI.clearQuoteCache();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

const CHAINS = { 1: "Ethereum", 42161: "Arbitrum", 4663: "Robinhood Chain" } as const;
type ChainId = keyof typeof CHAINS;
type Leg = readonly [symbol: string, chainId: ChainId];

/** Live capabilities for one route. */
const capabilities = (from: Leg, to: Leg) => ({
  source: "live",
  capabilities: {
    cross_chain_only: false,
    chains: Object.entries(CHAINS).map(([id, chain_name]) => ({
      chain_id: Number(id),
      chain_name,
      vm_type: "evm",
    })),
    tokens: [...new Set([from[0], to[0]])].map((symbol) => {
      const on = [from, to].filter(([held]) => held === symbol);
      return {
        symbol,
        decimals: findTokenBySymbol(on[0]![1], symbol)?.decimals,
        roles: ["origin", "destination"],
        addresses: Object.fromEntries(
          on.map(([, chainId]) => [chainId, findTokenBySymbol(chainId, symbol)?.address]),
        ),
      };
    }),
    conversion_pairs: [{ from: from[0], to: to[0] }],
    routes: [
      {
        origin: { chain_id: from[1], token: from[0] },
        destination: { kind: "chain", chain_id: to[1], token: to[0] },
        privacy_modes: ["public"],
      },
    ],
  },
});

/** Type `amount` on a route whose every quote is `answer`. */
async function quoteWith(
  { from, to, amount }: { from: Leg; to: Leg; amount: string },
  { price, ageSeconds }: { price: number; ageSeconds: number },
  answer: Record<string, unknown>,
): Promise<HTMLInputElement> {
  const printed = Math.floor(Date.now() / 1000) - ageSeconds;
  const stub = apiStub({
    "/api/capabilities": { body: capabilities(from, to) },
    "/api/prices": {
      body: {
        prices: { [from[0]]: price },
        live: true,
        sources: { [from[0]]: "defillama" },
        updated_at: { [from[0]]: printed },
      },
    },
    "/api/intent/quote": { body: quoteWire(answer) },
  });
  // The route's ceiling is a response header.
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await stub(input, init);
    if (String(input).includes("/api/intent/quote"))
      response.headers.set(QUOTE_LIQUIDITY_HINT_HEADER, "500");
    return response;
  });
  window.history.replaceState(
    {},
    "",
    `/?fromChain=${from[1]}&toChain=${to[1]}&sell=${from[0]}&buy=${to[0]}`,
  );
  await renderTrade(<SwapPanel />, { connected: true, tokenBalance: 10n ** 24n });
  const pay = document.querySelector<HTMLInputElement>("#swap-pay-amount");
  if (!pay) throw new Error("pay amount field not rendered");
  fireEvent.change(pay, { target: { value: amount } });
  return pay;
}

const EURE = { from: ["EURe", 1], to: ["EURe", 42161] } as const;
const LIVE = { price: 1.07, ageSeconds: 30 };
const REFUSED = { can_solve: false, to_amount: undefined };
const NO_LIQUIDITY = {
  ...REFUSED,
  error: "Not enough liquidity.",
  error_category: "no_liquidity",
};

it("fills `Use $500` at the token's price, for the same token on both sides", async () => {
  const pay = await quoteWith({ ...EURE, amount: "2000" }, LIVE, NO_LIQUIDITY);
  fireEvent.click(await screen.findByRole("button", { name: "Use $500" }, WAIT));
  await waitFor(() => expect(pay.value).toBe("467.289719"), WAIT);
});

it("offers no `Use $500` on a rate too old to show", async () => {
  await quoteWith(
    { from: ["RAXOL", 4663], to: ["USDC", 42161], amount: "2000000" },
    { price: 0.0009, ageSeconds: 7200 },
    NO_LIQUIDITY,
  );
  await screen.findByText("Up to ~$500 on this route.", undefined, WAIT);
  expect(screen.queryByRole("button", { name: "Use $500" })).toBeNull();
});

it("fills a route's dollar maximum at the token's price", async () => {
  const pay = await quoteWith({ ...EURE, amount: "2000" }, LIVE, {
    ...REFUSED,
    error: "This route takes at most $1,000.",
    error_category: "amount_too_large",
    max_order_usd: 1000,
  });
  // Candidate D's `Max`, or classic's retry.
  const name = /^(Set to the most this route fills|Try a smaller amount): /;
  fireEvent.click(await screen.findByRole("button", { name }, WAIT));
  await waitFor(() => expect(Number(pay.value)).toBeCloseTo(925.23, 1), WAIT);
});

it("reports the dollar range at the token's price", async () => {
  // A fair quote that carries nothing to sign: Confirm fails, and that is reported.
  const payout = "94800000000000000000";
  await quoteWith({ ...EURE, amount: "95" }, LIVE, { to_amount: payout, min_to_amount: payout });
  const submit = () => document.querySelector<HTMLButtonElement>(".submit-btn");
  await waitFor(() => expect(submit()?.textContent).toMatch(/^(Swap|Bridge) /), WAIT);
  fireEvent.click(submit()!);
  fireEvent.click(await screen.findByRole("button", { name: /^Confirm/ }, WAIT));
  // 95 EURe is $101.65: the $100 to $1,000 range (2), not $10 to $100 (1).
  await waitFor(
    () =>
      expect(sent).toContainEqual(
        expect.objectContaining({ name: "diag:failure", stage: "sign", amountBucket: 2 }),
      ),
    WAIT,
  );
});
