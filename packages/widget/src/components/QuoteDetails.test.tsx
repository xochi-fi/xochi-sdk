// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { QuoteDetails } from "./QuoteDetails.js";

afterEach(cleanup);

function receipt(
  sendMode?: "Stealth" | "Shielded",
  stealthAvailability: "available" | "pending" | "unavailable" = "available",
  market?: { preview?: boolean; bps?: number; routeCostBps?: number },
  look: "classic" | "candidate-d" = "classic",
) {
  const shielded = sendMode === "Shielded";
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <QuoteDetails
        quote={{
          success: true,
          canSolve: true,
          ...(market?.preview
            ? { preview: true as const, quoteKind: "preview" as const, expectedToAmount: "9600000" }
            : {
                intentId: "intent",
                quoteId: "quote",
                ...(market && {
                  quoteKind: "firm" as const,
                  guaranteedToAmount: "9600000",
                  delivery: "exact" as const,
                }),
              }),
          marketImpactBps: market?.bps,
          routeCostBps: market?.routeCostBps,
          toAmount: "9600000",
          minToAmount: "9600000",
          xochiFee: "",
          xochiFeeRate: "",
          estimatedGasCost: "",
          expiry: "",
          gasless: false,
          settlementOptions:
            stealthAvailability === "pending"
              ? []
              : [{ type: "stealth", available: stealthAvailability === "available" }],
        }}
        fromAmount="10000000"
        fromSymbol="USDC"
        fromDecimals={6}
        toSymbol="USDC"
        toDecimals={6}
        fromChainId={8453}
        toChainId={1}
        approval="none"
        settlement={shielded ? "public" : "stealth"}
        trustScore={0}
        quoteExpiresIn={45}
        recipientTag={shielded ? "mira" : undefined}
        sendMode={sendMode}
        look={look}
      />
    </QueryClientProvider>,
  );
}

it("keeps the Swap receipt's route and own-wallet description, never suggesting Public", () => {
  const { container } = receipt();
  expect(container.querySelector(".quote-route")?.textContent).toMatch(/Base.*Ethereum.*Stealth/);
  expect(screen.getByText(/Increase the amount\./)).toBeTruthy();
  expect(screen.queryByText(/Public instead/i)).toBeNull();
  expect(screen.getByRole("button", { name: "Cost details" })).toBeTruthy();
  expect(screen.getByRole("timer")).toBeTruthy();
});

it("labels a confirmed Stealth send and sends edits back to Send", () => {
  const { container } = receipt("Stealth");
  expect(container.querySelector(".quote-route")).toBeNull();
  expect(screen.getByText("Stealth · One-time destination")).toBeTruthy();
  expect(screen.getByText(/Increase it in Send\./)).toBeTruthy();
  expect(screen.queryByText(/Send publicly instead/)).toBeNull();
  expect(screen.getByRole("button", { name: "Cost details" })).toBeTruthy();
  expect(screen.getByRole("timer")).toBeTruthy();
});

it.each(["pending", "unavailable"] as const)("omits the Stealth label when %s", (availability) => {
  receipt("Stealth", availability);
  expect(screen.queryByText("Stealth · One-time destination")).toBeNull();
});

it("explains what a Shielded send hides inside zk.money", () => {
  const { container } = receipt("Shielded");
  expect(container.querySelector(".quote-route")).toBeNull();
  expect(screen.getByText("Amounts and participants hidden inside zk.money.")).toBeTruthy();
  expect(screen.getByText(/@mira receives/)).toBeTruthy();
  expect(screen.queryByText(/Public/)).toBeNull();
  expect(screen.queryByText("Stealth · One-time destination")).toBeNull();
});

it.each(["classic", "candidate-d"] as const)(
  "states zk.money's public leg as a fact on the %s quote card (item 545)",
  (look) => {
    const { container } = receipt("Shielded", "available", undefined, look);
    if (look === "candidate-d") {
      expect(container.textContent).not.toContain("Entry visible on Ethereum.");
      fireEvent.click(screen.getByRole("button", { name: "About Shielded" }));
    }
    expect(document.body.textContent).toContain("Entry visible on Ethereum.");
    expect(container.textContent).not.toContain("Deposit is public on Ethereum.");
    expect(container.textContent).toContain("zk.money takes about $0.40");
    expect(screen.queryByText(/Public/)).toBeNull();
  },
);

it.each([
  [99, false, "normal"],
  [100, false, "warning"],
  [299, false, "warning"],
  [300, false, "severe"],
  [99, true, "normal"],
  [100, true, "warning"],
  [299, true, "warning"],
  [300, true, "severe"],
] as const)("grades %i bps on preview=%s as %s", (bps, preview, grade) => {
  receipt(undefined, "available", { preview, bps });
  const row = screen.getByText(/^Market impact/);
  expect(row.classList.contains("warning")).toBe(grade === "warning");
  expect(row.classList.contains("severe")).toBe(grade === "severe");
  expect(row.textContent?.includes("Warning:")).toBe(grade === "warning");
  expect(row.textContent?.includes("High:")).toBe(grade === "severe");
  expect(screen.getByText(preview ? /^Indicative payout/ : /^Minimum payout/)).toBeTruthy();
});

it.each([undefined, 99])("keeps a high route cost separate from impact %s", (bps) => {
  const { container } = receipt(undefined, "available", { bps, routeCostBps: 900 });
  expect(screen.getByText("Route cost 9.00%")).toBeTruthy();
  expect(screen.queryByText(/^Market impact/) !== null).toBe(bps !== undefined);
  expect(container.querySelector(".quote-gap.warning, .quote-gap.severe")).toBeNull();
});
