// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { excessiveLossCopy } from "../lib/priceImpact.js";
import { QuoteDetails } from "./QuoteDetails.js";

afterEach(cleanup);

function receipt(
  sendMode?: "Stealth" | "Shielded",
  stealthAvailability: "available" | "pending" | "unavailable" = "available",
  market?: { preview?: boolean; bps?: number; routeCostBps?: number },
  look: "classic" | "candidate-d" = "classic",
  costBps?: number,
  amounts?: { from: string; to: string; fromDecimals: number; toDecimals: number },
  loss?: ReturnType<typeof excessiveLossCopy>,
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
          costBps,
          marketImpactBps: market?.bps,
          routeCostBps: market?.routeCostBps,
          toAmount: amounts?.to ?? "9600000",
          minToAmount: amounts?.to ?? "9600000",
          xochiFee:
            amounts && costBps !== undefined ? String((BigInt(amounts.from) * 106n) / 10_000n) : "",
          xochiFeeRate: amounts ? "0.0106" : "",
          estimatedGasCost: "",
          expiry: "",
          gasless: false,
          settlementOptions:
            stealthAvailability === "pending"
              ? []
              : [{ type: "stealth", available: stealthAvailability === "available" }],
        }}
        fromAmount={amounts?.from ?? "10000000"}
        fromSymbol="USDC"
        fromDecimals={amounts?.fromDecimals ?? 6}
        toSymbol={shielded ? "DAI" : "USDC"}
        toDecimals={amounts?.toDecimals ?? 6}
        fromChainId={8453}
        toChainId={1}
        approval="none"
        settlement={shielded ? "public" : "stealth"}
        trustScore={0}
        quoteExpiresIn={45}
        recipientTag={shielded ? "mira" : undefined}
        loss={loss}
        sendMode={sendMode}
        look={look}
      />
    </QueryClientProvider>,
  );
}

it("keeps the Swap receipt's route and own-wallet description, never suggesting Public", () => {
  const { container } = receipt();
  expect(container.querySelector(".quote-route")?.textContent).toMatch(/Base.*Ethereum.*Stealth/);
  expect(screen.getByText("You get about 4.0% less than you send.")).toBeTruthy();
  expect(screen.queryByText(/Public instead/i)).toBeNull();
  expect(screen.getByRole("button", { name: "Cost details" })).toBeTruthy();
  expect(screen.getByRole("timer")).toBeTruthy();
});

it("labels a confirmed Stealth send and sends edits back to Send", () => {
  const { container } = receipt("Stealth", "available", undefined, "classic", 380);
  expect(container.querySelector(".quote-route")).toBeNull();
  expect(screen.getByText("One-time destination")).toBeTruthy();
  expect(screen.getByText(/Increase it in Send\./)).toBeTruthy();
  expect(screen.queryByText(/Send publicly instead/)).toBeNull();
  const fee = screen.getByRole("button", { name: /Cost details Fee \(incl\. network\)/ });
  const summary = container.querySelector(".quote-headline__main")!;
  expect(summary.textContent).toBe("9.6 USDC, or a full refund.");
  fireEvent.click(fee);
  expect(summary.textContent).toBe("10 USDC → 9.6 USDC, or a full refund.");
  expect(container.querySelector(".quote-row--fee-total")).toBeNull();
  fireEvent.click(fee);
  expect(summary.textContent).toBe("9.6 USDC, or a full refund.");
  expect(screen.getByRole("timer")).toBeTruthy();
});

it.each([
  ["Shielded", 6000, false],
  ["Stealth", 6000, false],
  ["Shielded", 22, true],
  ["Stealth", 22, true],
  [undefined, 6000, true],
] as const)("keeps the shortfall unless %s is stopped for costs at %s bps", (mode, bps, shown) => {
  const { container } = receipt(
    mode,
    "available",
    undefined,
    "classic",
    bps,
    { from: "5000000", to: "2000000", fromDecimals: 6, toDecimals: 6 },
    excessiveLossCopy({ paid: 5n, received: 2n }, bps),
  );
  const toggle = container.querySelector<HTMLButtonElement>(".quote-fee-toggle")!;
  for (const open of [false, true]) {
    if (open) fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe(String(open));
    expect(Boolean(container.querySelector(".quote-rate-flag"))).toBe(shown);
  }
});

it.each([
  ["Stealth", 20, false],
  ["Shielded", 380, true],
  ["Shielded", 200, false],
  ["Stealth", undefined, false],
] as const)("attributes a 4%% %s loss with %s fee bps only to a majority", (mode, bps, costs) => {
  receipt(mode, "available", undefined, "classic", bps);
  expect(screen.getByText(/^You get about/).textContent).toBe(
    costs
      ? "You get about 4.0% less than you send, mostly network cost. Increase it in Send."
      : "You get about 4.0% less than you send.",
  );
});

it.each([
  ["16400000", 6, "16052320000000000000", 18, 106, false],
  ["16400000", 6, "16052320000000000000", 18, 107, true],
  ["16400000000000000000", 18, "16052320", 6, 106, false],
  ["16432157", 6, "16083795271600000000", 18, 106, false],
  ["16400000", 6, "16052320000000000000", 18, 106.01, true],
  ["16400000", 6, "16052320000000000000", 18, undefined, false],
] as const)(
  "checks the exact fee share for %s (%i) to %s (%i) at %s bps",
  (from, fromDecimals, to, toDecimals, bps, majority) => {
    receipt("Shielded", "available", undefined, "classic", bps, {
      from,
      fromDecimals,
      to,
      toDecimals,
    });
    expect(screen.getByText(/^You get about/).textContent).toBe(
      majority
        ? "You get about 2.1% less than you send, mostly network cost. Increase it in Send."
        : "You get about 2.1% less than you send.",
    );
  },
);

it.each(["pending", "unavailable"] as const)("omits the Stealth label when %s", (availability) => {
  receipt("Stealth", availability);
  expect(screen.queryByText("One-time destination")).toBeNull();
});

it("names the Shielded destination without repeating the payee or the privacy note", () => {
  const { container } = receipt("Shielded");
  expect(container.querySelector(".quote-route")).toBeNull();
  expect(screen.queryByText("Amounts and participants hidden inside zk.money.")).toBeNull();
  expect(container.querySelector(".quote-headline__main")?.textContent).toBe(
    "9.6 DAI on zk.money, or a full refund.",
  );
  fireEvent.click(screen.getByRole("button", { name: /DAI, cost details Fee \(incl\. network\)/ }));
  expect(container.querySelector(".quote-headline__main")?.textContent).toBe(
    "10 USDC → 9.6 DAI on zk.money, or a full refund.",
  );
  expect(screen.queryByText(/Public/)).toBeNull();
  expect(screen.queryByText("One-time destination")).toBeNull();
});

it.each(["classic", "candidate-d"] as const)(
  "keeps the arrival charge on the %s receipt and the public leg in the new look’s tip",
  (look) => {
    const { container } = receipt("Shielded", "available", undefined, look);
    if (look === "candidate-d") {
      expect(container.textContent).not.toContain("Entry visible on Ethereum.");
      fireEvent.click(screen.getByRole("button", { name: "About Shielded" }));
      expect(document.body.textContent).toContain("Entry visible on Ethereum.");
    } else {
      expect(container.textContent).not.toContain("Entry visible on Ethereum.");
    }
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

for (const look of ["classic", "candidate-d"] as const) {
  it.each([
    [199.99, false],
    [200, false],
    [200.01, true],
    [undefined, false],
  ] as const)(`${look} Swap attributes a 4%% shortfall at %s bps`, (bps, majority) => {
    receipt(undefined, "available", undefined, look, bps);
    if (look === "candidate-d") {
      fireEvent.click(screen.getByRole("button", { name: /About the (shortfall|gap to market)/ }));
    }
    expect(screen.getByText(/^You get about/).textContent).toBe(
      majority
        ? "You get about 4.0% less than you send, mostly network cost. Increase the amount."
        : "You get about 4.0% less than you send.",
    );
  });
}
