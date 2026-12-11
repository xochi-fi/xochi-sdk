// @vitest-environment jsdom

/**
 * Candidate D's token picker (`TokenPicker.tsx`) on its own:
 *   - one row per symbol, matched by symbol, name or contract address, the
 *     pickable ones first; networks matched by name or chain ID;
 *   - a focus-trapped dialog named "Select Token, From" with the search
 *     focused; the rows a listbox that arrows, Home and End move through
 *     (ArrowDown from the search to the first row);
 *   - a symbol on one network picked at once, on several the network step
 *     ("Select Network", "Name or chain ID"), Back and Escape stepping back;
 *   - Popular chips pick in one tap;
 *   - a row the pair can't take says why and can't be picked;
 *   - on the receive side the send token's own deployment offers Transfer;
 *   - the network-only picker (a fixed token, zk.money) emits chain choices.
 * In the swap card and the classic gate: TokenSelector's tests and
 * candidateDPicker.test.tsx.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CANTON_MAINNET_CHAIN_ID, type SelectableChainId } from "@xochi/client";
import { findTokenBySymbol } from "../pages/trade/config.js";
import type { PairAvailability } from "../lib/pairAvailability.js";
import type { Token } from "../types/intent.js";
import {
  networkMatches,
  rankByHoldings,
  symbolRows,
  TokenPicker,
  type TokenPickerProps,
} from "./TokenPicker.js";
import { CANTON_RECEIVE_ROUTE } from "../constants.js";

afterEach(cleanup);

const token = (chainId: SelectableChainId, symbol: string): Token => {
  const found = findTokenBySymbol(chainId, symbol);
  if (!found) throw new Error(`${symbol} not on ${chainId}`);
  return found;
};

const BASE = 8453 as SelectableChainId;
const ARBITRUM = 42161 as SelectableChainId;
const ETHEREUM = 1 as SelectableChainId;
const CHAINS = [ETHEREUM, BASE, ARBITRUM] as const;
const TOKENS = new Map<SelectableChainId, readonly Token[]>([
  [ETHEREUM, [token(1, "USDC"), token(1, "USDT"), token(1, "DAI")]],
  [BASE, [token(8453, "USDC")]],
  [ARBITRUM, [token(42161, "USDC"), token(42161, "USDT")]],
]);
const available = (): PairAvailability => ({ state: "available" });

const props = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
  open: true,
  onClose: vi.fn(),
  onSelect: vi.fn(),
  chainIds: CHAINS,
  tokensByChain: TOKENS,
  classify: available,
  side: "From",
  selectedToken: token(8453, "USDC"),
  ...over,
});

/** A wallet holding `balances` (by "chainId-SYMBOL"), unpriced. */
const walletWith = (
  balances: Record<string, bigint>,
  livePrices: Record<string, { price: number; updatedAt: number }> = {},
) => ({
  readBalanceOf: (chainId: number, address: string) => {
    for (const [key, balance] of Object.entries(balances)) {
      const [chain, symbol] = key.split("-");
      const held = token(Number(chain) as SelectableChainId, symbol ?? "");
      if (held.chainId === chainId && held.address.toLowerCase() === address.toLowerCase())
        return balance;
    }
    return null;
  },
  livePrices,
  isLoading: false,
  isError: false,
});

const options = (): HTMLElement[] => within(screen.getByRole("listbox")).getAllByRole("option");
const search = (): HTMLInputElement => screen.getByRole("textbox") as HTMLInputElement;

describe("symbolRows and networkMatches", () => {
  it("groups by symbol in network order, matching symbol, name or address", () => {
    const rows = symbolRows(CHAINS, TOKENS, available, "");
    expect(rows.map((row) => [row.symbol, row.deployments.map((d) => d.token.chainId)])).toEqual([
      ["USDC", [1, 8453, 42161]],
      ["USDT", [1, 42161]],
      ["DAI", [1]],
    ]);
    expect(symbolRows(CHAINS, TOKENS, available, "tether").map((row) => row.symbol)).toEqual([
      "USDT",
    ]);
    const baseUsdc = token(8453, "USDC").address.toLowerCase();
    expect(
      symbolRows(CHAINS, TOKENS, available, baseUsdc.slice(2, 12)).map((row) => [
        row.symbol,
        row.deployments.map((d) => d.token.chainId),
      ]),
    ).toEqual([["USDC", [8453]]]);
  });

  it("puts a symbol nothing can take after the pickable ones", () => {
    const classify = (t: Token): PairAvailability =>
      t.symbol === "USDC" ? { state: "unsupported", reason: "No route" } : { state: "available" };
    const rows = symbolRows(CHAINS, TOKENS, classify, "");
    expect(rows.map((row) => row.symbol)).toEqual(["USDT", "DAI", "USDC"]);
  });

  it("matches a network by name, short name or chain ID", () => {
    expect(networkMatches(8453, "base")).toBe(true);
    expect(networkMatches(8453, "8453")).toBe(true);
    expect(networkMatches(42161, "84")).toBe(false);
    expect(networkMatches(42161, "arb")).toBe(true);
  });
});

describe("TokenPicker", () => {
  it("opens as a dialog named by step and side, focused on the search", () => {
    render(<TokenPicker {...props()} />);
    const dialog = screen.getByRole("dialog", { name: "Select Token, From" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(search());
    expect(search().placeholder).toBe("Symbol, name or address");
    expect(
      options().map((option) => option.querySelector(".cd-picker__symbol")?.textContent),
    ).toEqual(["USDC", "USDT", "DAI"]);
    // The networks a symbol is on, said in words beside the badges, the
    // chosen network first.
    expect(options()[0]?.getAttribute("aria-label")).toBe(
      "USDC, USD Coin, on Base, Ethereum, Arbitrum",
    );
  });

  it("moves through the rows with arrows, Home and End", () => {
    render(<TokenPicker {...props()} />);
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(options()[0]);
    fireEvent.keyDown(options()[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(options()[1]);
    fireEvent.keyDown(options()[1]!, { key: "End" });
    expect(document.activeElement).toBe(options()[2]);
    fireEvent.keyDown(options()[2]!, { key: "Home" });
    expect(document.activeElement).toBe(options()[0]);
    // One tab stop in the list: the active row.
    expect(options().map((option) => option.tabIndex)).toEqual([0, -1, -1]);
    // Up from the first row goes back to the search.
    fireEvent.keyDown(options()[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(search());
  });

  it("picks a symbol on one network at once", () => {
    const onSelect = vi.fn();
    render(<TokenPicker {...props({ onSelect })} />);
    const dai = options().find((option) => option.textContent?.includes("DAI"))!;
    dai.focus();
    fireEvent.keyDown(dai, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(token(1, "DAI"));
  });

  it("asks for the network of a symbol on several, and steps back", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(<TokenPicker {...props({ onSelect, onClose })} />);
    fireEvent.click(options()[0]!);
    expect(screen.getByRole("dialog", { name: "Select Network, From" })).toBeTruthy();
    expect(search().placeholder).toBe("Name or chain ID");
    expect(document.activeElement).toBe(search());
    expect(document.querySelector(".cd-picker__chosen")?.textContent).toContain(
      "Selected token: USDC",
    );
    expect(
      options().map((option) => option.querySelector(".cd-picker__symbol")?.textContent),
    ).toEqual(["Ethereum", "Base", "Arbitrum"]);
    // The current pick is the selected option.
    expect(options()[1]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.change(search(), { target: { value: "42161" } });
    expect(options()).toHaveLength(1);
    fireEvent.click(options()[0]!);
    expect(onSelect).toHaveBeenCalledWith(token(42161, "USDC"));
    cleanup();

    render(<TokenPicker {...props({ onSelect, onClose })} />);
    fireEvent.click(options()[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Back to tokens" }));
    expect(screen.getByRole("dialog", { name: "Select Token, From" })).toBeTruthy();
    fireEvent.click(options()[0]!);
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Select Token, From" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("picks from Popular in one tap", () => {
    const onSelect = vi.fn();
    render(<TokenPicker {...props({ onSelect })} />);
    const popular = screen.getByRole("group", { name: "Popular" });
    const chips = within(popular).getAllByRole("button");
    // The current network's deployment where it has one.
    expect(chips[0]?.getAttribute("aria-label")).toBe("USDC on Base");
    expect(chips[0]?.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(popular).getByRole("button", { name: "USDT on Ethereum" }));
    expect(onSelect).toHaveBeenCalledWith(token(1, "USDT"));
  });

  it("caps Popular at four contextual choices, keeps holdings first, stores nothing", () => {
    const expanded = new Map<SelectableChainId, readonly Token[]>([
      [
        ETHEREUM,
        ["USDC", "USDT", "DAI", "EURC", "ZCHF", "PYUSD"].map((symbol) => token(ETHEREUM, symbol)),
      ],
      [BASE, [token(BASE, "USDC")]],
      [ARBITRUM, [token(ARBITRUM, "USDC"), token(ARBITRUM, "USDT")]],
    ]);
    render(
      <TokenPicker
        {...props({
          tokensByChain: expanded,
          wallet: walletWith({ "1-USDT": 1_000_000n }),
        })}
      />,
    );
    const popular = screen.getByRole("group", { name: "Popular" });
    const chips = within(popular).getAllByRole("button");
    expect(chips).toHaveLength(4);
    expect(chips[0]?.getAttribute("aria-label")).toBe("USDT on Ethereum");
    // The full list keeps its holdings ranking: the held token leads it too.
    expect(options()[0]?.textContent).toMatch(/^USDT/);
    // Picking a token never writes the user's token history to storage.
    const before = window.localStorage.length;
    fireEvent.click(chips[1]!);
    expect(window.localStorage.length).toBe(before);
    expect(Object.keys(window.localStorage).some((key) => /recent/i.test(key))).toBe(false);
  });

  it("ranks a symbol picked earlier in this page into Popular, by symbol", () => {
    const expanded = new Map<SelectableChainId, readonly Token[]>([
      [ETHEREUM, ["USDC", "USDT", "DAI", "EURC", "ZCHF"].map((s) => token(ETHEREUM, s))],
    ]);
    const { unmount } = render(<TokenPicker {...props({ tokensByChain: expanded })} />);
    const before = within(screen.getByRole("group", { name: "Popular" }))
      .getAllByRole("button")
      .map((chip) => chip.getAttribute("aria-label"));
    expect(before).not.toContain("ZCHF on Ethereum");
    fireEvent.click(options().find((option) => option.textContent?.startsWith("ZCHF"))!);
    unmount();
    render(<TokenPicker {...props({ tokensByChain: expanded })} />);
    // Recency is kept per symbol (Popular ranks symbols), in memory only.
    expect(
      within(screen.getByRole("group", { name: "Popular" }))
        .getAllByRole("button")[0]
        ?.getAttribute("aria-label"),
    ).toBe("ZCHF on Ethereum");
  });

  it("says why a row can't be picked, and does not pick it", () => {
    const onSelect = vi.fn();
    const classify = (t: Token): PairAvailability =>
      t.symbol === "DAI"
        ? { state: "unsupported", reason: "DAI can't be received here." }
        : { state: "available" };
    render(<TokenPicker {...props({ onSelect, classify })} />);
    const dai = options().find((option) => option.textContent?.startsWith("DAI"));
    expect(dai).toBeDefined();
    if (!dai) return;
    expect(dai.getAttribute("aria-disabled")).toBe("true");
    expect(dai.textContent).toContain("DAI can't be received here.");
    fireEvent.click(dai);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("offers Transfer on the send token's own deployment, on the receive side", () => {
    const onSelect = vi.fn();
    const onTransfer = vi.fn();
    const from = token(8453, "USDC");
    const classify = (t: Token): PairAvailability =>
      t.chainId === BASE ? { state: "unsupported", reason: "No route." } : { state: "available" };
    render(
      <TokenPicker
        {...props({
          side: "To",
          onSelect,
          classify,
          selectedToken: token(42161, "USDC"),
          transfer: { token: from, onTransfer },
        })}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Select Token, To" })).toBeTruthy();
    fireEvent.click(options()[0]!);
    const base = options().find((option) => option.textContent?.includes("Base"))!;
    expect(base.textContent).toContain("Transfer possible");
    expect(base.getAttribute("aria-disabled")).toBeNull();
    expect(base.querySelector("svg")).not.toBeNull();
    fireEvent.click(base);
    expect(onTransfer).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("changes only the network when opened for it, zk.money included", () => {
    const onChainSelect = vi.fn();
    render(
      <TokenPicker
        {...props({
          mode: "chain",
          side: "To",
          onChainSelect,
          zkMoney: { selected: false },
          chainBlockedReason: (chainId) => (chainId === ETHEREUM ? "Not from here." : null),
        })}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Select Network, To" })).toBeTruthy();
    expect(
      options().map((option) => option.querySelector(".cd-picker__symbol")?.textContent),
    ).toEqual(["zk.money", "Ethereum", "Base", "Arbitrum"]);
    const ethereum = options()[1]!;
    expect(ethereum.getAttribute("aria-disabled")).toBe("true");
    expect(ethereum.textContent).toContain("Not from here.");
    fireEvent.click(ethereum);
    expect(onChainSelect).not.toHaveBeenCalled();
    fireEvent.click(options()[0]!);
    expect(onChainSelect).toHaveBeenCalledWith({ kind: "zk.money" });
    fireEvent.click(options()[3]!);
    expect(onChainSelect).toHaveBeenLastCalledWith({ kind: "chain", chainId: ARBITRUM });
    // Back closes: there is no token step to return to.
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("shows the wallet's balance on a row and on each network", () => {
    const wallet = {
      readBalanceOf: (chainId: number, address: string) =>
        address.toLowerCase() === token(8453, "USDC").address.toLowerCase() && chainId === 8453
          ? 12_500_000n
          : null,
      livePrices: {},
      isLoading: false,
      isError: false,
    };
    render(<TokenPicker {...props({ wallet })} />);
    expect(options()[0]?.textContent).toContain("Balance 12.50 USDC");
    fireEvent.click(options()[0]!);
    const base = options().find((option) => option.textContent?.includes("Base"))!;
    expect(base.textContent).toContain("Balance 12.50 USDC");
  });

  it("renders nothing while closed", () => {
    render(<TokenPicker {...props({ open: false })} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ranks the held symbols first, most valuable first, like classic's heldFirst", () => {
    // Priced, so value orders them; an unpriced holding would follow.
    const wallet = walletWith(
      { [`${ARBITRUM}-USDT`]: 5_000_000n, [`${ETHEREUM}-DAI`]: 9n * 10n ** 18n },
      { USDT: { price: 1, updatedAt: 0 }, DAI: { price: 1, updatedAt: 0 } },
    );
    const ranked = rankByHoldings(symbolRows(CHAINS, TOKENS, available, ""), wallet);
    expect(ranked.map((row) => row.symbol)).toEqual(["DAI", "USDT", "USDC"]);
    // Inside a row, the held network leads.
    expect(ranked[1]?.deployments.map(({ token }) => token.chainId)).toEqual([ARBITRUM, ETHEREUM]);
  });

  it("opens the list's tab stop on the chosen option", () => {
    render(<TokenPicker {...props({ selectedToken: token(42161, "USDT") })} />);
    expect(options().map((option) => option.tabIndex)).toEqual([-1, 0, -1]);
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(options()[1]);
  });

  it("hides Popular while searching", () => {
    render(<TokenPicker {...props()} />);
    expect(screen.getByRole("group", { name: "Popular" })).toBeTruthy();
    fireEvent.change(search(), { target: { value: "us" } });
    expect(screen.queryByRole("group", { name: "Popular" })).toBeNull();
  });

  it("says when nothing matches, outside the listbox", () => {
    render(<TokenPicker {...props()} />);
    fireEvent.change(search(), { target: { value: "zzz" } });
    const empty = screen.getByRole("status");
    expect(empty.textContent).toBe("No tokens found");
    expect(empty.closest('[role="listbox"]')).toBeNull();
  });

  it("says when the wallet's balances are loading or failed", () => {
    const base = { readBalanceOf: () => null, livePrices: {} };
    render(<TokenPicker {...props({ wallet: { ...base, isLoading: true, isError: false } })} />);
    expect(screen.getByRole("status").textContent).toBe("Loading balances…");
    cleanup();
    render(<TokenPicker {...props({ wallet: { ...base, isLoading: false, isError: true } })} />);
    expect(screen.getByRole("status").textContent).toBe("Balances unavailable.");
  });

  it("offers Transfer only where the send token's own deployment is listed", () => {
    const onSelect = vi.fn();
    const onTransfer = vi.fn();
    // From: USDC on Base. The To list has USDC on Ethereum and Arbitrum only.
    const toTokens = new Map<SelectableChainId, readonly Token[]>([
      [ETHEREUM, [token(1, "USDC")]],
      [ARBITRUM, [token(42161, "USDC")]],
    ]);
    render(
      <TokenPicker
        {...props({
          side: "To",
          onSelect,
          chainIds: [ETHEREUM, ARBITRUM],
          tokensByChain: toTokens,
          selectedToken: token(42161, "USDC"),
          transfer: { token: token(8453, "USDC"), onTransfer },
        })}
      />,
    );
    fireEvent.click(options()[0]!);
    expect(within(screen.getByRole("listbox")).queryByText("Transfer possible")).toBeNull();
    expect(onTransfer).not.toHaveBeenCalled();
  });

  it("lists Canton first on the receive side, with its receive-only line", () => {
    const canton = CANTON_MAINNET_CHAIN_ID as SelectableChainId;
    render(
      <TokenPicker
        {...props({
          mode: "chain",
          side: "To",
          onChainSelect: vi.fn(),
          chainIds: [ETHEREUM, BASE, canton],
        })}
      />,
    );
    const first = options()[0]!;
    expect(first.textContent).toContain("Canton");
    expect(first.textContent).toContain(CANTON_RECEIVE_ROUTE);
    cleanup();
    render(
      <TokenPicker
        {...props({
          mode: "chain",
          side: "From",
          onChainSelect: vi.fn(),
          chainIds: [ETHEREUM, BASE, canton],
        })}
      />,
    );
    expect(options()[0]?.textContent).toContain("Ethereum");
  });

  it("keeps focus inside: Tab wraps, and focus outside comes back", async () => {
    const outside = document.createElement("button");
    outside.textContent = "behind";
    document.body.appendChild(outside);
    try {
      render(<TokenPicker {...props()} />);
      const back = screen.getByRole("button", { name: "Back" });
      const active = options().find((option) => option.tabIndex === 0)!;
      active.focus();
      // The last tab stop is the list's; Tab from it wraps to Back.
      fireEvent.keyDown(active, { key: "Tab" });
      expect(document.activeElement).toBe(back);
      fireEvent.keyDown(back, { key: "Tab", shiftKey: true });
      expect(document.activeElement).toBe(active);
      // Focus that reaches something behind the picker comes back to it.
      act(() => outside.focus());
      await waitFor(() => expect(document.activeElement).toBe(search()));
    } finally {
      outside.remove();
    }
  });
});
