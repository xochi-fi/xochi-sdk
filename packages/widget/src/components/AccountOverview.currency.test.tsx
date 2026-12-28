// @vitest-environment jsdom

/** The account overview's values in the display currency: the total, the public part and each row. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import type { PreferenceCurrency } from "@xochi/widget-lib";
import { PreferencesContext } from "../hooks/usePreferences.js";
import type { PriceResponse } from "../hooks/usePrices.js";
import { apiStub, renderTrade } from "../pages/trade/harness.js";
import { WAIT, testBudget } from "../test/waitBudget.js";
import { AccountOverview } from "./AccountOverview.js";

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

it.each<[PreferenceCurrency, string]>([
  ["GBP", "£1,000.00"],
  ["EUR", "€1,024.00"],
  ["USD", "$1,280.00"],
])("shows 1,280 USDC in %s as %s", async (currency, value) => {
  await renderTrade(
    <PreferencesContext
      value={{ preferences: { country: "US", locale: "en-US", currency }, lang: "en-US" }}
    >
      <AccountOverview
        history={null}
        historyCount={0}
        historyLoading={false}
        onRefreshHistory={() => {}}
        onSelectToken={() => {}}
        onShowStealth={() => {}}
        stealthScanned={false}
      />
    </PreferencesContext>,
    { connected: true, tokenBalance: { 8453: 1_280_000_000n } },
  );
  const text = (selector: string) => document.querySelector(selector)?.textContent;
  await waitFor(() => expect(text(".wallet-overview__value")).toBe(value), WAIT);
  expect(text(".wallet-overview__privacy-cell strong")).toBe(value);
  const row = screen.getByRole("button", { name: /^Trade .* USDC on Base$/ });
  expect(row.querySelector(".wallet-overview__token-amount span")?.textContent).toBe(value);
});
