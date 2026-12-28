// @vitest-environment jsdom

/**
 * The account overview's values: in the display currency (the total, the public
 * part and each row), and "--" for a token without a price.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { WETH_ADDRESSES } from "@xochi/client";
import type { PreferenceCurrency } from "@xochi/widget-lib";
import { PreferencesContext } from "../hooks/usePreferences.js";
import type { PriceResponse } from "../hooks/usePrices.js";
import { apiStub, renderTrade } from "../pages/trade/harness.js";
import { WAIT, testBudget } from "../test/waitBudget.js";
import { AccountOverview } from "./AccountOverview.js";
import { ActivityFeed } from "./ActivityFeed.js";
import { AssetsStrip } from "./AssetsStrip.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 1 }) });

/** A feed that prices USDC and each currency's token now, and no other token. */
function priceFeed(): PriceResponse {
  const prices = { USDC: 1, EURe: 1.25, tGBP: 1.28 };
  const now = Math.floor(Date.now() / 1000);
  return {
    prices,
    live: true,
    sources: { USDC: "defillama", EURe: "defillama", tGBP: "defillama" },
    updated_at: { USDC: now, EURe: now, tGBP: now },
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", apiStub({ "/api/prices": { body: priceFeed() } }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const overview = (
  <AccountOverview
    history={null}
    historyCount={0}
    historyLoading={false}
    onRefreshHistory={() => {}}
    onSelectToken={() => {}}
    onShowStealth={() => {}}
    stealthScanned={false}
  />
);

it.each<[PreferenceCurrency, string]>([
  ["GBP", "£1,000.00"],
  ["EUR", "€1,024.00"],
  ["USD", "$1,280.00"],
])("shows 1,280 USDC in %s as %s", async (currency, value) => {
  await renderTrade(
    <PreferencesContext
      value={{ preferences: { country: "US", locale: "en-US", currency }, lang: "en-US" }}
    >
      {overview}
    </PreferencesContext>,
    { connected: true, tokenBalance: { 8453: 1_280_000_000n } },
  );
  const text = (selector: string) => document.querySelector(selector)?.textContent;
  await waitFor(() => expect(text(".wallet-overview__value")).toBe(value), WAIT);
  expect(text(".wallet-overview__privacy-cell strong")).toBe(value);
  const row = screen.getByRole("button", { name: /^Trade .* USDC on Base$/ });
  expect(row.querySelector(".wallet-overview__token-amount span")?.textContent).toBe(value);
});

/** The feed down, as the worker answers with DeFi Llama out; and not in yet. */
const NO_FEED = {
  down: () => ({
    prices: { ETH: 3200, USDC: 1 },
    live: false,
    sources: { ETH: "fallback", USDC: "fallback" },
    updated_at: {},
  }),
  loading: () => new Promise<Response>(() => {}),
};
const noFeed = (state: keyof typeof NO_FEED): void => {
  if (state === "down")
    return void vi.stubGlobal("fetch", apiStub({ "/api/prices": { body: NO_FEED.down() } }));
  const stub = apiStub({});
  vi.stubGlobal("fetch", ((input, init) =>
    String(input).includes("/api/prices")
      ? NO_FEED.loading()
      : stub(input, init)) satisfies typeof fetch);
};
/** 5 USDC on Base, and as many base units of its other tokens, WETH included. */
const HELD = { connected: true, tokenBalance: { 8453: 5_000_000n } };

it.each(["down", "loading"] as const)("reads -- for WETH with the feed %s", async (state) => {
  noFeed(state);
  await renderTrade(overview, HELD);
  const usd = (name: RegExp) =>
    screen.getByRole("button", { name }).querySelector(".wallet-overview__token-amount span")
      ?.textContent;
  await waitFor(() => expect(usd(/^Trade .* USDC on Base$/)).toBe("$5.00"), WAIT);
  expect(usd(/^Trade .* WETH on Base$/)).toBe("--");
  expect(document.querySelector(".wallet-overview__value")?.textContent).toBe("--");
  expect(document.querySelector(".wallet-overview__privacy-cell strong")?.textContent).toBe("--");
});

it("reads -- in the holdings strip with the feed down", async () => {
  noFeed("down");
  await renderTrade(<AssetsStrip />, HELD);
  const toggle = screen.getByRole("button", { name: "Toggle holdings detail" });
  await waitFor(() => expect(toggle.textContent).toContain("USDC"), WAIT);
  expect(toggle.querySelector(".value-amount")?.textContent).toBe("--");
  fireEvent.click(toggle);
  const row = [...document.querySelectorAll(".assets-strip__row")].find((el) =>
    el.textContent?.startsWith("WETH"),
  );
  expect(row?.querySelector(".assets-strip__usd")?.textContent).toBe("--");
});

it("reads -- for the volume of a past WETH swap with the feed down, and hides its fee", async () => {
  noFeed("down");
  const none = () => {};
  await renderTrade(
    <ActivityFeed
      activities={[
        {
          id: "xi_past",
          type: "swap",
          timestamp: Date.now() - 60_000,
          status: "completed",
          intentStatus: "completed",
          data: {
            fromChainId: 8453,
            toChainId: 42161,
            fromToken: WETH_ADDRESSES[8453]!,
            toToken: WETH_ADDRESSES[42161]!,
            fromAmount: "1000000000000000000",
            toAmount: "990000000000000000",
            tier: "Standard",
            feeRate: 0.22,
            txHash: null,
            isCrossChain: true,
          },
        },
      ]}
      isLoading={false}
      error={null}
      hasMore={false}
      isConnected
      needsSignIn={false}
      isSigningIn={false}
      onSignIn={none}
      onRefresh={none}
      onLoadMore={none}
      onRetrySwap={none}
      onClaimNudge={none}
    />,
    { connected: true },
  );
  fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
  expect(document.querySelector(".activity-strip__stat")?.textContent).toContain("-- traded");
  fireEvent.click(document.querySelector("button.activity-line")!);
  expect(document.querySelector("button.activity-line")?.getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(document.body.textContent).not.toContain("Fee ≈");
});
