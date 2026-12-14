// @vitest-environment jsdom

/**
 * Candidate D's quote rows (`QuoteDetails` with `look: "candidate-d"`), from
 * the same derivations as classic:
 *   - "Fee (incl. network)" with the served figure; it opens onto ONLY the layers
 *     the served breakdown carries with an amount (D7), and does not open at
 *     all when the quote serves no breakdown;
 *   - Exchange Rate for a cross-asset pair, the market reference with its
 *     feed (DeFi Llama) as a link;
 *   - Payment: the method's name and what the wallet will be asked;
 *   - "Settled as quoted or fully refunded" with its icon;
 *   - classic renders none of these rows.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FeeBreakdown, QuoteResponse } from "../types/intent.js";
import { QuoteDetails } from "./QuoteDetails.js";

afterEach(cleanup);

const breakdown: FeeBreakdown = {
  tier: "standard" as FeeBreakdown["tier"],
  assetClass: "stable",
  gasFloor: { amount: "0", usd: "0" },
  solverFeeBps: 10,
  solverFee: "10000",
  priceImpactBps: 0,
  priceImpact: "0",
  venueFeeBps: 12,
  venueFee: "12000",
  routingFeeBps: 0,
  routingFee: "0",
  totalBps: 22,
  totalFee: "22000",
  totalUsd: "0.02",
  surplusSharePct: 15,
};

const quote = (over: Partial<QuoteResponse> = {}): QuoteResponse =>
  ({
    success: true,
    canSolve: true,
    intentId: "intent",
    quoteId: "quote",
    toAmount: "9978000",
    minToAmount: "9978000",
    xochiFee: "",
    xochiFeeRate: "",
    estimatedGasCost: "",
    expiry: "",
    gasless: true,
    paymentMethod: "permit2",
    costBps: 22,
    settlementOptions: [],
    ...over,
  }) as QuoteResponse;

function rows(look: "classic" | "candidate-d", served: Partial<QuoteResponse> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <QuoteDetails
        quote={quote(served)}
        fromAmount="10000000"
        fromSymbol="USDC"
        fromDecimals={6}
        toSymbol="USDT"
        toDecimals={6}
        fromChainId={8453}
        toChainId={42161}
        approval="none"
        settlement="public"
        trustScore={0}
        quoteExpiresIn={45}
        look={look}
      />
    </QueryClientProvider>,
  );
}

describe("Candidate D quote rows", () => {
  it("shows the served layers with an amount behind the fee's (i)", () => {
    rows("candidate-d", { feeBreakdown: breakdown });
    const info = screen.getByRole("button", { name: "Fee breakdown" });
    expect(info.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(info);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    const note = document.getElementById(info.getAttribute("aria-controls") ?? "");
    const labels = Array.from(note?.querySelectorAll("dt") ?? []).map((dt) => dt.textContent);
    // Solver and Xochi carry an amount; Routing (0) and Price impact (0 bps)
    // are not drawn, and nothing the breakdown lacks is added.
    expect(labels).toEqual(["Solver (0.10%)", "Xochi (0.12%)"]);
  });

  it("does not open when the quote serves no breakdown", () => {
    rows("candidate-d");
    expect(screen.queryByRole("button", { name: "Fee breakdown" })).toBeNull();
    const fee = document.querySelector(".cd-quote__row--fee") as HTMLElement;
    // The served percentage is stated once: in the title beside the dollars,
    // or as the value when there are no dollars to show.
    expect(fee.textContent?.match(/0\.22%/g)).toHaveLength(1);
    expect(document.querySelectorAll(".cd-quote__row--line")).toHaveLength(0);
  });

  it("says why a warning-grade fee is flagged", () => {
    rows("candidate-d", { costBps: 75 });
    const fee = document.querySelector(".cd-quote__row--fee dd") as HTMLElement;
    expect(fee.textContent).toContain("Above usual");
    expect(fee.textContent).not.toContain("Fees");
  });

  it("names the rate, the payment and the settlement promise", () => {
    rows("candidate-d");
    const list = document.querySelector(".cd-quote__rows") as HTMLElement;
    const row = (label: string): string =>
      within(list).getByText(label).closest(".cd-quote__row")?.querySelector("dd")?.textContent ??
      "";
    expect(row("Exchange Rate")).toMatch(/USDC.*USDT/);
    expect(row("Payment")).toBe("Gasless");
    // No Route row: the sides name their networks, the segments the mode.
    expect(within(list).queryByText("Route")).toBeNull();
    const settled = screen.getByText("Settled as quoted or fully refunded");
    expect(settled.parentElement?.querySelector("svg")).not.toBeNull();
  });

  it("says what to do about a stablecoin pair paying out well under 1:1", () => {
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <QuoteDetails
          quote={quote({ toAmount: "9600000", minToAmount: "9600000" })}
          fromAmount="10000000"
          fromSymbol="USDC"
          fromDecimals={6}
          toSymbol="USDC"
          toDecimals={6}
          fromChainId={8453}
          toChainId={1}
          approval="none"
          settlement="public"
          trustScore={0}
          look="candidate-d"
        />
      </QueryClientProvider>,
    );
    // One line, graded (icon and words), its advice behind the (i).
    const line = document.querySelector(".cd-quote__warn") as HTMLElement;
    expect(line.textContent).toContain("Payout short: 4.0% under the amount sent");
    expect(line.querySelector("svg")).not.toBeNull();
    fireEvent.click(within(line).getByRole("button", { name: "About the shortfall" }));
    const advice = screen.getByText(/about 4\.0% less than the amount sent/);
    expect(advice.textContent).toContain("Increase the amount so more is received.");
  });

  it("leaves classic's receipt as it was", () => {
    rows("classic", { feeBreakdown: breakdown });
    expect(document.querySelector(".cd-quote")).toBeNull();
    expect(screen.getByRole("button", { name: /cost details/i })).toBeTruthy();
  });
});
