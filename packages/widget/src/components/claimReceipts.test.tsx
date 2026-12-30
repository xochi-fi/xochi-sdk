// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { claimedSwaps, fillKey, type ClaimReceipt } from "../lib/claimReceipts.js";
import { apiStub, renderTrade, TEST_ACCOUNT, TEST_ACCOUNT_B } from "../pages/trade/harness.js";
import type { SwapActivityItem } from "../types/activity.js";
import { ActivityFeed } from "./ActivityFeed.js";

const token = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const tx = `0x${"9a".repeat(32)}`;
const receipt: ClaimReceipt = {
  id: "local-only",
  timestamp: Date.now(),
  chainId: 8453,
  amount: "12.345678",
  symbol: "USDC",
  fill: fillKey(8453, tx, token, "12000000"),
};
const swap: SwapActivityItem = {
  type: "swap",
  id: "one",
  timestamp: Date.now() - 60000,
  ownerWallet: TEST_ACCOUNT,
  intentStatus: "completed",
  status: "completed",
  data: {
    fromChainId: 1,
    toChainId: 8453,
    fromToken: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    toToken: token.toLowerCase(),
    fromAmount: "13000000",
    toAmount: "12000000",
    tier: "Standard",
    feeRate: 0.22,
    txHash: null,
    isCrossChain: true,
    settlementType: "stealth",
    settlementChainId: 8453,
    settlementTxHash: tx,
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("leaves ambiguous, incomplete, other-wallet and near matches alone", () => {
  const match = (rows: SwapActivityItem[]) => [...claimedSwaps(rows, [receipt], TEST_ACCOUNT)];
  expect(match([swap])).toEqual(["one"]);
  expect([...claimedSwaps([swap], [receipt, { ...receipt, id: "sibling" }], TEST_ACCOUNT)]).toEqual(
    [],
  );
  expect([...claimedSwaps([swap], [{ ...receipt, fill: null }], TEST_ACCOUNT)]).toEqual([]);
  expect(match([swap, { ...swap, id: "two" }])).toEqual([]);
  expect(match([{ ...swap, ownerWallet: TEST_ACCOUNT_B }])).toEqual([]);
  for (const change of [
    { settlementTxHash: null },
    { settlementChainId: 1 },
    { toAmount: "12000001" },
    { toToken: TEST_ACCOUNT_B },
    { stealthPayee: "other" },
    { settlementTxHash: `0x${"01".repeat(32)}` },
  ] as const)
    expect(match([{ ...swap, data: { ...swap.data, ...change } }])).toEqual([]);
});

async function feed(wallet: string, activities: SwapActivityItem[] = []) {
  vi.stubGlobal("fetch", apiStub({}));
  await renderTrade(
    <ActivityFeed
      activities={activities}
      localHistory={{ claims: [receipt], sends: [], cashOuts: [], purchases: [] }}
      isLoading={false}
      error={null}
      hasMore={false}
      isConnected
      connectedWallet={wallet}
      sessionWallet={TEST_ACCOUNT}
      needsSignIn={false}
      isSigningIn={false}
      embedded
      onSignIn={vi.fn()}
      onRefresh={vi.fn()}
      onLoadMore={vi.fn()}
      onClaimNudge={vi.fn()}
    />,
    { connected: true },
  );
}

it("shows a private receipt without a link and removes just the matched prompt", async () => {
  await feed(TEST_ACCOUNT, [
    swap,
    { ...swap, id: "two", data: { ...swap.data, settlementTxHash: null } },
  ]);
  const rows = document.querySelectorAll("button.activity-line");
  expect(rows).toHaveLength(3);
  rows.forEach((row) => fireEvent.click(row));
  const claim = screen.getByText("12.345678 USDC claimed on Base").closest("li")!;
  expect(claim.textContent).toContain("Stealth");
  expect(claim.querySelector("a")).toBeNull();
  for (const value of [receipt.id, receipt.fill!, tx, TEST_ACCOUNT, token])
    expect(claim.outerHTML.toLowerCase()).not.toContain(value.toLowerCase());
  expect(screen.getAllByText("View Stealth funds")).toHaveLength(1);
});

it("hides claims during a wallet/session mismatch", async () => {
  await feed(TEST_ACCOUNT_B);
  expect(document.querySelector("button.activity-line")).toBeNull();
});
