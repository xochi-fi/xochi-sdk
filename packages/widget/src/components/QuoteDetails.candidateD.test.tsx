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
 *   - no "Settled as quoted or fully refunded" line;
 *   - classic renders none of these rows.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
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

function card(
  look: "classic" | "candidate-d",
  served: Partial<QuoteResponse> = {},
  more: Partial<ComponentProps<typeof QuoteDetails>> = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, gcTime: 0 } } });
  return (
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
        {...more}
      />
    </QueryClientProvider>
  );
}

const rows = (...args: Parameters<typeof card>) => render(card(...args));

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

  it("names the rate and the payment, with no settlement line", () => {
    rows("candidate-d");
    const list = document.querySelector(".cd-quote__rows") as HTMLElement;
    const row = (label: string): string =>
      within(list).getByText(label).closest(".cd-quote__row")?.querySelector("dd")?.textContent ??
      "";
    expect(row("Exchange Rate")).toMatch(/USDC.*USDT/);
    expect(row("Payment")).toBe("Gasless");
    // No Route row: the sides name their networks, the segments the mode.
    expect(within(list).queryByText("Route")).toBeNull();
    expect(screen.queryByText("Settled as quoted or fully refunded")).toBeNull();
  });

  it("says what to do about a stablecoin pair paying out well under 1:1", () => {
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <QuoteDetails
          quote={quote({ toAmount: "9600000", minToAmount: "9600000", costBps: 300 })}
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
    const advice = screen.getByText(/about 4\.0% less than you send/);
    expect(advice.textContent).toBe(
      "You get about 4.0% less than you send, mostly network cost. Increase the amount.",
    );
  });

  /** The open (i)'s sentence on what is lost. */
  const lossLine = () => {
    fireEvent.click(screen.getByRole("button", { name: /^About/ }));
    return screen.getByText(/less than you send/).textContent;
  };
  const rate = {
    title: "Rate too low",
    line: "Over 50% below market.",
    reason: "Over 50% below market.",
    cause: "rate",
  } as const;
  const costs = {
    title: "Amount too small",
    line: "Over 50% would go to costs. Increase the amount.",
    reason: "Over 50% would go to costs.",
    cause: "costs",
  } as const;
  const lost = { toAmount: "4000000", minToAmount: "4000000" };
  const lostDai = { toAmount: "4000000000000000000", minToAmount: "4000000000000000000" };
  const shielded = { toSymbol: "DAI", toDecimals: 18, toChainId: 1, recipientTag: "mira" } as const;

  it.each([
    ["USDC", {}, { toSymbol: "USDC", toDecimals: 6 }],
    ["USDT", {}, {}],
    ["Shielded DAI", lostDai, shielded],
  ] as const)("does not blame network cost for a bad rate to %s", (_, served, more) => {
    rows("candidate-d", { ...lost, ...served }, more);
    expect(lossLine()).toBe("You get about 60.0% less than you send.");
    cleanup();
    rows("candidate-d", { ...lost, ...served }, { ...more, loss: rate });
    expect(lossLine()).toBe("You get about 60.0% less than you send.");
  });

  it.each([
    [299, "You get about 6.0% less than you send."],
    [300, "You get about 6.0% less than you send."],
    [301, "You get about 6.0% less than you send, mostly network cost. Increase the amount."],
  ])("blames network cost only above half of what is lost (fee %i bps)", (costBps, says) => {
    rows("candidate-d", { toAmount: "9400000", minToAmount: "9400000", costBps });
    expect(lossLine()).toBe(says);
  });

  it("says a fired loss check and the fee, and nothing else", () => {
    const { container } = rows(
      "candidate-d",
      { ...lost, costBps: 6000, feeBreakdown: breakdown, paymentMethod: "approval" },
      { loss: costs },
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Amount too small. Over 50% would go to costs. Increase the amount.",
    );
    // One warning sign and one (i); the fee has neither.
    expect(container.querySelectorAll(".cd-quote__loss > svg")).toHaveLength(1);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    const row = container.querySelector(".cd-quote__rows");
    expect(row?.children).toHaveLength(1);
    expect(row?.textContent).toMatch(/^Fee \(incl\. network\).*60\.00%\)?$/);
    expect(row?.querySelector("svg, .cd-quote__graded")).toBeNull();
    expect(lossLine()).toBe(
      "You get about 60.0% less than you send, mostly network cost. Increase the amount.",
    );
  });

  it.each([
    ["Public", {}, {}],
    ["Shielded", { dai: true }, shielded],
  ] as const)(
    "keeps focus on the (i) when a %s quote is stopped, and back",
    (_, { dai }: { dai?: boolean }, more) => {
      const short = dai
        ? { toAmount: "9400000000000000000", minToAmount: "9400000000000000000" }
        : { toAmount: "9400000", minToAmount: "9400000" };
      const good = card("candidate-d", { ...short, feeBreakdown: breakdown }, more);
      const stopped = card("candidate-d", dai ? lostDai : lost, { ...more, loss: rate });
      const { rerender } = render(good);
      const info = () => screen.getByRole("button", { name: /^About/ });
      info().focus();
      fireEvent.click(info());
      for (const next of [stopped, good]) {
        const before = info();
        const focus = vi.spyOn(HTMLElement.prototype, "focus");
        rerender(next);
        // The page does not scroll to it.
        expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
        focus.mockRestore();
        expect(before.isConnected).toBe(false);
        expect(document.activeElement).toBe(info());
      }
    },
  );

  it("puts focus on the card where the new one has no (i), and takes none it had not", () => {
    const same = { toSymbol: "USDC" } as const;
    const good = card("candidate-d", {}, same);
    const stopped = card("candidate-d", lost, { ...same, loss: rate });
    const { rerender, container } = render(stopped);
    const box = container.querySelector(".cd-quote");
    screen.getByRole("button", { name: "About the shortfall" }).focus();
    rerender(good);
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(box);
    (document.activeElement as HTMLElement).blur();
    expect(box?.hasAttribute("tabindex")).toBe(false);
    rerender(stopped);
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves focus and the caret in the amount field when the card with an (i) changes", () => {
    const page = (quoted: ReturnType<typeof card>) => (
      <>
        <input aria-label="Amount" defaultValue="1234" />
        {quoted}
      </>
    );
    const short = { toAmount: "9400000", minToAmount: "9400000", feeBreakdown: breakdown };
    const good = page(card("candidate-d", short));
    const stopped = page(card("candidate-d", lost, { loss: rate }));
    const { rerender } = render(good);
    const amount = screen.getByRole<HTMLInputElement>("textbox", { name: "Amount" });
    amount.focus();
    amount.setSelectionRange(2, 2);
    for (const next of [stopped, good]) {
      const before = screen.getByRole("button", { name: /^About/ });
      rerender(next);
      expect(before.isConnected).toBe(false);
      expect(document.activeElement).toBe(amount);
      expect([amount.selectionStart, amount.selectionEnd]).toEqual([2, 2]);
    }
  });

  it("gives no step behind the (i) where the line gives none", () => {
    rows("candidate-d", { ...lost, costBps: 6000 }, { loss: { ...costs, line: costs.reason } });
    expect(lossLine()).toBe("You get about 60.0% less than you send, mostly network cost.");
  });

  it("shows no more of a Shielded fee's label than its folded one does", () => {
    const { container } = rows("candidate-d", lostDai, { ...shielded, loss: rate });
    const label = container.querySelector(".cd-quote__row--fee dt");
    expect(label?.querySelector(".sr-only")?.textContent).toBe(" (incl. network)");
    fireEvent.click(screen.getByRole("button", { name: "About Shielded" }));
    expect(document.querySelector(".cd-info-note")?.textContent).toContain(
      "zk.money takes about $0.40",
    );
  });

  /** 9.4 of 10 paid out, in DAI to a zk.money tag. */
  const short = { toAmount: "9400000000000000000", minToAmount: "9400000000000000000" };
  const tag = { toSymbol: "DAI", toDecimals: 18, toChainId: 1, recipientTag: "mira" } as const;

  it("folds a Shielded quote's cost onto one flagged line, with one (i)", () => {
    const { container } = rows("candidate-d", { ...short, costBps: 300 }, tag);
    const infos = screen.getAllByRole("button");
    expect(infos.map((info) => info.getAttribute("aria-label"))).toEqual(["About Shielded"]);
    // To holds the tag and the amount.
    expect(container.textContent).not.toContain("@mira receives");
    expect(container.querySelectorAll(".cd-quote__row--fee")).toHaveLength(1);
    // The fee keeps its own flag beside the rate's.
    const line = container.querySelector(".cd-quote__row--pair") as HTMLElement;
    expect(line.textContent).toMatch(/^Fee.*High.*3\.00%.*1 USDC = 0\.94 DAI$/);
    expect(line.querySelectorAll("svg")).toHaveLength(2);
    fireEvent.click(infos[0] as HTMLElement);
    const note = document.querySelector(".cd-info-note")?.textContent;
    expect(note).toContain("Amounts and participants hidden inside zk.money.");
    expect(note).toContain("Entry visible on Ethereum.");
    expect(note).toMatch(/about 6\.0% less than you send/);
    expect(note).toContain("Fee (incl. network)");
  });

  it("keeps a plain Shielded quote to its arrival and its fee, the rate behind the (i)", () => {
    const { container } = rows(
      "candidate-d",
      { toAmount: "9980000000000000000", minToAmount: "9980000000000000000" },
      tag,
    );
    expect(container.textContent).not.toContain("1 USDC =");
    fireEvent.click(screen.getByRole("button", { name: "About Shielded" }));
    expect(document.querySelector(".cd-info-note")?.textContent).toContain("1 USDC = 0.998 DAI");
  });

  it("shows a fee too long for the warning's line as its percentage", () => {
    const { container } = rows(
      "candidate-d",
      {
        toAmount: "9400000000000000000000000000000",
        minToAmount: "1",
        feeBreakdown: { ...breakdown, totalUsd: "21997800000.00" },
      },
      { ...tag, fromAmount: "9999999999999990000" },
    );
    expect(container.querySelector(".cd-quote__warn-fee, .cd-quote__row--pair")).not.toBeNull();
    expect(container.textContent).toContain("0.22%");
    expect(container.textContent).not.toContain("~$");
  });

  it("leaves classic's receipt as it was", () => {
    rows("classic", { feeBreakdown: breakdown });
    expect(document.querySelector(".cd-quote")).toBeNull();
    expect(screen.getByRole("button", { name: /cost details/i })).toBeTruthy();
  });
});
