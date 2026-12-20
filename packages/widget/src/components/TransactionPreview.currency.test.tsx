// @vitest-environment jsdom

/**
 * The confirm sheet's values in the display currency (review item 7): with
 * EUR chosen and a live EURe print, the transfer rows and the fee row read in
 * euros; in USD they keep their USD wording.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mapQuoteResponse, QuoteResponseSchema } from "@xochi/client";
import type { PreferenceCurrency } from "@xochi/widget-lib";
import { PreferencesContext } from "../hooks/usePreferences.js";
import { quoteWire } from "../test/intentHarness.js";
import { TransactionPreview } from "./TransactionPreview.js";

vi.mock("../hooks/usePrices.js", () => ({
  usePrices: () => ({
    prices: { DAI: 1 },
    isLive: true,
    isLoading: false,
    livePrices: { DAI: { price: 1, updatedAt: 1 }, EURe: { price: 1.25, updatedAt: 1 } },
    estimateUsd: (amount: number | string, symbol: string) =>
      symbol === "DAI" ? Number(amount) : null,
  }),
}));

// A served cost of 10%: $0.10 on 1 DAI, €0.08 at 1.25 USD per EUR.
const quote = {
  ...mapQuoteResponse(
    QuoteResponseSchema.parse(
      quoteWire({ to_amount: "998000000000000000", min_to_amount: "996000000000000000" }),
    ),
  ),
  costBps: 1000,
};

function show(currency: PreferenceCurrency) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PreferencesContext
        value={{ preferences: { country: "DE", locale: "en-US", currency }, lang: "en-US" }}
      >
        <TransactionPreview
          quote={quote}
          fromAmount="1000000000000000000"
          fromSymbol="DAI"
          fromDecimals={18}
          toSymbol="DAI"
          toDecimals={18}
          fromChainId={1}
          toChainId={1}
          destination={{ type: "chain", shielded: false }}
          onConfirm={() => {}}
          onCancel={() => {}}
          isLoading={false}
          approval="none"
          approvalMayNeedReset={false}
          unlimitedApproval={false}
          setUnlimitedApproval={() => {}}
        />
      </PreferencesContext>
    </QueryClientProvider>,
  );
  return [...document.querySelectorAll(".tx-preview-usd")].map((node) => node.textContent);
}

afterEach(cleanup);

describe("confirm sheet display currency", () => {
  it("reads the transfer rows and the fee in euros when EUR is chosen", () => {
    expect(show("EUR")).toEqual(["€0.80", "€0.80"]);
    const fee = screen.getByText("Fees (incl. network)").nextElementSibling?.textContent ?? "";
    expect(fee).toMatch(/^~€0\.08 \(/);
  });

  it("keeps the USD wording in USD", () => {
    expect(show("USD")).toEqual(["$1.00", "$1.00"]);
    const fee = screen.getByText("Fees (incl. network)").nextElementSibling?.textContent ?? "";
    expect(fee).toMatch(/^~\$0\.10 \(/);
  });
});
