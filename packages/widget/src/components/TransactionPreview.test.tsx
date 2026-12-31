// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { mapQuoteResponse, QuoteResponseSchema, SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { TransactionPreview } from "./TransactionPreview.js";
import { apiStub, renderTrade } from "../pages/trade/harness.js";
import { quoteWire } from "../test/intentHarness.js";

const quote = mapQuoteResponse(
  QuoteResponseSchema.parse(
    quoteWire({
      to_amount: "998000000000000000",
      min_to_amount: "996000000000000000",
    }),
  ),
);

beforeEach(() => {
  vi.stubGlobal("fetch", apiStub({}));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ["49599100", "49.5991"],
  ["0", "0"],
])("keeps the existing payout for %s base units", async (toAmount, label) => {
  await renderTrade(
    <TransactionPreview
      quote={{ ...quote, toAmount }}
      fromAmount="50000000"
      fromSymbol="USDC"
      fromDecimals={6}
      toSymbol="USDC"
      toDecimals={6}
      fromChainId={8453}
      toChainId={42161}
      destination={{ type: "chain", shielded: false }}
      onConfirm={() => {}}
      onCancel={() => {}}
      isLoading={false}
      permitType="none"
      approval="none"
      approvalMayNeedReset={false}
      unlimitedApproval={false}
      setUnlimitedApproval={() => {}}
    />,
  );
  expect(
    Array.from(document.querySelectorAll(".tx-preview-amount-value"), (el) => el.textContent),
  ).toEqual(["50", label]);
});

describe("zk.money route labeling", () => {
  it("names a non-shielded Aztec destination Stealth", async () => {
    await renderTrade(
      <TransactionPreview
        quote={quote}
        fromAmount="1000000000000000000"
        fromSymbol="DAI"
        fromDecimals={18}
        toSymbol="DAI"
        toDecimals={18}
        fromChainId={1}
        toChainId={1}
        destination={{ type: "aztec", shielded: false }}
        onConfirm={() => {}}
        onCancel={() => {}}
        isLoading={false}
        permitType="none"
        approval="none"
        approvalMayNeedReset={false}
        unlimitedApproval={false}
        setUnlimitedApproval={() => {}}
        quoteExpiresIn={null}
      />,
    );

    const line = document.querySelector(".flow-line")!;
    expect(line.textContent).toMatch(/^You pay1You get.*Shielded$/);
  });
});

it("states zk.money's public entry as a fact on the review (item 545)", async () => {
  await renderTrade(
    <TransactionPreview
      quote={quote}
      fromAmount="1000000000000000000"
      fromSymbol="USDC"
      fromDecimals={18}
      toSymbol="DAI"
      toDecimals={18}
      fromChainId={8453}
      toChainId={1}
      destination={{ type: "chain", shielded: false, recipientTag: "alice" }}
      onConfirm={() => {}}
      onCancel={() => {}}
      isLoading={false}
      permitType="none"
      approval="none"
      approvalMayNeedReset={false}
      unlimitedApproval={false}
      setUnlimitedApproval={() => {}}
      quoteExpiresIn={null}
    />,
  );

  const note = document.querySelector(".tx-preview-claim-note")?.textContent ?? "";
  expect(note).toContain("Amounts and participants hidden inside zk.money.");
  expect(note).toContain("Entry visible on Ethereum.");
  expect(note).toContain("zk.money takes about $0.40");
  expect(note).not.toContain("Deposit is public on Ethereum.");
  expect(note).not.toMatch(/Public/);
});

it("keeps the own-wallet claim disclosure for a Stealth swap", async () => {
  await renderTrade(
    <TransactionPreview
      quote={{ ...quote, claimInfo: { factoryAddress: SIMPLE_ACCOUNT_FACTORY, salt: 0 } }}
      fromAmount="1000000000000000000"
      fromSymbol="DAI"
      fromDecimals={18}
      toSymbol="DAI"
      toDecimals={18}
      fromChainId={1}
      toChainId={1}
      destination={{ type: "stealth", shielded: false }}
      onConfirm={() => {}}
      onCancel={() => {}}
      isLoading={false}
      approval="none"
      approvalMayNeedReset={false}
      unlimitedApproval={false}
      setUnlimitedApproval={() => {}}
    />,
  );

  expect(screen.getByText(/Only your wallet can claim it\./)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Confirm swap" })).toBeTruthy();
});

describe("Permit2 approval choice", () => {
  function Preview({
    approval = "required",
    approvalMayNeedReset = false,
  }: {
    approval?: "required" | "unknown" | "covered";
    approvalMayNeedReset?: boolean;
  }) {
    const [unlimitedApproval, setUnlimitedApproval] = useState(true);
    return (
      <TransactionPreview
        quote={{ ...quote, paymentMethod: "permit2" }}
        fromAmount="1000000000000000001"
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
        permitType="permit2"
        approval={approval}
        approvalMayNeedReset={approvalMayNeedReset}
        unlimitedApproval={unlimitedApproval}
        setUnlimitedApproval={setUnlimitedApproval}
      />
    );
  }

  it("starts approve-once and offers exact as an untick", async () => {
    await renderTrade(<Preview />);
    const checkbox = screen.getByRole<HTMLInputElement>("checkbox", { name: "Unlimited approval" });
    expect(checkbox.checked).toBe(true);
    expect(
      screen.getByText(
        "Unlimited DAI approval to Permit2 stays active. Each swap still needs your signature.",
      ),
    ).toBeTruthy();
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);
    expect(screen.getByText(/Later ones need gas again/)).toBeTruthy();
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
  });

  it("offers the choice when allowance is unknown, without claiming no gas", async () => {
    await renderTrade(<Preview approval="unknown" />);
    expect(screen.getByRole("checkbox", { name: "Unlimited approval" })).toBeTruthy();
    expect(screen.getByText("Next: sign once. May need an approval (gas).")).toBeTruthy();
    expect(screen.getByText("A larger allowance stays active.")).toBeTruthy();
    expect(screen.queryByText(/resets first/)).toBeNull();
  });

  it("discloses an additional gasful reset for a zero-first token", async () => {
    await renderTrade(<Preview approvalMayNeedReset />);
    expect(
      screen.getByText("Your old allowance resets first: one more approval and gas."),
    ).toBeTruthy();
    expect(screen.queryByText(/A larger allowance stays active/)).toBeNull();
  });

  it("preserves sufficient existing approval and discloses it is not revoked", async () => {
    await renderTrade(<Preview approval="covered" />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/Any unlimited approval stays active/)).toBeTruthy();
  });
});

describe("the two-signature note", () => {
  const preview = (pull: boolean) => (
    <TransactionPreview
      quote={
        pull
          ? {
              ...quote,
              paymentMethod: "erc3009",
              pullAuthorization: {
                domain: { name: "USD Coin", version: "2", chainId: 8453 },
                types: {},
                primaryType: "ReceiveWithAuthorization",
                message: {},
              },
            }
          : { ...quote, paymentMethod: "erc3009" }
      }
      fromAmount="5000000"
      fromSymbol="USDC"
      fromDecimals={6}
      toSymbol="USDC"
      toDecimals={6}
      fromChainId={8453}
      toChainId={1}
      destination={{ type: "chain", shielded: false }}
      onConfirm={() => {}}
      onCancel={() => {}}
      isLoading={false}
      permitType="erc3009"
      approval="none"
      approvalMayNeedReset={false}
      unlimitedApproval
      setUnlimitedApproval={() => {}}
    />
  );

  it("counts a pull quote's two signatures under the buttons", async () => {
    await renderTrade(preview(true));
    expect(document.querySelector(".modal-note")?.textContent).toBe("No gas. Sign twice.");
  });

  it("keeps the one-signature line for a quote without a pull", async () => {
    await renderTrade(preview(false));
    expect(document.querySelector(".modal-note")?.textContent).toBe("No gas. Sign once.");
  });
});

describe("firm long-tail terms", () => {
  const SELLER = "0x2e234DAe75C793f67A35089C9d99245E1C58470b";
  const RECIPIENT = "0x00000000000000000000000000000000BEeFbEef";
  const terms = (atomic: boolean) => ({
    seller: SELLER,
    executionOrder: atomic ? ("atomic_sale" as const) : ("solver_fronted" as const),
    minSaleProceeds: {
      chain_id: 42161,
      asset_id: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
      decimals: 18,
      amount: "2100000000000000",
    },
    proceedsFloor: {
      symbol: "WETH",
      payout: "2000000000000000",
      payoutDecimals: 18,
      minOutInPayoutUnits: "2100000000000000",
    },
    pull: { key: "42161:0xabc:1", deadline: 1_900_000_000 },
    ...(atomic
      ? {
          atomicSale: {
            orderId: `0x${"11".repeat(32)}` as const,
            seller: SELLER,
            tokenOut: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
            minOut: "2100000000000000",
            recipient: RECIPIENT,
            payout: "2000000000000000",
          },
        }
      : {}),
  });
  const render = (longTailTerms: ReturnType<typeof terms> | null, toAmount = quote.toAmount) =>
    renderTrade(
      <TransactionPreview
        quote={{ ...quote, toAmount }}
        fromAmount="1000000000000000000"
        fromSymbol="DAI"
        fromDecimals={18}
        toSymbol="WETH"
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
        longTailTerms={longTailTerms}
      />,
    );
  const row = (label: string) =>
    screen.getByText(label, { selector: ".tx-preview-fee-row > span:first-child" }).nextSibling
      ?.textContent;

  it("shows the verified sale floor and the in-sale payout, nothing else", async () => {
    await render(terms(true));
    expect(row("Sale")).toBe("At least 0.0021 WETH");
    expect(row("Paid in sale")).toBe("0.002 WETH to 0x00000000…BEeFbEef");
    for (const gone of ["Order", "Atomic sale", "Seller", "Permit2 expires"])
      expect(screen.queryByText(gone)).toBeNull();
  });

  it("never shows a payout too small to print as 0", async () => {
    const dust = terms(true);
    dust.minSaleProceeds.amount = dust.atomicSale!.payout = "400000000000";
    await render(dust, "400000000000");
    expect(row("Sale")).toBe("At least <0.000001 WETH");
    expect(row("Paid in sale")).toMatch(/^<0\.000001 WETH to /);
    expect([...document.querySelectorAll(".tx-preview-amount-value")].at(-1)?.textContent).toBe(
      "<0.000001",
    );
  });

  it("shows no in-sale payout row when the sale has no payout leg", async () => {
    await render(terms(false));
    expect(row("Sale")).toBe("At least 0.0021 WETH");
    expect(screen.queryByText("Paid in sale")).toBeNull();
  });

  it("shows nothing on any other quote", async () => {
    await render(null);
    expect(screen.queryByText("Sale")).toBeNull();
    expect(screen.queryByText("Paid in sale")).toBeNull();
  });
});
