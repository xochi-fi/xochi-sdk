// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import type { Config } from "wagmi";
import { encodeAbiParameters, parseAbiParameters } from "viem";
import { mainnet } from "viem/chains";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Trade } from "../../pages/Trade.js";
import { findTokenBySymbol } from "../../pages/trade/config.js";
import { FULL_LOOK } from "../../pages/trade/embedParams.js";
import { apiStub, makeTestConfig, renderTrade, TEST_ACCOUNT } from "../../pages/trade/harness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { upsertLocalSwap } from "../../lib/localActivity.js";
import { upsertLocalSend } from "../../lib/localSends.js";
import { quoteWire, statusWire } from "../../test/intentHarness.js";
import { testBudget, WAIT } from "../../test/waitBudget.js";
import { SwapResult } from "./SwapResult.js";
import type { SwapActivityItem } from "../../types/activity.js";
import { candidateD, payLabel, settlementChosen } from "../../test/look.js";
import { XOCHI_TYPES } from "@xochi/signer";
import { showHistoryWhenReady } from "../../test/history.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

const name = "alice.eth";
const address = "0x2222222222222222222222222222222222222222";
const fromToken = findTokenBySymbol(8453, "USDC")!.address;
const toToken = findTokenBySymbol(42161, "USDC")!.address;
const amount = "5000001";
/** `registration`: what the ERC-6538 registry holds for the name's address. */
const recipientLookup = (config: Config, registration: `0x${string}` = "0x") => {
  const resolve = vi.fn();
  for (const chain of config.chains) {
    const client = config.getClient({ chainId: chain.id });
    const request = client.request;
    vi.spyOn(client, "request").mockImplementation((args, options) => {
      const { method, params } = args as {
        method: string;
        params?: [{ to?: string; data?: string }];
      };
      const call = method === "eth_call" ? params?.[0] : undefined;
      const target = call?.to?.toLowerCase();
      // ERC-6538 registry, the same on every chain.
      if (target === "0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538") {
        return Promise.resolve(encodeAbiParameters(parseAbiParameters("bytes"), [registration]));
      }
      if (
        target === mainnet.contracts.ensUniversalResolver.address.toLowerCase() ||
        target === "0x64969fb44091a7e5fa1213d30d7a7e8488edf693"
      ) {
        const isAddress = call?.data?.includes("3b3b57de");
        if (isAddress) resolve();
        const answer = isAddress
          ? encodeAbiParameters(parseAbiParameters("address"), [address])
          : "0x";
        return Promise.resolve(
          encodeAbiParameters(parseAbiParameters("bytes, address"), [answer, address]),
        );
      }
      return request(args, options);
    });
  }
  return resolve;
};
const trade = (initialTab: "trade" | "activity" = "activity") => (
  <Trade look={FULL_LOOK} hostConnection={null} embed={{ initialTab }} />
);
const order = (data: Partial<SwapActivityItem["data"]> = {}): SwapActivityItem => ({
  id: "fixture-swap",
  type: "swap",
  timestamp: Date.now(),
  status: "failed",
  intentStatus: "failed",
  data: {
    fromChainId: 8453,
    toChainId: 42161,
    fromToken,
    toToken,
    fromAmount: amount,
    toAmount: "4990000",
    settlementType: "public",
    isCrossChain: true,
    txHash: null,
    tier: "Standard",
    feeRate: 0.22,
    substatus: "not_executed",
    ...data,
  },
});
const quotes = vi.fn((body) =>
  quoteWire({
    to_amount: "4990000",
    min_to_amount: "4990000",
    recipient_address: body.recipient_address,
    eip712: {
      domain: { name: "Xochi", version: "3", chainId: body.from_chain_id },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        wallet: TEST_ACCOUNT,
        fromChainId: body.from_chain_id,
        toChainId: body.to_chain_id,
        fromToken: body.from_token,
        toToken: body.to_token,
        fromAmount: body.from_amount,
        toAmount: "4990000",
        recipient: body.recipient_address ?? TEST_ACCOUNT,
        settlementPreference: "public",
        deadline: Math.floor(Date.now() / 1000) + 300,
      },
    },
  }),
);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  intentAPI.clearQuoteCache();
  quotes.mockClear();
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/intent/quote": { answer: quotes },
      "/status": {
        body: statusWire({ intent_id: "fixture-swap", status: "failed", terminal: true }),
      },
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
});

/** Open the one row; the payee is inside it, not on the line. */
async function openRow() {
  await showHistoryWhenReady();
  fireEvent.click(await screen.findByRole("button", { name: /USDC on Base.*to/ }, WAIT));
  return document.querySelector<HTMLElement>(".activity-open")!;
}

async function retry(payee?: string | RegExp) {
  const row = await openRow();
  const line = row.querySelector(".activity-open__payee");
  if (payee === undefined) expect(line).toBeNull();
  else expect(line?.textContent).toMatch(payee);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
}

it.each([true, false])("reviews a restored swap (other recipient: %s)", async (other) => {
  upsertLocalSwap(
    TEST_ACCOUNT,
    order(
      other
        ? {
            swapRecipientLabel: name,
            swapRecipientRetryInput: name,
          }
        : {},
    ),
  );
  // Stub RPC before render: a public client copies `request` when it is created.
  const config = makeTestConfig(10_000_000n);
  const lookup = recipientLookup(config);
  await renderTrade(trade(), { config, connected: true, walletChainId: 8453 });

  await retry(other ? /^To alice\.eth$/ : undefined);
  const payout = other ? "alice.eth receives" : "Receive";
  // Candidate D's quote rows head with the payout only for someone else (the
  // To side states the wallet's own).
  if (candidateD() && !other) await screen.findByText("Payment", {}, WAIT);
  else
    await screen.findByText(
      candidateD() ? `${payout} 4.99 USDC` : `${payout} 4.99 USDC, or a full refund.`,
      {},
      WAIT,
    );
  expect(lookup).toHaveBeenCalledTimes(other ? 1 : 0);
  expect(quotes.mock.lastCall?.[0].recipient_address).toBe(other ? address : undefined);
  expect(quotes.mock.lastCall?.[0].from_amount).toBe(amount);
  const cta = screen.getByRole("button", { name: other ? "Swap to alice.eth" : "Bridge USDC" });
  fireEvent.click(cta);
  const review = await screen.findByRole("dialog", { name: "Review swap" }, WAIT);
  if (other) expect(within(review).getByText("To alice.eth")).toBeTruthy();
});

it("never retries in public to a name whose Stealth registration can't be read", async () => {
  upsertLocalSwap(TEST_ACCOUNT, order({ swapRecipientLabel: name, swapRecipientRetryInput: name }));
  const config = makeTestConfig(10_000_000n);
  const lookup = recipientLookup(config, "0xdead");
  await renderTrade(trade(), { config, connected: true, walletChainId: 8453 });
  await retry(/^To alice\.eth$/);
  expect(await screen.findByText("Choose the recipient again.", {}, WAIT)).toBeTruthy();
  expect(lookup).toHaveBeenCalled();
  expect(quotes).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Swap to alice.eth" })).toBeNull();
});

it("restores a zk.money alias and preserves the Shielded asset", async () => {
  const tag = "memory-rocky";
  const dai = findTokenBySymbol(1, "DAI")!.address;
  upsertLocalSwap(
    TEST_ACCOUNT,
    order({
      toToken: dai,
      toChainId: 1,
      recipientTag: tag,
      swapRecipientLabel: `@${tag}`,
      swapRecipientRetryInput: `@${tag}`,
    }),
  );
  const config = makeTestConfig(10_000_000n);
  recipientLookup(config);
  await renderTrade(trade(), { config, connected: true, walletChainId: 8453 });
  await retry(/^To @memory-rocky$/);
  expect(await screen.findByDisplayValue(`@${tag}`, {}, WAIT)).toBeTruthy();
  expect(settlementChosen(/^Shielded/)).toBe("true");
  expect(screen.getByLabelText(payLabel())).toHaveProperty("value", "5.000001");
});

it("asks for a raw Stealth payee again before issuing any quote", async () => {
  upsertLocalSwap(
    TEST_ACCOUNT,
    order({
      settlementType: "stealth",
      stealthPayee: "other",
      swapRecipientLabel: "st:eth:0x0123…4567",
      swapRecipientRetryInput: "st:eth:0x0123",
    }),
  );
  await renderTrade(trade(), { connected: true, walletChainId: 8453, tokenBalance: 10_000_000n });
  await retry(/^To st:eth:/);
  // Classic's recipient sheet, or Candidate D's "Recipient · To" sub-page.
  const dialog = await screen.findByRole(
    "dialog",
    { name: candidateD() ? "Recipient, To" : "To" },
    WAIT,
  );
  expect(
    within(dialog).getByRole("textbox", {
      // Candidate D asks for the Stealth kind it restores.
      name: "Stealth address or name",
    }),
  ).toHaveProperty("value", "");
  expect(screen.getByText("Choose the recipient again.")).toBeTruthy();
  expect(settlementChosen(/^Stealth/)).toBe("true");
  expect(screen.getByLabelText(payLabel())).toHaveProperty("value", "5.000001");
  expect(quotes).not.toHaveBeenCalled();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(quotes).not.toHaveBeenCalled();
});

it.each([true, false])(
  "shows completion and Activity for the original payee (other: %s)",
  async (other) => {
    await renderTrade(trade("trade"), { connected: true });
    const dispatch = order(other ? { swapRecipientLabel: name } : {});
    act(() =>
      upsertLocalSwap(TEST_ACCOUNT, {
        ...dispatch,
        status: "pending",
        intentStatus: "settling",
      }),
    );
    act(() =>
      upsertLocalSwap(TEST_ACCOUNT, {
        ...dispatch,
        status: "completed",
        intentStatus: "completed",
      }),
    );
    expect(
      screen.getByText(other ? "Sent to alice.eth" : "USDC to USDC swap complete"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
    const payee = (await openRow()).querySelector(".activity-open__payee");
    expect(payee?.textContent).toBe(other ? "To alice.eth" : undefined);
  },
);

it("names the payee and the mode in every open Send row", async () => {
  const hash = `0x${"12".repeat(32)}`;
  upsertLocalSend(TEST_ACCOUNT, {
    id: hash,
    type: "send",
    timestamp: Date.now(),
    status: "completed",
    data: {
      chainId: 8453,
      token: fromToken,
      symbol: "USDC",
      decimals: 6,
      amount,
      recipient: address,
      txHash: hash,
    },
  });
  for (const mode of ["Stealth", "Shielded"] as const) {
    upsertLocalSwap(TEST_ACCOUNT, {
      ...order({ sendRecipientDisplay: { mode, label: mode === "Stealth" ? name : "@alice" } }),
      id: mode,
      status: "completed",
      intentStatus: "completed",
    });
  }
  await renderTrade(trade(), { connected: true });
  await showHistoryWhenReady();
  await waitFor(
    () => expect(document.querySelectorAll("button.activity-line")).toHaveLength(3),
    WAIT,
  );
  const seen: Record<string, string> = {};
  for (let i = 0; i < 3; i += 1) {
    fireEvent.click(document.querySelectorAll("button.activity-line")[i]!);
    const row = document.querySelector<HTMLElement>(".activity-open")!;
    expect(within(row).getByText("Send")).toBeTruthy();
    const mode = row.querySelector(".mode-tag")!.textContent!.trim();
    // An address row holds the full address, one tap from the short form.
    seen[mode] =
      row.querySelector("[title]:is(button)")?.getAttribute("title") ??
      row.querySelector(".activity-open__payee")!.textContent!;
    fireEvent.click(document.querySelectorAll("button.activity-line")[i]!);
  }
  expect(seen).toEqual({ Public: address, Stealth: "To alice.eth", Shielded: "To @alice" });
});

it.each([true, false])("marks only an incoming result with a plus (other: %s)", (other) => {
  render(
    <SwapResult
      variant="success"
      swapRecipientLabel={other ? name : undefined}
      fromChainId={8453}
      toChainId={42161}
      isCrossChain
      txHash={null}
      receivedAmount="4.99"
      toSymbol="USDC"
      onRetry={() => {}}
      onClose={() => {}}
    />,
  );
  expect(
    screen.getByRole("heading", { name: other ? "Sent to alice.eth" : "Swap complete" }),
  ).toBeTruthy();
  expect(screen.getByText(other ? "4.99 USDC" : "+4.99 USDC")).toBeTruthy();
});
