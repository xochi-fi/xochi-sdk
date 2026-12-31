// @vitest-environment jsdom

/**
 * The Send tab, against the real provider stack (pages/trade/harness.tsx).
 *
 * What must stay true:
 *   - `address`: a recipient that is not a valid address for the chosen chain,
 *     or an amount the wallet does not hold, never reaches review; review shows
 *     the exact amount and asset; the wallet is asked for nothing until the
 *     approval button, and then for exactly the reviewed transfer; the public
 *     hash is shown and the send lands in Activity;
 *   - `stealth`: opening it signs nothing, key setup is its own explicit step,
 *     and continuing hands the order to Swap with Stealth selected; someone
 *     else's meta-address is parsed strictly, reviewed, needs no keys of the
 *     wallet's own, and is the only key material the quote request carries;
 *   - `payment_app`: states own-account payout and approximate estimates
 *     before any rail, and offers only rails Peer proves available live
 *     (the full cash-out flow: ramp/offramp/paymentAppSend.test.tsx).
 */

import { expandUnavailableApps, openRampPicker } from "../../test/openRampPicker.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRecentRecipients } from "../../lib/recipient/recent.js";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { SIMPLE_ACCOUNT_FACTORY, type SelectableChainId } from "@xochi/client";
import { connect } from "@wagmi/core";
import { decodeFunctionData, erc20Abi, getAddress, isAddress } from "viem";
import {
  apiStub,
  harnessReceipts,
  makeTestConfig,
  L1_STEALTH_CAPABILITIES,
  renderTrade,
  TEST_ACCOUNT,
} from "../trade/harness.js";
import { Trade } from "../Trade.js";
import { CHAIN_ICONS } from "../../assets/chains/index.js";
import { chainName, sendTokens } from "./addressSend.js";
import { checkedAddress } from "../../utils/format.js";
import { FULL_LOOK } from "../trade/embedParams.js";
import { findTokenBySymbol } from "../trade/config.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { upsertLocalSwap } from "../../lib/localActivity.js";
import { listLocalSends } from "../../lib/localSends.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { STORAGE_KEYS } from "../../constants.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { OfframpPortContext } from "../../ramp/offramp/port.js";
import { memoryOfframpPort } from "../../test/offrampPort.js";

import { quoteWire } from "../../test/intentHarness.js";
import {
  candidateD,
  networkDialogName,
  sectionName,
  settlementChosen,
  settlementOption,
  tokenDialogName,
} from "../../test/look.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { XOCHI_TYPES } from "@xochi/signer";
import { showHistory } from "../../test/history.js";

vi.mock("../../lib/recipient/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/recipient/index.js")>();
  return {
    ...original,
    resolveRecipient: async (...args: Parameters<typeof original.resolveRecipient>) => {
      const [input] = args;
      if (input === "published.gwei" || input === REGISTERED_RECIPIENT) {
        await slowLookup.answer;
        const fixture = vectors[0];
        return {
          status: "resolved",
          recipient: {
            kind: input === REGISTERED_RECIPIENT ? "address" : "gns",
            input,
            name: input === REGISTERED_RECIPIENT ? undefined : input,
            address: input === REGISTERED_RECIPIENT ? REGISTERED_RECIPIENT : RECIPIENT,
            stealthMetaAddress: `st:eth:0x${fixture.spending_pub.slice(2)}${fixture.viewing_pub.slice(2)}`,
          },
        };
      }
      if (input === "sealed.eth") {
        return {
          status: "resolved",
          recipient: {
            kind: "ens",
            input,
            name: input,
            address: RECIPIENT,
            stealthUnreadable: true,
          },
        };
      }
      // The real lookup never resolves to the zero address; Send refuses it all the same.
      if (input === "zero.eth") {
        return {
          status: "resolved",
          recipient: { kind: "ens", input, name: input, address: `0x${"0".repeat(40)}` },
        };
      }
      if (input === "other.eth" || input === "plain.eth") {
        return {
          status: "resolved",
          recipient: { kind: "ens", input, name: input, address: RECIPIENT },
          ...(input === "other.eth" ? { networkMismatch: true } : {}),
        };
      }
      if (input === "moves.eth") {
        const chainId = args[3];
        await slowLookup.answer;
        return {
          status: "resolved",
          recipient: { kind: "ens", input, name: input, address: MOVES[chainId === 1 ? 1 : 8453] },
        };
      }
      if (input === "mira.zk.money") {
        return {
          status: "resolved",
          recipient: { kind: "zkmoney", input: "mira", name: input, shieldedAlias: "mira" },
        };
      }
      if (original.classifyRecipientInput(input) === "address") {
        const address =
          isAddress(input) && !/^0x0{40}$/.test(input) ? getAddress(input) : undefined;
        return address
          ? { status: "resolved", recipient: { kind: "address", address, input } }
          : { status: "invalid", reason: "Check this address" };
      }
      return original.resolveRecipient(...args);
    },
    readStealthRegistration: async () => ({ status: "not_published" }),
  };
});

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 4 }) });

const REGISTERED_RECIPIENT = "0x3333333333333333333333333333333333333333";
const RECIPIENT = "0x2222222222222222222222222222222222222222";
/** `moves.eth`: another address on each network. */
const MOVES = {
  1: "0x4444444444444444444444444444444444444444",
  8453: "0x5555555555555555555555555555555555555555",
} as const;
/** Holds back the answer for `moves.eth` and `published.gwei`. */
const slowLookup: { answer: Promise<void> | undefined } = { answer: undefined };
const TX_HASH = `0x${"ab".repeat(32)}`;
const USDC_BASE = findTokenBySymbol(8453, "USDC")!.address;
const USDC_L1 = findTokenBySymbol(1, "USDC")!;

interface WalletCall {
  method: string;
  params: unknown;
}

/** Stub the platform boundary and record every request the mock wallet forwards. */
function stubWallet(
  walletResults: Record<string, unknown> = {},
  routes: Parameters<typeof apiStub>[0] = {},
): WalletCall[] {
  const calls: WalletCall[] = [];
  const stub = apiStub(routes, { walletResults });
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "http://harness.invalid/rpc" && typeof init?.body === "string") {
      const body = JSON.parse(init.body) as { method: string; params?: unknown };
      calls.push({ method: body.method, params: body.params });
    }
    return stub(input, init);
  });
  return calls;
}

const refusePaste = () =>
  vi.stubGlobal("navigator", {
    ...navigator,
    clipboard: { readText: () => Promise.reject(new Error("refused")) },
  });

const prompts = (calls: readonly WalletCall[]): string[] =>
  calls
    .map((c) => c.method)
    .filter(
      (m) =>
        m === "eth_sendTransaction" ||
        m === "wallet_sendTransaction" ||
        m === "personal_sign" ||
        m.startsWith("eth_sign"),
    );

/** A section's tab by its classic name, in the bar of the look under test. */
const topTab = (name: "Trade" | "Transfer" | "Activity" | "Claims"): HTMLElement =>
  within(screen.getByRole("tablist", { name: "Widget sections" })).getByRole("tab", {
    name: new RegExp(`^${sectionName(name)}`),
  });

/** Cash out: Trade's own mode in classic, Ramp's choice in Candidate D. */
const cashOutTab = (): HTMLElement => {
  if (candidateD())
    fireEvent.click(
      within(screen.getByRole("tablist", { name: "Widget sections" })).getByRole("tab", {
        name: /^Ramp/,
      }),
    );
  return screen.getByRole("tab", { name: "Cash out" });
};
const sendForm = () => within(screen.getByRole("form", { name: "Send" }));

async function openSend(
  options: {
    tokenBalance?: Parameters<typeof makeTestConfig>[0];
    hostWallet?: boolean;
    walletChainId?: number;
    /** What the host lets Send pay; both by default. */
    only?: "address" | "stealth";
  } = {},
) {
  const { only, ...render } = options;
  await renderTrade(
    <Trade look={FULL_LOOK} embed={only ? { sendDestinations: [only] } : undefined} />,
    { connected: true, ...render },
  );
  fireEvent.click(topTab("Transfer"));
  await screen.findByRole("form", { name: "Send" }, WAIT);
}

const CHAIN_IDS: Record<string, SelectableChainId> = Object.fromEntries(
  ([1, 8453, 42161, 10, 137, 4663] as const).map((id) => [chainName(id), id]),
);

/** The amount field's token trigger (`TokenSelector`, as on Swap); it names the pick. */
const tokenTrigger = (symbol = "\\w+", chain = "[\\w ]+"): HTMLElement =>
  sendForm().getByRole("button", {
    name: new RegExp(
      candidateD() ? `^${symbol} on ${chain} - Change token$` : `^${symbol} - Change token$`,
    ),
  });
/** The trigger that names the network: classic's own half, Candidate D's one button. */
const networkTrigger = (chain: string): HTMLElement =>
  candidateD()
    ? tokenTrigger(undefined, chain)
    : sendForm().getByRole("button", { name: `On ${chain} - Change network` });
const currentChain = (): string =>
  (candidateD()
    ? tokenTrigger().getAttribute("aria-label")
    : sendForm()
        .getByRole("button", { name: / - Change network$/ })
        .getAttribute("aria-label")
  )?.match(/on (.+) - Change/i)?.[1] ?? "";
const currentSymbol = (): string => tokenTrigger().getAttribute("aria-label")?.split(" ")[0] ?? "";

const option = (dialog: HTMLElement, name: string): HTMLElement =>
  within(dialog).getByRole("gridcell", { name: new RegExp(`^${name}, `) });

/** Classic: a token's row, under "Your tokens" when the wallet holds it, else in the list. */
function assetRow(dialog: HTMLElement, symbol: string, chain: string): HTMLElement {
  const icon = CHAIN_ICONS[CHAIN_IDS[chain]];
  const held = [...dialog.querySelectorAll<HTMLElement>(".token-search-row--held")].find(
    (row) =>
      row.querySelector(".token-search-row-symbol")?.textContent === symbol &&
      row.querySelector(".token-search-row-chain-icon")?.getAttribute("src") === icon,
  );
  return held ?? within(dialog).getByLabelText(`${symbol} ${chain}`);
}

/** Candidate D: the token, then the network it is on (asked only where it is on several). */
function pickInSteps(symbol: string, chain: string) {
  fireEvent.click(tokenTrigger());
  fireEvent.click(option(screen.getByRole("dialog", { name: tokenDialogName() }), symbol));
  const networks = screen.queryByRole("dialog", { name: networkDialogName() });
  if (networks) fireEvent.click(option(networks, chain));
  expect(screen.queryByRole("dialog")).toBeNull();
}

function payFrom(chain: string) {
  if (candidateD()) return pickInSteps(currentSymbol(), chain);
  fireEvent.click(networkTrigger(currentChain()));
  const dialog = screen.getByRole("dialog", { name: networkDialogName() });
  fireEvent.click(within(dialog).getByRole("button", { name: chain }));
  expect(screen.queryByRole("dialog")).toBeNull();
}

function pickAsset(symbol: string) {
  if (candidateD()) return pickInSteps(symbol, currentChain());
  const chain = currentChain();
  fireEvent.click(tokenTrigger());
  const dialog = screen.getByRole("dialog", { name: tokenDialogName() });
  fireEvent.click(assetRow(dialog, symbol, chain));
  expect(screen.queryByRole("dialog")).toBeNull();
}

/** A token on another network, in one visit to the picker. */
function pickOn(symbol: string, chain: string) {
  if (candidateD()) return pickInSteps(symbol, chain);
  fireEvent.click(tokenTrigger());
  const dialog = screen.getByRole("dialog", { name: tokenDialogName() });
  fireEvent.click(within(dialog).getByRole("button", { name: chain }));
  fireEvent.click(assetRow(dialog, symbol, chain));
  expect(screen.queryByRole("dialog")).toBeNull();
}

/** Send's own button, once the recipient is known for the picked network. */
const enabledSend = () =>
  waitFor(() => {
    const button = sendForm().getByRole<HTMLButtonElement>("button", { name: "Send" });
    expect(button.disabled).toBe(false);
    return button;
  }, WAIT);

/** The one transfer the wallet was asked for. */
function transferAsked(calls: WalletCall[]) {
  const txs = calls.filter((c) => c.method === "eth_sendTransaction");
  expect(txs).toHaveLength(1);
  const [tx] = txs[0].params as { to: string; data: `0x${string}` }[];
  const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: tx.data });
  return { token: getAddress(tx.to), functionName, args };
}

async function fillAddressForm(amount: string, recipient: string) {
  const form = sendForm();
  fireEvent.change(form.getByLabelText("Amount"), { target: { value: amount } });
  fireEvent.change(form.getByLabelText("To"), { target: { value: recipient } });
  await waitFor(() => expect(form.queryByText("Looking up…")).toBeNull(), WAIT);
}

beforeEach(() => {
  clearWalletSession();
  window.localStorage.clear();
  intentAPI.clearQuoteCache();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  harnessReceipts.clear();
  window.localStorage.clear();
  clearWalletSession();
});

describe("send to an address", () => {
  it("switches funding sources and guards against restoring Pay with in the new look", async () => {
    stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    const group = within(screen.getByRole("group", { name: "Funding source" }));
    if (candidateD()) expect(group.queryByText("Pay with")).toBeNull();
    const source = (name: string, pressed: boolean) => group.getByRole("button", { name, pressed });
    source("Wallet", true);
    fireEvent.click(source("Stealth funds", false));
    source("Stealth funds", true);
    fireEvent.click(source("Wallet", false));
    source("Wallet", true);
    source("Stealth funds", false);
  });

  it("picks the token and its network with Swap's selector: every one Send offers, Esc closing", async () => {
    stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    const trigger = tokenTrigger("USDC", "Base");
    expect(networkTrigger("Base").querySelector("img[src]")).toBeTruthy();
    expect(sendForm().queryByText(/^(Network|Pay from)$/)).toBeNull();

    // Keyboard open: the trigger has focus, and the picker hands it back on Esc.
    trigger.focus();
    fireEvent.click(trigger);
    const assets = screen.getByRole("dialog", { name: tokenDialogName() });
    // The harness configures these chains in this order.
    const order = [1, 8453, 42161, 10, 137, 4663];
    const offered = order.flatMap((chain) => sendTokens(chain));
    if (candidateD()) {
      const symbols = within(assets)
        .getAllByRole("gridcell", { name: /, on / })
        .map((row) => row.getAttribute("aria-label")?.split(", ")[0]);
      expect(new Set(symbols)).toEqual(new Set(offered.map((token) => token.symbol)));
    } else {
      fireEvent.click(within(assets).getByRole("button", { name: "All" }));
      const pairs = new Set(offered.map((token) => `${token.symbol} ${chainName(token.chainId)}`));
      for (const token of offered)
        expect(assetRow(assets, token.symbol, chainName(token.chainId))).toBeTruthy();
      // And nothing else, held or listed.
      const rows = [...assets.querySelectorAll(".token-search-row")].map((row) => {
        const icon = row.querySelector(".token-search-row-chain-icon")?.getAttribute("src");
        const chain = Object.keys(CHAIN_IDS).find((name) => CHAIN_ICONS[CHAIN_IDS[name]] === icon);
        return `${row.querySelector(".token-search-row-symbol")?.textContent} ${chain}`;
      });
      expect(new Set(rows)).toEqual(pairs);
      expect(pairs.size).toBe(30);
    }
    fireEvent.keyDown(assets, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(networkTrigger("Base"));
    if (candidateD()) fireEvent.click(option(screen.getByRole("dialog"), "USDC"));
    const networks = screen.getByRole("dialog", { name: networkDialogName() });
    const usdcChains = order.filter((chain) => sendTokens(chain).some((t) => t.symbol === "USDC"));
    if (candidateD()) {
      const rows = within(networks).getAllByRole("gridcell", { name: /, Chain ID / });
      expect(rows.map((row) => row.getAttribute("aria-label")?.split(", ")[0]).sort()).toEqual(
        usdcChains.map(chainName).sort(),
      );
      expect(option(networks, "Base").getAttribute("aria-selected")).toBe("true");
      fireEvent.click(option(networks, "Ethereum"));
    } else {
      const rows = within(networks)
        .getAllByRole("button", { name: /^(?!Close$)/ })
        .filter((button) => button.getAttribute("aria-haspopup") !== "menu");
      expect(rows.map((row) => row.textContent)).toEqual(order.map(chainName));
      for (const row of rows) expect(row.querySelector("img")?.getAttribute("src")).toBeTruthy();
      const chosen = rows.filter((row) => row.getAttribute("aria-current") === "true");
      expect(chosen.map((row) => row.textContent)).toEqual(["Base"]);
      fireEvent.click(within(networks).getByRole("button", { name: "Ethereum" }));
    }
    expect(networkTrigger("Ethereum")).toBeTruthy();
    expect(tokenTrigger("USDC")).toBeTruthy();
  });

  it("takes a token on another network in one pick, keeping the amount and the recipient", async () => {
    stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    await fillAddressForm("2", RECIPIENT);
    pickOn("DAI", "Ethereum");
    expect(networkTrigger("Ethereum")).toBeTruthy();
    expect(tokenTrigger("DAI")).toBeTruthy();
    expect(sendForm().getByLabelText<HTMLInputElement>("Amount").value).toBe("2");
    expect(sendForm().getByLabelText<HTMLInputElement>("To").value).toBe(RECIPIENT);
  });

  it("sends what the picked network holds, in the picked token's units", async () => {
    const calls = stubWallet({ eth_sendTransaction: TX_HASH });
    harnessReceipts.set(TX_HASH, "success");
    // 5 USDC on Base, 3 DAI on Ethereum.
    await openSend({ tokenBalance: { 8453: 5_000_000n, 1: 3n * 10n ** 18n } });
    await sendForm().findByText("Balance 5 USDC", {}, WAIT);
    await fillAddressForm("4", RECIPIENT);
    await sendForm().findByText("Public", {}, WAIT);
    pickOn("DAI", "Ethereum");
    expect(sendForm().getByText("Balance 3 DAI")).toBeTruthy();
    // Base's 5 covered the 4 that stays in the field; Ethereum's 3 does not.
    fireEvent.click(await enabledSend());
    expect(sendForm().getByLabelText("Amount").getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("region", { name: "Review send" })).toBeNull();

    const slider = sendForm().getByRole<HTMLInputElement>("slider");
    fireEvent.change(slider, { target: { value: "0" } });
    fireEvent.change(slider, { target: { value: slider.max } });
    expect(sendForm().getByLabelText<HTMLInputElement>("Amount").value).toBe("3");
    fireEvent.click(await enabledSend());
    const review = within(screen.getByRole("region", { name: "Review send" }));
    expect(review.getByText("3")).toBeTruthy();
    expect(review.getByRole("img", { name: "DAI on Ethereum" })).toBeTruthy();
    fireEvent.click(review.getByRole("button", { name: "Confirm in wallet" }));
    await screen.findByRole("region", { name: "Send submitted" }, WAIT);
    expect(transferAsked(calls)).toEqual({
      token: getAddress(findTokenBySymbol(1, "DAI")!.address),
      functionName: "transfer",
      args: [getAddress(RECIPIENT), 3n * 10n ** 18n],
    });
  });

  it("looks a name up again for the picked network, and sends nowhere until it answers", async () => {
    const calls = stubWallet({ eth_sendTransaction: TX_HASH });
    harnessReceipts.set(TX_HASH, "success");
    await openSend({ tokenBalance: 10_000_000n });
    await fillAddressForm("1", "moves.eth");
    await sendForm().findByText("Public", {}, WAIT);
    let answer = () => {};
    slowLookup.answer = new Promise((resolve) => (answer = resolve));
    try {
      payFrom("Ethereum");
      expect(sendForm().getByText("Looking up…")).toBeTruthy();
      expect(sendForm().queryByText("Public")).toBeNull();
      expect(sendForm().getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(
        true,
      );
      // Enter in a field submits past the button.
      fireEvent.submit(screen.getByRole("form", { name: "Send" }));
      expect(screen.queryByRole("region", { name: "Review send" })).toBeNull();
    } finally {
      answer();
      slowLookup.answer = undefined;
    }
    fireEvent.click(await enabledSend());
    fireEvent.click(screen.getByRole("button", { name: "Confirm in wallet" }));
    await screen.findByRole("region", { name: "Send submitted" }, WAIT);
    expect(transferAsked(calls)).toEqual({
      token: getAddress(USDC_L1.address),
      functionName: "transfer",
      args: [getAddress(MOVES[1]), 1_000_000n],
    });
  });

  it.each([
    [undefined, "USDC", "ENS .wei .gwei zk.money Stealth address"],
    [undefined, "WETH", "ENS .wei .gwei Stealth address"],
    ["address", "USDC", "ENS .wei .gwei zk.money"],
    ["stealth", "USDC", "ENS .wei .gwei Stealth address"],
  ] as const)("marks what To takes, on a host for %s, paying %s", async (only, symbol, names) => {
    stubWallet();
    await openSend({ tokenBalance: 10n ** 19n, only });
    if (symbol !== "USDC") pickAsset(symbol);
    // Each name once, and read with the field: the marks are no tab stop of their own.
    const field = sendForm().getByRole("textbox", { name: "To" });
    const read = () => document.getElementById(field.getAttribute("aria-describedby")!);
    await waitFor(() => expect(read()?.textContent?.replace(/\s+/g, " ").trim()).toBe(names), WAIT);
    const marks = document.querySelector(".send-names")!;
    expect(marks.querySelectorAll(":scope > [data-kind]")).toHaveLength(
      marks.querySelectorAll(".send-names__note [data-kind]").length,
    );
    expect(marks.querySelector("button, a, [tabindex]")).toBeNull();

    fireEvent.change(field, { target: { value: RECIPIENT } });
    expect(document.querySelector(".send-names")).toBeNull();
    expect(field.getAttribute("aria-describedby")).toBeNull();
  });

  it("says a refused paste on the To line, alone, and keeps the recipient", async () => {
    stubWallet();
    refusePaste();
    await openSend({ tokenBalance: 10_000_000n });
    const line = () => sendForm().getByText("To").parentElement!;
    const paste = async () => {
      fireEvent.click(sendForm().getByRole("button", { name: "Paste" }));
      const refusal = await sendForm().findByText("Paste into To directly", {}, WAIT);
      expect(refusal.getAttribute("role")).toBe("status");
      expect(line().textContent).toBe("ToPaste into To directly");
    };
    await paste();
    await fillAddressForm("1", RECIPIENT);
    expect(sendForm().queryByText("Paste into To directly")).toBeNull();
    await sendForm().findByText("Public", {}, WAIT);
    await paste();
    expect(sendForm().getByText("Public")).toBeTruthy();
  });

  // Every way to miss it on the form. Public has a review; with Stealth none follows.
  it.each([
    ["Enter in To", undefined, "plain.eth", ["enter"]],
    ["a refused Paste, then Send", undefined, "plain.eth", ["paste", "send"]],
    ["amount, To, then Send", undefined, "plain.eth", ["send"]],
    ["Send with Stealth, back in To, Enter", undefined, "published.gwei", ["stealth", "enter"]],
    ["Send with Stealth, back in To, Send", undefined, "published.gwei", ["stealth", "to", "send"]],
    [
      "Send with Stealth, a refused Paste",
      undefined,
      "published.gwei",
      ["stealth", "paste", "send"],
    ],
    ["a Stealth-only host, Enter in To", "stealth", "published.gwei", ["enter"]],
    ["a Stealth-only host, then Send", "stealth", "published.gwei", ["send"]],
  ] as const)("says a first send before the wallet asks: %s", async (_, only, name, steps) => {
    const calls = stubWallet();
    refusePaste();
    await openSend({ tokenBalance: 10_000_000n, only });
    await fillAddressForm("1", name);
    const form = sendForm();
    form.getByLabelText("To").focus();
    for (const step of steps) {
      if (step === "stealth")
        fireEvent.click(form.getByRole("button", { name: "Send with Stealth" }));
      if (step === "to") form.getByLabelText("To").focus();
      if (step === "paste") {
        fireEvent.click(form.getByRole("button", { name: "Paste" }));
        await form.findByText("Paste into To directly", {}, WAIT);
      }
      if (step === "enter" || step === "send") {
        // With Stealth: under the mode, where neither typing nor a refusal takes its place.
        if (name === "published.gwei")
          expect(form.getByText("First time sending here").closest(".send-details")).toBeTruthy();
        if (step === "send") fireEvent.click(await enabledSend());
        else fireEvent.submit(screen.getByRole("form", { name: "Send" }));
      }
    }
    if (name === "plain.eth") {
      const review = within(screen.getByRole("region", { name: "Review send" }));
      expect(review.getByText("First time sending here")).toBeTruthy();
    } else expect(screen.getByRole("region", { name: "Send quote" })).toBeTruthy();
    expect(prompts(calls)).toEqual([]);
  });

  it("no longer says it after a send there", async () => {
    stubWallet({ eth_sendTransaction: TX_HASH });
    harnessReceipts.set(TX_HASH, "success");
    await openSend({ tokenBalance: 10_000_000n });
    payFrom("Ethereum");
    await fillAddressForm("1", "plain.eth");
    expect(sendForm().getByText("First time sending here")).toBeTruthy();
    fireEvent.click(await enabledSend());
    fireEvent.click(screen.getByRole("button", { name: "Confirm in wallet" }));
    fireEvent.click(await screen.findByRole("button", { name: "New send" }, WAIT));
    await fillAddressForm("1", "plain.eth");
    expect(sendForm().queryByText("First time sending here")).toBeNull();
    fireEvent.click(await enabledSend());
    expect(screen.getByRole("region", { name: "Review send" })).toBeTruthy();
    expect(screen.queryByText("First time sending here")).toBeNull();
  });

  it.each([
    ["zero.eth", undefined, "The zero address cannot receive funds"],
    ["zero.eth", "stealth", "The zero address cannot receive funds"],
    ["sealed.eth", undefined, "Can't pay this address."],
    ["other.eth", undefined, "This name has a different address on Base"],
    ["other.eth", "stealth", "Unavailable here. Try another recipient."],
    ["plain.eth", "stealth", "Unavailable here. Try another recipient."],
  ] as const)("gives %s on a host for %s one reason alone", async (name, only, reason) => {
    stubWallet();
    await openSend({ tokenBalance: 10_000_000n, only });
    await fillAddressForm("1", name);
    const form = sendForm();
    await form.findByText(reason, {}, WAIT);
    const reasons = document.querySelectorAll(".send-form .send-field__error");
    expect([...reasons].map((said) => said.textContent)).toEqual([reason]);
    expect(form.queryByText("First time sending here")).toBeNull();
    expect(form.queryByText(/^Arrives on/)).toBeNull();
    // The one thing that helps on a host for Stealth alone; elsewhere it waits for the reason to clear.
    const invites = only === "stealth" ? 1 : 0;
    expect(form.queryAllByRole("button", { name: "Invite a friend" })).toHaveLength(invites);
    expect(form.queryAllByText("Can't receive Stealth yet")).toHaveLength(invites);
    expect(form.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
  });

  it("keeps an address invalid for the chain out of review, asking the wallet nothing", async () => {
    const calls = stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    const panel = sendForm();
    expect(networkTrigger("Base")).toBeTruthy();

    // A mixed-case address whose EIP-55 checksum is wrong.
    await fillAddressForm("1", "0xaBcdef0123456789abcdef0123456789abcdef01");
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    expect(panel.getByLabelText("To").getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("region", { name: "Review send" })).toBeNull();

    await fillAddressForm("1", "0x0000000000000000000000000000000000000000");
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    expect(panel.getByLabelText("To").getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("region", { name: "Review send" })).toBeNull();
    expect(prompts(calls)).toEqual([]);
  });

  it("assumes no naming system for a bare word in To", async () => {
    // Transfer takes ENS, .gwei, .wei and zk.money's own forms, but a bare
    // word names no system, so it stays invalid and nothing is looked up.
    const calls = stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    const panel = sendForm();
    await fillAddressForm("1", "memory-rocky");
    await panel.findByText("Enter a recipient name or address", {}, WAIT);
    expect(panel.getByLabelText("To").getAttribute("aria-invalid")).toBe("true");
    expect(panel.queryByText("Shielded")).toBeNull();
    expect(prompts(calls)).toEqual([]);
  });

  it.each([
    ["The zero address cannot receive funds", "zero.eth", `0x${"0".repeat(40)}`],
    ["This is a token contract, not a wallet", USDC_BASE, USDC_BASE],
  ])("reads out the refusal with the recipient: %s", async (refusal, input, address) => {
    stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    await fillAddressForm("1", input);
    const said = await sendForm().findByText(refusal, {}, WAIT);
    const announced = said.closest('[aria-live="polite"]');
    expect(announced?.textContent).toContain(checkedAddress(getAddress(address)));
    expect(announced?.getAttribute("aria-atomic")).toBe("true");
  });

  it("never sends in public to a name whose Stealth address can't be read", async () => {
    const calls = stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    await fillAddressForm("1", "sealed.eth");
    const form = sendForm();
    const refusal = await form.findByText("Can't pay this address.", {}, WAIT);
    // Read out with the name it refuses.
    const announced = refusal.closest('[aria-live="polite"]');
    expect(announced?.textContent).toContain("sealed.eth");
    expect(form.getByLabelText("To").getAttribute("aria-invalid")).toBe("true");
    expect(form.queryByText(/can't receive Stealth yet/i)).toBeNull();
    // Nothing says how it would go: it goes nowhere.
    expect(form.queryByText("Public")).toBeNull();
    expect(form.queryByText("Recipient and amount visible")).toBeNull();
    expect(form.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    // Enter in a field submits past the button.
    fireEvent.submit(screen.getByRole("form", { name: "Send" }));
    expect(screen.queryByRole("region", { name: "Review send" })).toBeNull();
    expect(prompts(calls)).toEqual([]);
  });

  it("refuses more than the wallet holds", async () => {
    stubWallet();
    await openSend({ tokenBalance: 1_000_000n });
    const panel = sendForm();
    await waitFor(() => expect(panel.getByText(/^Balance 1 USDC$/)).toBeTruthy(), WAIT);
    await fillAddressForm("1.000001", RECIPIENT);
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    expect(panel.getByLabelText("Amount").getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("region", { name: "Review send" })).toBeNull();
  });

  it("slides from 0 to the exact balance, and leaves a typed amount over it", async () => {
    stubWallet();
    await openSend({ tokenBalance: 1_234_567_891n });
    const amount = sendForm().getByLabelText<HTMLInputElement>("Amount");
    const slider = await sendForm().findByRole<HTMLInputElement>("slider", {}, WAIT);
    expect(sendForm().queryByRole("button", { name: "Max" })).toBeNull();
    sendForm().getByText("Balance 1,234.56 USDC");
    fireEvent.change(slider, { target: { value: slider.max } });
    expect(amount.value).toBe("1,234.567891");
    fireEvent.change(slider, { target: { value: "1" } });
    expect(amount.value).toBe("10");
    fireEvent.change(slider, { target: { value: "0" } });
    expect(amount.value).toBe("0");
    fireEvent.change(amount, { target: { value: "5000" } });
    expect(slider.value).toBe(slider.max);
    expect(slider.getAttribute("aria-valuetext")).toBe("5,000 USDC");
    expect(amount.value).toBe("5000");
  });

  it("never calls a small balance 0, and still slides to all of it", async () => {
    stubWallet();
    await openSend({ tokenBalance: 4_321n });
    const slider = await sendForm().findByRole<HTMLInputElement>("slider", {}, WAIT);
    expect(sendForm().getByText("Balance <0.01 USDC")).toBeTruthy();
    fireEvent.change(slider, { target: { value: slider.max } });
    expect(sendForm().getByLabelText<HTMLInputElement>("Amount").value).toBe("0.004321");
  });

  it("puts the typed text back when a drag turns out to scroll", async () => {
    stubWallet();
    await openSend({ tokenBalance: 100_000_000n });
    const amount = sendForm().getByLabelText<HTMLInputElement>("Amount");
    const slider = await sendForm().findByRole<HTMLInputElement>("slider", {}, WAIT);
    fireEvent.change(amount, { target: { value: "0.50" } });
    fireEvent.pointerDown(slider, { clientX: 0, button: 0 });
    fireEvent.pointerMove(window, { clientX: 50 });
    fireEvent.change(slider, { target: { value: "40" } });
    expect(amount.value).toBe("40");
    fireEvent.pointerCancel(window);
    expect(amount.value).toBe("0.50");
  });

  it("ends a drag when the token changes under it", async () => {
    stubWallet();
    await openSend({ tokenBalance: { 8453: 5_000_000n, 1: 3n * 10n ** 18n } });
    const slider = await sendForm().findByRole<HTMLInputElement>("slider", {}, WAIT);
    fireEvent.pointerDown(slider, { clientX: 0, button: 0 });
    fireEvent.pointerMove(window, { clientX: 50 });
    fireEvent.change(slider, { target: { value: "40" } });
    // A second finger picks; the first still holds the thumb.
    pickOn("DAI", "Ethereum");
    const next = sendForm().getByRole<HTMLInputElement>("slider");
    fireEvent.change(next, { target: { value: String(Number(next.max) / 2) } });
    expect(sendForm().getByLabelText<HTMLInputElement>("Amount").value).toBe("1.5");
  });

  it("slides to every last digit of an 18-decimal token", async () => {
    stubWallet();
    await openSend({ tokenBalance: 1_234_567_890_123_456_789n });
    payFrom("Ethereum");
    pickAsset("DAI");
    const slider = await sendForm().findByRole<HTMLInputElement>("slider", {}, WAIT);
    fireEvent.change(slider, { target: { value: slider.max } });
    expect(sendForm().getByLabelText<HTMLInputElement>("Amount").value).toBe(
      "1.234567890123456789",
    );
  });

  it("shows a recent's name alone, a pasted one's address, and reads out every address", async () => {
    const entry = (input: string, name: string, digit: string) => ({
      input,
      name,
      address: `0x${digit.repeat(40)}`,
    });
    localStorage.setItem(
      "xochi.swap.recentRecipients",
      JSON.stringify([
        entry("other.eth", "other.eth", "3"),
        // Pasted while the name was its own; the name has moved since.
        entry(`0x${"4".repeat(40)}`, "mira.eth", "4"),
        entry("Mira.eth", "Mira.eth", "5"),
        { input: RECIPIENT },
      ]),
    );
    vi.stubGlobal("fetch", apiStub({}));
    await openSend({ tokenBalance: 10_000_000n });
    const recent = within(sendForm().getByRole("region", { name: "Recent recipients" }));
    const chips = recent.getAllByRole("button").map((chip) => {
      const address = chip.querySelector("small")!;
      // The hover text sits inside the button: on it, it would be read out twice.
      expect(chip.title).toBe("");
      const hover = chip.querySelector<HTMLElement>(".send-recipient")!.title;
      return [chip.textContent, address.classList.contains("sr-only") && hover];
    });
    expect(chips).toEqual([
      ["other.eth0x33333333…33333333", `0x${"3".repeat(40)}`],
      ["0x44444444…44444444", false],
      ["Mira.eth0x55555555…55555555", `0x${"5".repeat(40)}`],
      [`${RECIPIENT.slice(0, 10)}…${RECIPIENT.slice(-8)}`, false],
    ]);
  });

  it("brings a recent recipient into view on keyboard focus, never on a press", async () => {
    localStorage.setItem("xochi.swap.recentRecipients", JSON.stringify(["other.eth", RECIPIENT]));
    const shown: unknown[] = [];
    vi.stubGlobal("fetch", apiStub({}));
    await openSend({ tokenBalance: 10_000_000n });
    const recent = within(sendForm().getByRole("region", { name: "Recent recipients" }));
    const chip = recent.getByRole("button", { name: /^0x/ });
    expect(chip.textContent).toBe(`${RECIPIENT.slice(0, 10)}…${RECIPIENT.slice(-8)}`);
    chip.scrollIntoView = (options) => shown.push(options);
    let keyboard = false;
    const matches = chip.matches.bind(chip);
    chip.matches = ((selector: string) =>
      selector === ":focus-visible" ? keyboard : matches(selector)) as typeof chip.matches;
    fireEvent.focus(chip);
    expect(shown).toEqual([]);
    keyboard = true;
    fireEvent.focus(chip);
    expect(shown).toEqual([{ block: "nearest", inline: "nearest" }]);
  });

  it("reviews the exact transfer and sends only on approval", async () => {
    const calls = stubWallet({ eth_sendTransaction: TX_HASH });
    harnessReceipts.set(TX_HASH, "success");
    await openSend({ tokenBalance: 10_000_000n });
    await fillAddressForm("1.234567", RECIPIENT);
    payFrom("Ethereum");
    await sendForm().findByText("Public", {}, WAIT);
    fireEvent.click(sendForm().getByRole("button", { name: "Send" }));

    const review = screen.getByRole("region", { name: "Review send" });
    expect(within(review).getByText("1.234567")).toBeTruthy();
    expect(within(review).getByRole("img", { name: "USDC on Ethereum" })).toBeTruthy();
    // One line by default; the full address is one tap away and always spoken.
    const shown = `${RECIPIENT.slice(0, 10)}…${RECIPIENT.slice(-8)}`;
    const recipient = within(review).getByRole("button", { name: /^Recipient 0x/ });
    expect(recipient.textContent?.toLowerCase()).toBe(shown.toLowerCase());
    expect(recipient.getAttribute("aria-label")).toContain(getAddress(RECIPIENT));
    fireEvent.click(recipient);
    expect(within(review).getByText(getAddress(RECIPIENT))).toBeTruthy();
    expect(within(review).queryByText("Stealth · One-time destination")).toBeNull();
    // Reviewing is not approving: the wallet has been asked for nothing.
    expect(prompts(calls)).toEqual([]);
    expect(readRecentRecipients()).toEqual([]);

    fireEvent.click(within(review).getByRole("button", { name: "Confirm in wallet" }));

    const sent = await screen.findByRole("region", { name: "Send submitted" }, WAIT);
    expect(
      within(sent)
        .getByRole("link", { name: /View transaction/ })
        .getAttribute("href"),
    ).toContain(TX_HASH);
    // SendForm remembers the recipient in a passive effect after the "sent"
    // render commits, so the region can be on screen before it has run.
    await waitFor(() => expect(readRecentRecipients()).toContain(RECIPIENT), WAIT);
    await within(sent).findByRole("heading", { name: "Sent" }, WAIT);

    // Exactly one transaction, and it is the reviewed transfer.
    const txs = calls.filter((c) => c.method === "eth_sendTransaction");
    expect(txs).toHaveLength(1);
    const [tx] = txs[0].params as { to: string; data: `0x${string}`; from: string }[];
    expect(getAddress(tx.to)).toBe(getAddress(USDC_L1.address));
    expect(getAddress(tx.from)).toBe(getAddress(TEST_ACCOUNT));
    const call = decodeFunctionData({ abi: erc20Abi, data: tx.data });
    expect(call.functionName).toBe("transfer");
    expect(call.args).toEqual([getAddress(RECIPIENT), 1_234_567n]);

    // Logged for Activity with the public hash.
    const [stored] = listLocalSends(TEST_ACCOUNT);
    expect(stored).toMatchObject({ id: TX_HASH, status: "completed" });
    expect(stored.data).toMatchObject({ amount: "1234567", symbol: "USDC", chainId: 1 });
    fireEvent.click(topTab("Activity"));
    showHistory();
    const panel = screen.getByRole("tabpanel", { name: /^Activity/ });
    const row = await waitFor(() => {
      const found = panel.querySelector<HTMLElement>("button.activity-line");
      if (!found) throw new Error("activity row not rendered");
      return found;
    }, WAIT);
    expect(row.textContent).toContain("Done");
    // The line shortens the amount; the open row gives all of it.
    fireEvent.click(row);
    expect(within(panel).getByText(/1\.234567 USDC/)).toBeTruthy();
  });

  it("asks the host page's wallet the same way", async () => {
    const calls = stubWallet({ eth_sendTransaction: TX_HASH });
    harnessReceipts.set(TX_HASH, "success");
    await openSend({ tokenBalance: 10_000_000n, hostWallet: true });
    await fillAddressForm("1", RECIPIENT);
    payFrom("Ethereum");
    await sendForm().findByText("Public", {}, WAIT);
    fireEvent.click(sendForm().getByRole("button", { name: "Send" }));
    expect(prompts(calls)).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Confirm in wallet" }));
    await screen.findByRole("region", { name: "Send submitted" }, WAIT);
    expect(calls.filter((c) => c.method === "eth_sendTransaction")).toHaveLength(1);
  });

  it("blocks retry when the wallet response is unknown", async () => {
    const calls = stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    await fillAddressForm("2", RECIPIENT);
    payFrom("Ethereum");
    await sendForm().findByText("Public", {}, WAIT);
    fireEvent.click(sendForm().getByRole("button", { name: "Send" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm in wallet" }));
    const recovery = await screen.findByRole("region", { name: "Send status unknown" }, WAIT);
    expect(within(recovery).getByRole("alert").textContent).toMatch(
      /[Dd]on.t send again|Do not send again/,
    );
    expect(screen.queryByRole("button", { name: "Confirm in wallet" })).toBeNull();
    expect(calls.filter((c) => c.method === "eth_sendTransaction")).toHaveLength(1);
    expect(listLocalSends(TEST_ACCOUNT)).toEqual([]);
  });
});

describe("Receive", () => {
  it("opens Receive from a Stealth swap and keeps the address after reload", async () => {
    const calls = stubWallet({}, { "/api/capabilities": L1_STEALTH_CAPABILITIES });
    const { config } = await renderTrade(<Trade look={FULL_LOOK} />);
    const chooseStealth = async () => {
      await waitFor(() => expect(settlementOption(/^Stealth/).disabled).toBe(false), WAIT);
      fireEvent.click(settlementOption(/^Stealth/));
    };
    await chooseStealth();
    const amount = document.querySelector("#swap-pay-amount") as HTMLInputElement;
    fireEvent.change(amount, { target: { value: "5" } });
    const open = () => {
      if (candidateD()) {
        fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
        fireEvent.click(screen.getByRole("menuitem", { name: "Receive with Stealth" }));
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Receive with Stealth" }));
      }
    };
    open();
    await waitFor(
      () => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Receive" })),
      WAIT,
    );
    expect(topTab("Transfer").getAttribute("aria-selected")).toBe("true");
    const receive = () => within(screen.getByRole("region", { name: "Receive" }));
    expect(receive().getByRole("button", { name: "Connect wallet" })).toBeTruthy();
    fireEvent.click(topTab("Trade"));
    expect(settlementChosen(/^Stealth/)).toBe("true");
    expect(amount.value).toBe("5");
    open();
    await connect(config, { connector: config.connectors[0], chainId: 8453 });
    const setup = await receive().findByRole("button", { name: "Set up Stealth" }, WAIT);
    expect(prompts(calls)).toEqual([]);
    fireEvent.click(setup);
    const qr = await receive().findByRole("img", { name: "Stealth address QR code" }, WAIT);
    const address = receive().getByTitle(/^st:eth:/).title;
    if (candidateD()) {
      expect(receive().queryByRole("img", { name: "Wallet address QR code" })).toBeNull();
      const modes = receive().getByRole("radiogroup", { name: "Receive address" });
      expect(
        within(modes).getByRole("radio", { name: "Stealth" }).getAttribute("aria-checked"),
      ).toBe("true");
      const stealthMode = within(modes).getByRole("radio", { name: "Stealth" });
      stealthMode.focus();
      fireEvent.keyDown(stealthMode, { key: "ArrowRight" });
      expect(document.activeElement).toBe(within(modes).getByRole("radio", { name: "Public" }));
      expect(receive().getByRole("img", { name: "Wallet address QR code" })).toBeTruthy();
      expect(receive().queryByRole("img", { name: "Stealth address QR code" })).toBeNull();
      fireEvent.click(within(modes).getByRole("radio", { name: "Stealth" }));
    } else {
      expect(receive().getByRole("img", { name: "Wallet address QR code" })).toBeTruthy();
    }
    expect(prompts(calls)).toHaveLength(1);
    cleanup();
    await openSend({ walletChainId: 8453 });
    fireEvent.click(screen.getByRole("button", { name: "Receive" }));
    await receive().findByText(/^Safe to share\.$/, {}, WAIT);
    expect(receive().getByTitle(address)).toBeTruthy();
    expect(receive().getByRole("img", { name: "Stealth address QR code" }).innerHTML).toBe(
      qr.innerHTML,
    );
    expect(receive().getByRole("button", { name: "Copy full Stealth address" })).toBeTruthy();
    expect(receive().queryByRole("button", { name: "Set up Stealth" })).toBeNull();
    expect(prompts(calls)).toHaveLength(1);
  });

  it("keeps Receive open as the guest connects a wallet", async () => {
    stubWallet();
    const { config } = await renderTrade(<Trade look={FULL_LOOK} />);
    fireEvent.click(topTab("Transfer"));
    fireEvent.click(screen.getByRole("button", { name: "Receive" }));
    expect(await screen.findByText("Connect to receive with Stealth.", {}, WAIT)).toBeTruthy();

    await connect(config, { connector: config.connectors[0], chainId: 8453 });
    await screen.findByRole("img", { name: "Wallet address QR code" }, WAIT);
  });

  it("opens Receive from the iframe URL and offers setup after wallet connection", async () => {
    stubWallet();
    const previousUrl = window.location.href;
    window.history.replaceState({}, "", "/embed?initialTab=send&receive=1");
    try {
      const { config } = await renderTrade(<Trade look={FULL_LOOK} />);
      expect(await screen.findByText("Connect to receive with Stealth.", {}, WAIT)).toBeTruthy();

      await connect(config, { connector: config.connectors[0], chainId: 8453 });
      await screen.findByRole("button", { name: "Set up Stealth" }, WAIT);
    } finally {
      window.history.replaceState({}, "", previousUrl);
    }
  });

  it("copies a Stealth invitation with setup instructions", async () => {
    stubWallet();
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      await renderTrade(<Trade look={FULL_LOOK} />);
      fireEvent.click(topTab("Transfer"));
      fireEvent.click(screen.getByRole("button", { name: "Receive" }));
      vi.stubGlobal("location", new URL("https://widget.xochi.fi/embed?ref=PRIVATE"));
      fireEvent.click(screen.getByRole("button", { name: "Invite a friend" }));
      await screen.findByText("Invite copied", {}, WAIT);
      expect(writeText).toHaveBeenCalledWith(
        "To receive with Stealth, open https://xochi.fi/trade?tab=send&receive=1, connect your wallet and select Set up Stealth.",
      );
    } finally {
      vi.unstubAllGlobals();
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it.each([true, false])(
    "shows the setup prompt only for mobile MetaMask (hint %s)",
    async (hint) => {
      const config = makeTestConfig(0n, true);
      Object.assign(config.connectors[0], {
        firstPartyHost: () => true,
        mobileMetaMask: () => hint,
      });
      const rest = apiStub({});
      const gate = Promise.withResolvers<void>();
      let requests = 0;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof init?.body === "string" && JSON.parse(init.body).method === "eth_sign") {
          requests++;
          await gate.promise;
        }
        return rest(input, init);
      });
      await renderTrade(<Trade look={FULL_LOOK} />, { connected: true, config });
      fireEvent.click(topTab("Transfer"));
      fireEvent.click(screen.getByRole("button", { name: "Receive" }));
      const setup = await screen.findByRole<HTMLButtonElement>(
        "button",
        { name: "Set up Stealth" },
        WAIT,
      );
      const message = "Open MetaMask to review the request.";
      expect(screen.queryByText(message)).toBeNull();
      fireEvent.click(setup);
      await waitFor(() => expect(requests).toBe(1), WAIT);
      expect(setup.disabled).toBe(true);
      expect(!!screen.queryByText(message)).toBe(hint);
      fireEvent.click(setup);
      fireEvent.focus(window);
      gate.resolve();
      await screen.findByRole("img", { name: "Stealth address QR code" }, WAIT);
      expect(screen.queryByText(message)).toBeNull();
      expect(requests).toBe(1);
    },
  );

  it("opens without wallet prompts and initializes keys on request", async () => {
    let indexRequests = 0;
    sessionStorage.setItem(
      STORAGE_KEYS.walletSession,
      JSON.stringify({ token: "lookup-funds-session", wallet: TEST_ACCOUNT.toLowerCase() }),
    );
    const calls = stubWallet(
      {},
      {
        "/api/settlement": { body: { settlements: [{ status: "claimable" }] } },
        "/api/stealth/announcements": {
          answer: () => {
            indexRequests += 1;
            return { success: true, announcements: [], count: 0 };
          },
        },
      },
    );
    await openSend({ tokenBalance: 10_000_000n });
    fireEvent.click(screen.getByRole("button", { name: "Receive" }));
    const receive = screen.getByRole("region", { name: "Receive" });
    await within(receive).findByRole("img", { name: "Wallet address QR code" }, WAIT);
    expect(prompts(calls)).toEqual([]);
    const setup = within(receive).getByRole<HTMLButtonElement>("button", {
      name: "Set up Stealth",
    });
    await waitFor(() => expect(setup.disabled).toBe(false), WAIT);
    fireEvent.click(setup);
    await within(receive).findByRole("img", { name: "Stealth address QR code" }, WAIT);
    expect(prompts(calls)).toHaveLength(1);
    expect(indexRequests).toBe(0);
    fireEvent.click(await within(receive).findByRole("button", { name: "Make me findable" }, WAIT));
    expect(
      within(receive).getByText(
        "Links your wallet publicly to your Stealth address. Payments stay one-time.",
      ),
    ).toBeTruthy();
    expect(within(receive).getByRole("button", { name: "Confirm in wallet" })).toBeTruthy();
    fireEvent.click(topTab("Claims"));
    expect(screen.queryByRole("button", { name: "Register" })).toBeNull();
    // Candidate D mounts Claims on first visit, so wait for it there.
    fireEvent.click(await screen.findByRole("button", { name: "Review in Receive" }, WAIT));
    await screen.findByRole("region", { name: "Make me findable?" }, WAIT);
    expect(screen.getAllByRole("button", { name: "Confirm in wallet" })).toHaveLength(1);
    expect(screen.queryAllByRole("region", { name: "Stealth funds" })).toHaveLength(
      candidateD() ? 0 : 1,
    );

    fireEvent.click(topTab("Activity"));
    showHistory();
    fireEvent.click(
      await screen.findByRole("button", { name: /claimable.*Open Stealth funds/i }, WAIT),
    );
    expect(screen.queryByRole("button", { name: "Confirm in wallet" })).toBeNull();
    expect(indexRequests).toBe(0);
    if (candidateD()) {
      expect(topTab("Claims").getAttribute("aria-selected")).toBe("true");
      expect(screen.queryByRole("button", { name: "Make me findable" })).toBeNull();
    } else {
      fireEvent.click(await screen.findByRole("button", { name: "Make me findable" }, WAIT));
      expect(screen.getAllByRole("button", { name: "Confirm in wallet" })).toHaveLength(1);
    }

    const funds = within(screen.getByRole("region", { name: "Stealth funds" }));
    fireEvent.click(funds.getByRole("button", { name: "Scan" }));
    await funds.findByText("No stealth payments found", {}, WAIT);
    expect(indexRequests).toBe(5); // one per trusted chain: 1, 137, 4663, 8453, 42161
    expect(screen.queryAllByRole("button", { name: "Confirm in wallet" })).toHaveLength(
      candidateD() ? 0 : 1,
    );
    expect(prompts(calls)).toHaveLength(1);
  });
});

describe("send with Stealth to someone else", () => {
  const recipient = vectors[0];
  const META = `st:eth:0x${recipient.spending_pub.slice(2)}${recipient.viewing_pub.slice(2)}`;

  function wethCapabilities() {
    const body = L1_STEALTH_CAPABILITIES.body as {
      capabilities: { tokens: unknown[]; routes: unknown[] };
    };
    return {
      body: {
        ...body,
        capabilities: {
          ...body.capabilities,
          tokens: [
            ...body.capabilities.tokens,
            {
              symbol: "WETH",
              roles: ["origin", "destination"],
              decimals: 18,
              addresses: Object.fromEntries(
                ([1, 8453] as const).map((chainId) => [
                  chainId,
                  findTokenBySymbol(chainId, "WETH")!.address,
                ]),
              ),
            },
          ],
          routes: [
            ...body.capabilities.routes,
            {
              origin: { chain_id: 8453, token: "WETH" },
              destination: { kind: "chain", chain_id: 1, token: "WETH" },
              privacy_modes: ["stealth"],
            },
          ],
        },
      },
    };
  }

  async function openOther(
    asset: "USDC" | "WETH" = "USDC",
    signable = false,
    refusal = "no_liquidity",
    fields: Record<string, unknown> = {},
    usdcBalance = 10_000_000n,
  ) {
    const bodies: Record<string, unknown>[] = [];
    const calls = stubWallet(
      {},
      {
        ...(asset === "WETH" ? { "/api/capabilities": wethCapabilities() } : {}),
        "/api/intent/quote": {
          answer: (request) => {
            bodies.push(request as Record<string, unknown>);
            if (signable) {
              const r = request as Record<string, unknown>;
              const tag = r.recipient_tag;
              const payout = tag ? "4990000000000000000" : "4990000";
              return quoteWire({
                to_amount: payout,
                min_to_amount: payout,
                recipient_tag: tag,
                recipient_address: tag ? RECIPIENT : undefined,
                claim_info:
                  r.settlement_preference === "stealth"
                    ? { factory_address: SIMPLE_ACCOUNT_FACTORY, salt: 0 }
                    : undefined,
                settlement_options: [{ type: "stealth", available: true }],
                eip712: {
                  domain: { name: "Xochi", version: "3", chainId: r.from_chain_id },
                  types: XOCHI_TYPES,
                  primaryType: "XochiIntent",
                  message: {
                    wallet: r.wallet,
                    fromChainId: r.from_chain_id,
                    toChainId: r.to_chain_id,
                    fromToken: r.from_token,
                    toToken: r.to_token,
                    fromAmount: r.from_amount,
                    toAmount: payout,
                    recipient: tag ? RECIPIENT : r.wallet,
                    settlementPreference: r.settlement_preference,
                    deadline: Math.floor(Date.now() / 1000) + 300,
                  },
                },
              });
            }
            return quoteWire({
              can_solve: false,
              error: "No fill",
              error_category: refusal,
              ...(refusal === "amount_too_small" ? { minimum_amount_usd: 6 } : {}),
              ...fields,
            });
          },
        },
      },
    );
    await openSend({
      tokenBalance: asset === "WETH" ? 10n ** 19n : usdcBalance,
      walletChainId: 8453,
    });
    const panel = sendForm();
    return { bodies, calls, panel };
  }

  /** A failed private send in Activity, and its "Try again". */
  async function tryAgain(mode: "Stealth" | "Shielded", label: string, retryInput?: string) {
    upsertLocalSwap(TEST_ACCOUNT, {
      id: "retry-fixture",
      type: "swap",
      timestamp: Date.now(),
      status: "failed",
      intentStatus: "failed",
      data: {
        fromChainId: 8453,
        toChainId: 1,
        fromToken: findTokenBySymbol(8453, "USDC")!.address,
        toToken: findTokenBySymbol(1, mode === "Shielded" ? "DAI" : "USDC")!.address,
        fromAmount: "5000000",
        toAmount: null,
        tier: "",
        feeRate: 0,
        txHash: TX_HASH,
        receivingTxHash: null,
        isCrossChain: true,
        substatus: "not_executed",
        settlementType: mode === "Stealth" ? "stealth" : "public",
        sendRecipientDisplay: { mode, label, retryInput },
      },
    });
    await openOther("USDC", true);
    fireEvent.click(topTab("Activity"));
    showHistory();
    await waitFor(
      () => expect(document.querySelector("button.activity-line")).not.toBeNull(),
      WAIT,
    );
    fireEvent.click(document.querySelector("button.activity-line")!);
    expect(screen.getByText(`To ${label}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  }

  it("refuses a malformed meta-address with its reason and reviews nothing", async () => {
    const { calls, panel } = await openOther();
    await fillAddressForm("5", META.slice(0, -2));
    const field = panel.getByLabelText("To");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(panel.getByText("Invalid stealth meta-address")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Review send" })).toBeNull();
    expect(prompts(calls)).toEqual([]);
  });

  it.each([
    ["USDC", "5.123456", "5123456"],
    ["WETH", "0.123456789012345678", "123456789012345678"],
  ] as const)("quotes Stealth directly with the exact %s amount", async (asset, amount, atomic) => {
    const { bodies, calls, panel } = await openOther(asset);
    pickAsset(asset);
    await fillAddressForm(amount, META);
    expect(panel.getByText("Stealth")).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    expect(screen.queryByRole("region", { name: "Review send" })).toBeNull();
    expect(topTab("Transfer").getAttribute("aria-selected")).toBe("true");
    const card = screen.getByRole("region", { name: "Send quote" });
    await waitFor(
      () =>
        expect(
          within(card).getByLabelText<HTMLOutputElement>(candidateD() ? "From" : "Pay").value,
        ).toBe(amount),
      WAIT,
    );
    const note = within(card).getByRole("region", { name: "Stealth recipient" });
    expect(within(note).getByTitle(META)).toBeTruthy();
    // Candidate D says the mode and the route on one line ("Stealth · Base to Ethereum").
    expect(
      within(note).getByText(candidateD() ? /Base to Ethereum/ : "· Base to Ethereum"),
    ).toBeTruthy();
    // What the mode hides: on the card, or behind Candidate D's (i) (a portaled tip).
    if (candidateD()) fireEvent.click(within(note).getByRole("button", { name: "About Stealth" }));
    const limits = candidateD() ? screen : within(note);
    expect(limits.getByText(/Xochi can still link them/)).toBeTruthy();
    expect(
      (candidateD() ? screen : within(card)).getAllByText(
        /Funding, amount and timing stay visible/,
      ),
    ).toHaveLength(1);

    await waitFor(
      () => expect(bodies.some((b) => b.settlement_preference === "stealth")).toBe(true),
      WAIT,
    );
    for (const body of bodies) {
      expect(body.settlement_preference).toBe("stealth");
      expect(body.from_amount).toBe(atomic);
      expect(body.stealth_meta_address).toEqual({
        spending_pub_key: recipient.spending_pub,
        viewing_pub_key: recipient.viewing_pub,
        chain_id: 1,
      });
    }
    // Nothing was signed on the way: no key setup, no quote signature yet.
    expect(prompts(calls)).toEqual([]);
  });

  it.each([
    ["published.gwei", "Stealth"],
    ["mira.zk.money", "Shielded"],
  ])("uses Send wording through confirmation for %s", async (recipient, mode) => {
    const { panel, calls } = await openOther("USDC", true);
    await fillAddressForm("5", recipient);
    if (mode === "Stealth") {
      expect(panel.getByText("Public", { exact: true })).toBeTruthy();
      fireEvent.click(panel.getByRole("button", { name: "Send with Stealth" }));
      expect(panel.queryByRole("button", { name: "Send publicly instead" })).toBeNull();
    }
    expect(panel.getByText(mode).closest('[aria-live="polite"]')).toBeTruthy();
    // Shielded always arrives there; its one line says the deposit is seen.
    expect(panel.queryAllByText("Arrives on Ethereum")).toHaveLength(mode === "Stealth" ? 1 : 0);
    expect(panel.getByText(mode).parentElement?.textContent).toBe(
      mode === "Stealth"
        ? "Stealth Recipient hidden, amount visible"
        : "Shielded Recipient hidden, entry visible",
    );
    expect(panel.queryByLabelText("Destination network")).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const card = within(screen.getByRole("region", { name: "Send quote" }));
    fireEvent.click(await card.findByRole("button", { name: `Send 5 USDC with ${mode}` }, WAIT));
    const modal = await screen.findByRole("dialog", { name: "Review send" }, WAIT);
    expect(within(modal).getByRole("button", { name: `Confirm ${mode} send` })).toBeTruthy();
    expect(
      within(modal).getByText(
        mode === "Stealth"
          ? "Only the recipient can claim it."
          : "Amounts and participants hidden inside zk.money.",
      ),
    ).toBeTruthy();
    expect(within(modal).queryByText(/only the connected wallet controls/)).toBeNull();
    expect(prompts(calls)).toEqual([]);

    fireEvent.click(within(modal).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to Send" }));
    fireEvent.click(topTab("Trade"));
    fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "5" } });

    fireEvent.click(await screen.findByRole("button", { name: "Bridge USDC" }, WAIT));
    const swapModal = await screen.findByRole("dialog", { name: "Review swap" }, WAIT);
    expect(within(swapModal).getByRole("button", { name: "Confirm swap" })).toBeTruthy();
    expect(within(swapModal).queryByText(/controlled by published\.gwei/)).toBeNull();
  });

  it.each([
    ["Stealth", "published.gwei", "published.gwei"],
    ["Shielded", "@mira", "mira.zk.money"],
    ["Stealth", "st:eth:0x0354…8912", undefined],
  ] as const)("retries a recorded %s send to %s from Send", async (mode, label, retryInput) => {
    await tryAgain(mode, label, retryInput);
    if (retryInput) {
      const card = within(await screen.findByRole("region", { name: "Send quote" }, WAIT));
      expect(
        await card.findByRole("button", { name: `Send 5 USDC with ${mode}` }, WAIT),
      ).toBeTruthy();
      expect(await card.findByText(retryInput, { exact: true }, WAIT)).toBeTruthy();
    } else {
      const form = sendForm();
      expect(form.getByText("Paste the recipient again.")).toBeTruthy();
      expect(form.getByLabelText("To")).toHaveProperty("value", "");
      expect(form.getByLabelText("Amount")).toHaveProperty("value", "5");
      expect(form.getByText("Stealth", { exact: true })).toBeTruthy();
    }
  });

  it("names the Stealth address, never the public one, once Stealth is chosen", async () => {
    const { panel } = await openOther();
    await fillAddressForm("5", "published.gwei");
    const field = () => document.querySelector(".send-to")!;
    const short = checkedAddress(RECIPIENT);
    expect(field().textContent).toContain(short);
    fireEvent.click(panel.getByRole("button", { name: "Send with Stealth" }));
    expect(field().textContent).toContain(checkedAddress(META));
    expect(screen.getByRole("form", { name: "Send" }).textContent).not.toContain(short);
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const payee = await screen.findByRole("region", { name: "Stealth recipient" }, WAIT);
    expect(payee.textContent).toContain(checkedAddress(META));
    expect(payee.textContent).not.toContain(short);
  });

  it("shows no mode or arrival when it refuses a retried Stealth send", async () => {
    await tryAgain("Stealth", "sealed.eth", "sealed.eth");
    const form = sendForm();
    expect(await form.findByText("Can't pay this address.", {}, WAIT)).toBeTruthy();
    expect(form.queryByText("Stealth", { exact: true })).toBeNull();
    expect(form.queryByText(/^Arrives on/)).toBeNull();
    expect(form.queryByRole("combobox", { name: "Destination network" })).toBeNull();
  });

  it.each(["Stealth", "Shielded"] as const)(
    "says once that a retried %s send's recipient can't take it",
    async (mode) => {
      await tryAgain(mode, "moves.eth", "moves.eth");
      const form = sendForm();
      const said = `This recipient can't receive with ${mode}`;
      expect(await form.findByText(said, {}, WAIT)).toBeTruthy();
      expect(form.queryByText(/route\. Try another token/)).toBeNull();
      expect(form.queryByText(/can't receive Stealth yet/i)).toBeNull();
      expect(form.getByRole("button", { name: "Invite a friend" })).toBeTruthy();
      expect(form.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    },
  );

  it("closes the token picker when a retried send opens its quote", async () => {
    let answer = () => {};
    slowLookup.answer = new Promise((resolve) => (answer = resolve));
    try {
      await tryAgain("Stealth", "published.gwei", "published.gwei");
      await screen.findByRole("form", { name: "Send" }, WAIT);
      fireEvent.click(tokenTrigger("USDC", "Base"));
      expect(screen.getByRole("dialog", { name: tokenDialogName() })).toBeTruthy();
    } finally {
      answer();
      slowLookup.answer = undefined;
    }
    await screen.findByRole("region", { name: "Send quote" }, WAIT);
    expect(screen.queryByRole("dialog", { name: tokenDialogName() })).toBeNull();
  });

  it("locks settlement and the payee in the quote and preserves the Send draft", async () => {
    const { panel } = await openOther();
    await fillAddressForm("5", META);
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const card = screen.getByRole("region", { name: "Send quote" });
    await within(card).findByRole("region", { name: "Stealth recipient" }, WAIT);
    expect(within(card).queryByRole("group", { name: "Settlement privacy" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Pay me instead" })).toBeNull();
    expect(within(card).queryByRole("button", { name: /change network|change token/i })).toBeNull();

    // A step of Send: the way back stands where the switch did.
    expect(screen.queryByRole("group", { name: "Send or receive" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Send" }));
    const choice = within(screen.getByRole("group", { name: "Send or receive" }));
    expect(choice.getByRole("button", { name: "Send", pressed: true })).toBeTruthy();
    expect(choice.getByRole("button", { name: "Receive", pressed: false })).toBeTruthy();
    expect(panel.getByLabelText<HTMLInputElement>("To").value).toBe(META);
    expect(panel.getByLabelText<HTMLInputElement>("Amount").value).toBe("5");
    expect(panel.getByText("Stealth")).toBeTruthy();
  });

  it("hands a Shielded payout to the quote with the zk.money tag locked", async () => {
    const { bodies, panel } = await openOther();
    await fillAddressForm("5", "mira.zk.money");
    expect(panel.getByText("Shielded")).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Send" }));

    const card = screen.getByRole("region", { name: "Send quote" });
    const payee = within(card).getByRole("region", { name: "Shielded recipient" });
    await within(payee).findByText(
      candidateD() ? /Base to Ethereum/ : "· Base to Ethereum",
      {},
      WAIT,
    );
    expect(within(card).queryByLabelText("zk.money @tag or link")).toBeNull();
    expect(within(card).queryByRole("link", { name: /Create account/ })).toBeNull();
    expect(within(card).getByText(candidateD() ? "zk.money" : "DAI on zk.money")).toBeTruthy();
    expect(within(card).queryByRole("group", { name: "Settlement privacy" })).toBeNull();
    await waitFor(() => expect(bodies.length).toBeGreaterThan(0), WAIT);
    for (const body of bodies) {
      expect(body.recipient_tag).toBe("mira");
      expect(body).not.toHaveProperty("stealth_meta_address");
    }
  });

  // Transfer's quote has no tag field to say it under, so the message is whole here.
  it.each([
    ["tag_unresolved", "@mira not found. Check the spelling."],
    ["tag_resolution_unavailable", "Can't look up @mira. Try again."],
  ])("says in full on the quote what became of its tag: %s", async (category, words) => {
    const { panel } = await openOther("USDC", false, category);
    await fillAddressForm("5", "mira.zk.money");
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const card = screen.getByRole("region", { name: "Send quote" });
    await waitFor(() => expect(card.querySelector(".error-title")?.textContent).toBe(words), WAIT);
    if (!candidateD()) expect(card.querySelector(".send-recipient")).toBeNull();
    const retry = within(card).queryAllByRole("button", { name: "Retry lookup" });
    expect(retry).toHaveLength(category === "tag_unresolved" ? 0 : 1);
  });

  it("shows the widget's own wallet once on the quote page, above the tabs before it", async () => {
    const { panel } = await openOther();
    const chip = () => document.querySelectorAll(".account-chip").length;
    expect(chip()).toBe(1);
    await fillAddressForm("5", META);
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const card = screen.getByRole("region", { name: "Send quote" });
    await within(card).findByRole("region", { name: "Stealth recipient" }, WAIT);
    expect(chip()).toBe(candidateD() ? 0 : 1);
    if (candidateD())
      expect(card.querySelectorAll(".trade-card--own-wallet .cd-wallet-group")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Back to Send" }));
    expect(chip()).toBe(1);
  });

  it("never says the site sets an amount the user typed", async () => {
    const { panel } = await openOther("USDC", false, "amount_too_small");
    await fillAddressForm("5", META);
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const card = screen.getByRole("region", { name: "Send quote" });
    await waitFor(() => expect(card.querySelector(".decline-guidance")).not.toBeNull(), WAIT);
    expect(card.querySelector(".decline-guidance")?.textContent).toBe(
      "Amount too small for this route.",
    );
  });

  it("keeps the solver floor on Transfer even above a retry limit", async () => {
    const { panel } = await openOther("USDC", false, "amount_too_small", {
      minimum_amount_usd: 190,
      min_fillable_usd: 2.84,
      max_order_usd: 100,
    });
    await fillAddressForm("5", META);
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const card = within(screen.getByRole("region", { name: "Send quote" }));
    await card.findByText("Live minimum: about $2.84.", {}, WAIT);
    expect(card.queryByRole("button", { name: /^Increase/ })).toBeNull();
  });

  it.each([
    [{ leg: "destination", max_to_amount: "4900000000000000000000" }, true],
    [{ leg: "destination", max_order_usd: 4900 }, true],
    [{ leg: "origin", max_order_usd: 1000 }, false],
  ])("names the cap of a send to a tag over it: %j", async (fields, atCap) => {
    const { panel } = await openOther("USDC", false, "amount_too_large", fields, 10n ** 12n);
    await fillAddressForm("5000", "mira.zk.money");
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const card = screen.getByRole("region", { name: "Send quote" });
    await waitFor(() => expect(card.querySelector(".error-title")).not.toBeNull(), WAIT);
    expect(
      [".error-title", ".error-suggestion"].map((part) => card.querySelector(part)?.textContent),
    ).toEqual(
      atCap
        ? ["Maximum 4,900 DAI per send.", undefined]
        : ["Amount too large for this route.", "Try a smaller amount."],
    );
    expect(
      within(card).queryByRole("button", { name: /smaller amount|most this route/ }),
    ).toBeNull();
  });

  it("keeps the privacy line on a Shielded quote", async () => {
    const { panel } = await openOther("USDC", true);
    await fillAddressForm("5", "mira.zk.money");
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const card = screen.getByRole("region", { name: "Send quote" });
    await waitFor(() => expect(card.querySelector(".quote-details")).not.toBeNull(), WAIT);
    if (candidateD()) {
      expect(card.querySelector(".quote-details")?.textContent).toContain(
        "Amounts and participants hidden inside zk.money.",
      );
    } else {
      expect(
        within(card).getByText("Amounts and participants hidden inside zk.money."),
      ).toBeTruthy();
      expect(within(card).getByText("Deposit is public on Ethereum.")).toBeTruthy();
      expect(card.querySelector(".quote-details")?.textContent).not.toContain(
        "Entry visible on Ethereum.",
      );
      expect(card.querySelector(".send-recipient small")).toBeNull();
      expect(card.querySelector("button")?.textContent).toBe("Report a bug");
    }
  });
});

describe("send to a payment app", () => {
  // In Candidate D, Cash out is Ramp's own choice (cashOutTab); the memory
  // port serves the recorded quote for the configured Peer environment.
  it("offers only live-proven rails, and states the payout facts beside the hold", async () => {
    const calls = stubWallet();
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    await renderTrade(
      <OfframpPortContext value={port}>
        <Trade look={FULL_LOOK} />
      </OfframpPortContext>,
      { connected: true },
    );
    const mode = cashOutTab();
    fireEvent.click(mode);
    const panel = document.getElementById(mode.getAttribute("aria-controls")!)!;
    expect(panel.hasAttribute("hidden")).toBe(false);
    expect(within(panel).queryAllByRole("radio")).toHaveLength(0);

    fireEvent.change(within(panel).getByLabelText("USDC to cash out"), {
      target: { value: "25" },
    });
    const picker = await openRampPicker("Payout app");
    expandUnavailableApps(picker);
    await within(picker).findByRole("button", { name: /Wise/ }, WAIT);
    // The one live app is preselected (its estimate is a read; nothing is signed).
    await waitFor(() =>
      expect(within(picker).getAllByRole("button", { pressed: true })).toHaveLength(1),
    );
    const wise = within(picker).getByRole("button", { name: /Wise/ });
    expect(wise.textContent).toContain("Wise");
    expect(
      wise.querySelector<HTMLElement>(".ramp-tile__logo")?.style.getPropertyValue("--rail-logo"),
    ).toMatch(/wise/);
    const details = within(picker).getByText("Not available yet").closest("details")!;
    expect(within(details).getByRole("img", { name: /Venmo/, hidden: true })).toBeTruthy();
    fireEvent.click(within(picker).getByRole("button", { name: /Wise/ }));
    fireEvent.click(await within(panel).findByRole("button", { name: "Terms" }, WAIT));
    const facts = within(panel).getByRole("dialog", { name: "Terms" }).textContent;
    expect(facts).toMatch(/your own account/i);
    expect(facts).toMatch(/Rates can change/);
    expect(prompts(calls)).toEqual([]);
    expect(port.signed).toEqual([]);
  });
});

describe("recipient input", () => {
  it("defaults to Public for a name with a published private address", async () => {
    const calls = stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    await fillAddressForm("3", "published.gwei");
    const panel = sendForm();
    expect(panel.getByText("Public", { exact: true })).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Send with Stealth" }));
    expect(panel.getByText("Stealth", { exact: true })).toBeTruthy();
    await fillAddressForm("3", RECIPIENT);
    await fillAddressForm("3", "published.gwei");
    expect(panel.getByText("Public", { exact: true })).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Send" }));
    const review = within(screen.getByRole("region", { name: "Review send" }));
    expect(review.getByText("Public")).toBeTruthy();
    expect(review.getAllByTitle(RECIPIENT).length).toBeGreaterThan(0);
    expect(prompts(calls)).toEqual([]);
  });

  it("defaults a pasted registry address to Public", async () => {
    stubWallet();
    await openSend({ tokenBalance: 10_000_000n });
    await fillAddressForm("3", REGISTERED_RECIPIENT);
    const panel = sendForm();
    expect(panel.getByText("Public", { exact: true })).toBeTruthy();
    expect(panel.getByRole("button", { name: "Send with Stealth" })).toBeTruthy();
  });

  it("omits Stealth guidance and actions in an address-only embed", async () => {
    const calls = stubWallet();
    await openSend({ tokenBalance: 10_000_000n, only: "address" });
    const panel = sendForm();
    await fillAddressForm("3", REGISTERED_RECIPIENT);
    expect(panel.getByText("Public", { exact: true })).toBeTruthy();
    expect(panel.queryByRole("button", { name: "Send with Stealth" })).toBeNull();
    expect(prompts(calls)).toEqual([]);
  });

  it("keeps a registry recipient in Stealth in a Stealth-only embed", async () => {
    const calls = stubWallet();
    await openSend({ tokenBalance: 10_000_000n, only: "stealth" });
    await fillAddressForm("3", "published.gwei");
    const panel = sendForm();
    expect(panel.getByText("Stealth", { exact: true })).toBeTruthy();
    expect(
      panel.queryByRole("button", { name: /Send publicly instead|Send with Stealth/ }),
    ).toBeNull();
    expect(prompts(calls)).toEqual([]);
  });

  it("keeps the amount when the recipient is replaced by paste", async () => {
    stubWallet();
    await openSend();
    await fillAddressForm("3", RECIPIENT);
    const to = sendForm().getByLabelText("To");
    fireEvent.paste(to, { clipboardData: { getData: () => "st:eth:0x1234" } });
    expect(to).toHaveProperty("value", "st:eth:0x1234");
    expect(sendForm().getByLabelText("Amount")).toHaveProperty("value", "3");
  });
});
