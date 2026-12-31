// @vitest-environment jsdom

/**
 * Candidate D's token picker (`TokenPicker.tsx`) on its own:
 *   - one row per symbol, matched by symbol, name or contract address, the
 *     pickable ones first; networks matched by name or chain ID;
 *   - a focus-trapped dialog named "Select Token, From" with the search
 *     focused; the rows a grid that arrows, Home and End move through
 *     (ArrowDown from the search to the active row), Left and Right to a row's
 *     copy button, which copies the whole address and says so;
 *   - a balance over its value in the display currency, "--" without a price;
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
import type { PreferenceCurrency } from "@xochi/widget-lib";
import { CANTON_RECEIVE_ROUTE } from "../constants.js";
import { PreferencesContext } from "../hooks/usePreferences.js";
import { shortAddress, tokenContractAddress } from "../lib/tokenAddress.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

/** Each row's own cell (its copy is a second one). */
const options = (): HTMLElement[] =>
  within(screen.getByRole("grid"))
    .getAllByRole("row")
    .map((row) => within(row).getAllByRole("gridcell")[0]!);
const copy = (name: string): HTMLButtonElement =>
  screen.getByRole<HTMLButtonElement>("button", { name: `Copy address, ${name}` });
const clipboard = (writeText: (text: string) => Promise<void>) =>
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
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
    expect(search().placeholder).toBe("Search or paste address");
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
    // Back, the token and the search are one line; the title is only read out.
    const line = document.querySelector(".cd-picker__panel")!.firstElementChild!;
    expect(line.contains(screen.getByRole("button", { name: "Back to tokens" }))).toBe(true);
    expect(line.contains(search())).toBe(true);
    expect(line.textContent).toBe("Selected token: USDC");
    expect(screen.queryByText(/Select Network|USD Coin/)).toBeNull();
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

  it("narrows the list by network: All first and chosen, a chip per network, More for the rest", () => {
    const onSelect = vi.fn();
    render(<TokenPicker {...props({ onSelect })} />);
    const networks = screen.getByRole("group", { name: "Network" });
    const chips = within(networks).getAllByRole("button");
    // All, then each network's mark (named for the network), in the served order.
    expect(chips.map((chip) => chip.getAttribute("aria-label") ?? chip.textContent)).toEqual([
      "All",
      "Ethereum",
      "Base",
      "Arbitrum",
    ]);
    expect(within(networks).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(within(networks).getByRole("button", { name: "Ethereum" }));
    expect(
      within(networks).getByRole("button", { name: "Ethereum" }).getAttribute("aria-pressed"),
    ).toBe("true");
    // One network: each symbol is one deployment there, picked at once.
    expect(
      options().every((option) => /on Ethereum$/.test(option.getAttribute("aria-label") ?? "")),
    ).toBe(true);
    expect(options()).toHaveLength(3);
    fireEvent.click(options().find((option) => option.textContent?.startsWith("USDT"))!);
    expect(onSelect).toHaveBeenCalledWith(token(1, "USDT"));
  });

  it("opens the networks past four with More, and picks nothing by itself", () => {
    const many = new Map<SelectableChainId, readonly Token[]>(
      ([8453, 1, 42161, 10, 137] as SelectableChainId[]).map((chainId) => [
        chainId,
        [token(chainId, "USDC")],
      ]),
    );
    render(
      <TokenPicker {...props({ tokensByChain: many, chainIds: [8453, 1, 42161, 10, 137] })} />,
    );
    const networks = screen.getByRole("group", { name: "Network" });
    const more = within(networks).getByRole("button", { name: "More" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(within(networks).getAllByRole("button")).toHaveLength(6);
    fireEvent.click(more);
    expect(within(networks).getAllByRole("button")).toHaveLength(7);
    expect(
      within(networks).getByRole("button", { name: "Less" }).getAttribute("aria-expanded"),
    ).toBe("true");
    // Picking a network stores nothing.
    const before = window.localStorage.length;
    fireEvent.click(within(networks).getByRole("button", { name: "Polygon" }));
    expect(window.localStorage.length).toBe(before);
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
    // Its line stands where the address would: no copy button either.
    expect(screen.queryByRole("button", { name: "Copy address, USDC Base" })).toBeNull();
    fireEvent.click(base);
    expect(onTransfer).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("changes only the network when opened for it, never offering zk.money (item 545)", () => {
    const onChainSelect = vi.fn();
    render(
      <TokenPicker
        {...props({
          mode: "chain",
          side: "To",
          onChainSelect,
          chainBlockedReason: (chainId) => (chainId === ETHEREUM ? "Not from here." : null),
        })}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Select Network, To" })).toBeTruthy();
    expect(
      options().map((option) => option.querySelector(".cd-picker__symbol")?.textContent),
    ).toEqual(["Ethereum", "Base", "Arbitrum"]);
    expect(screen.queryByText(/zk\.money|Aztec/)).toBeNull();
    const ethereum = options()[0]!;
    expect(ethereum.getAttribute("aria-disabled")).toBe("true");
    expect(ethereum.textContent).toContain("Not from here.");
    fireEvent.click(ethereum);
    expect(onChainSelect).not.toHaveBeenCalled();
    fireEvent.click(options()[2]!);
    expect(onChainSelect).toHaveBeenLastCalledWith({ kind: "chain", chainId: ARBITRUM });
    // Back closes: there is no token step to return to.
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });

  it("shows a balance over its value on a row and on each network, in the display currency", () => {
    const holding = (option?: HTMLElement) =>
      Array.from(option?.querySelectorAll(".cd-picker__holding > *") ?? [], (el) => el.textContent);
    const live = (price: number) => ({ price, updatedAt: 0 });
    const wallet = (prices: Record<string, { price: number; updatedAt: number }>) =>
      walletWith({ [`${BASE}-USDC`]: 12_500_000n, [`${ARBITRUM}-USDC`]: 1_000_000_000n }, prices);
    const draw = (
      currency: PreferenceCurrency,
      prices: Record<string, { price: number; updatedAt: number }>,
    ) => (
      <PreferencesContext
        value={{ preferences: { country: "US", locale: "en-US", currency }, lang: "en-US" }}
      >
        <TokenPicker {...props({ wallet: wallet(prices) })} />
      </PreferencesContext>
    );
    const { rerender } = render(draw("USD", {}));
    // No live price: never a stand-in.
    expect(holding(options()[0])).toEqual(["1,013", "--"]);
    expect(options()[0]?.getAttribute("aria-label")).toBe(
      "USDC, USD Coin, on Base, Arbitrum, Ethereum, balance 1,013 USDC, --",
    );
    // A price arrives, then the display currency changes, while it is open.
    rerender(draw("USD", { USDC: live(1) }));
    expect(holding(options()[0])).toEqual(["1,013", "$1,012.50"]);
    rerender(draw("EUR", { USDC: live(1), EURe: live(1.25) }));
    expect(holding(options()[0])).toEqual(["1,013", "€810.00"]);
    expect(options()[0]?.getAttribute("aria-label")).toMatch(/, balance 1,013 USDC, €810\.00$/);
    // No live euro rate: dollars, not a guess.
    rerender(draw("EUR", { USDC: live(1) }));
    expect(holding(options()[0])).toEqual(["1,013", "$1,012.50"]);

    rerender(draw("EUR", { USDC: live(1), EURe: live(1.25) }));
    fireEvent.click(options()[0]!);
    const shown = options().map((option) => [
      option.querySelector(".cd-picker__symbol")?.textContent,
      ...holding(option),
    ]);
    expect(shown).toEqual([
      ["Base", "12.50", "€10.00"],
      ["Arbitrum", "1,000", "€800.00"],
      ["Ethereum"],
    ]);
  });

  it.each([
    ["USD", 1, "<$0.01"],
    ["EUR", 1, "<€0.01"],
    ["USD", 0, "--"],
    ["USD", -1, "--"],
  ] as const)("values 0.001 USDC in %s at a price of %d as %s", (currency, price, shown) => {
    const wallet = walletWith(
      { [`${BASE}-USDC`]: 1_000n },
      { USDC: { price, updatedAt: 0 }, EURe: { price: 1.25, updatedAt: 0 } },
    );
    render(
      <PreferencesContext
        value={{ preferences: { country: "US", locale: "en-US", currency }, lang: "en-US" }}
      >
        <TokenPicker {...props({ wallet })} />
      </PreferencesContext>,
    );
    expect(options()[0]?.querySelector(".cd-picker__value")?.textContent).toBe(shown);
  });

  it("gives a token that can't be picked its reason, with no address, copy or arrow", () => {
    const classify = (t: Token): PairAvailability =>
      t.symbol === "USDC" ? available() : { state: "unsupported", reason: "No route." };
    render(<TokenPicker {...props({ classify })} />);
    // USDT is on two networks, DAI on one.
    for (const option of options().slice(1)) {
      expect(option.querySelector(".cd-picker__muted")?.textContent).toBe("No route.");
      expect(option.querySelector(".cd-picker__chevron")).toBeNull();
    }
    expect(screen.queryByRole("button", { name: /^Copy address/ })).toBeNull();
  });

  it("writes a lone network's address on the row, and every network's on its step", () => {
    const line = (option?: HTMLElement) => option?.querySelector(".cd-picker__muted")?.textContent;
    const classify = (t: Token): PairAvailability =>
      t.chainId === ARBITRUM ? { state: "unsupported", reason: "No route." } : available();
    render(<TokenPicker {...props({ classify })} />);
    const short = (chainId: SelectableChainId, symbol: string) =>
      shortAddress(tokenContractAddress(token(chainId, symbol))!);
    // USDC is on three networks: its marks, an arrow, no address and no copy.
    expect(line(options()[0])).toBeUndefined();
    expect(options()[0]?.querySelector(".cd-picker__chevron")).not.toBeNull();
    expect(line(options()[2])).toBe(short(ETHEREUM, "DAI"));
    expect(screen.getAllByRole("button", { name: /^Copy address/ })).toEqual([
      copy("DAI Ethereum"),
    ]);
    fireEvent.click(options()[0]!);
    // A network that can't be picked says why in the address's place, with no copy.
    expect(options().map(line).sort()).toEqual(
      ["No route.", short(ETHEREUM, "USDC"), short(BASE, "USDC")].sort(),
    );
    expect(screen.queryByRole("button", { name: "Copy address, USDC Arbitrum" })).toBeNull();
  });

  it("shows the whole address on hovering a copy button, still named for what it copies", () => {
    render(<TokenPicker {...props()} />);
    expect(copy("DAI Ethereum").title).toBe(tokenContractAddress(token(1, "DAI")));
    fireEvent.click(options()[0]!);
    expect(copy("USDC Base").title).toBe(tokenContractAddress(token(8453, "USDC")));
  });

  it("copies the whole address, says so once per copy, and picks nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const writeText = vi.fn(() => Promise.resolve());
    clipboard(writeText);
    const onSelect = vi.fn();
    render(<TokenPicker {...props({ onSelect })} />);
    fireEvent.click(options()[0]!);
    const said = () => screen.queryByText("Copied");
    const press = async (name: string) => {
      fireEvent.click(copy(name));
      await act(() => vi.advanceTimersByTimeAsync(0));
    };
    expect(said()).toBeNull();
    const idle = copy("USDC Base").innerHTML;
    await press("USDC Base");
    expect(writeText).toHaveBeenLastCalledWith(tokenContractAddress(token(8453, "USDC")));
    expect(copy("USDC Base").innerHTML).not.toBe(idle);
    const first = said()!;
    expect(first.closest("[aria-live]")).not.toBeNull();
    expect(first.closest("button, [role=grid]")).toBeNull();

    // A second copy is announced anew, and the first one's timer never ends it.
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    await press("USDC Arbitrum");
    expect(writeText).toHaveBeenLastCalledWith(tokenContractAddress(token(42161, "USDC")));
    expect(said()).not.toBe(first);
    expect(copy("USDC Base").innerHTML).toBe(idle);
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(said()).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(said()).toBeNull();
    expect(copy("USDC Arbitrum").innerHTML).toBe(idle);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("opens again with no copy left showing", async () => {
    clipboard(() => Promise.resolve());
    const { rerender } = render(<TokenPicker {...props()} />);
    const idle = copy("DAI Ethereum").innerHTML;
    fireEvent.click(copy("DAI Ethereum"));
    await screen.findByText("Copied");
    rerender(<TokenPicker {...props({ open: false })} />);
    rerender(<TokenPicker {...props()} />);
    expect(screen.queryByText("Copied")).toBeNull();
    expect(copy("DAI Ethereum").innerHTML).toBe(idle);
  });

  describe("pending clipboard writes", () => {
    const start = () => {
      const finish: ((ok: boolean) => void)[] = [];
      clipboard(
        () =>
          new Promise<void>((resolve, reject) => {
            finish.push((ok) => (ok ? resolve() : reject(new Error("denied"))));
          }),
      );
      const view = render(<TokenPicker {...props()} />);
      fireEvent.click(options()[0]!);
      fireEvent.click(copy("USDC Base"));
      return {
        ...view,
        complete: (index: number, ok: boolean) =>
          act(async () => {
            finish[index]!(ok);
          }),
      };
    };
    const feedback = () => document.querySelector(".cd-picker [aria-live]")?.textContent;
    it.each([
      [false, false, true],
      [true, false, true],
      [false, true, true],
      [false, true, false],
      [true, false, false],
    ])(
      "keeps only the latest result (first ok %s, second ok %s, second finishes first %s)",
      async (first, second, reversed) => {
        const { complete } = start();
        const last = copy("USDC Arbitrum");
        fireEvent.click(last);
        if (!reversed) {
          await complete(0, first);
          expect(feedback()).toBe("");
          expect(document.querySelector("code")).toBeNull();
        }
        await complete(1, second);
        if (reversed) await complete(0, first);
        expect(document.activeElement).toBe(last);
        expect(feedback()).toBe(
          second ? "Copied" : "Copy failed. The full value is shown and selected.",
        );
        expect(window.getSelection()?.toString()).toBe(second ? "" : last.title);
      },
    );

    it.each(["filter", "removed", "step", "reopen", "selection", "keyboard", "press"])(
      "retires both success and refusal on %s",
      async (action) => {
        for (const ok of [true, false]) {
          const { rerender, complete, unmount } = start();
          const button = copy("USDC Base");
          switch (action) {
            case "filter":
              fireEvent.change(search(), { target: { value: "42161" } });
              break;
            case "removed":
              rerender(<TokenPicker {...props({ chainIds: [ETHEREUM, ARBITRUM] })} />);
              break;
            case "step":
              fireEvent.keyDown(button, { key: "Escape" });
              break;
            case "reopen":
              rerender(<TokenPicker {...props({ open: false })} />);
              rerender(<TokenPicker {...props()} />);
              fireEvent.click(options()[0]!);
              break;
            case "selection":
              rerender(<TokenPicker {...props({ selectedToken: token(1, "USDC") })} />);
              break;
            case "keyboard":
              fireEvent.keyDown(button, { key: "ArrowDown" });
              break;
            case "press":
              fireEvent.pointerDown(search());
              break;
          }
          await complete(0, ok);
          expect(feedback()).toBe("");
          expect(document.querySelector(".cd-picker__whole")).toBeNull();
          unmount();
        }
      },
    );
  });

  describe("a copy the browser refused", () => {
    const whole = (chainId: SelectableChainId) => tokenContractAddress(token(chainId, "USDC"))!;
    const shown = () => document.querySelector(".cd-picker__whole");
    const said = () => screen.queryByText("Copy failed. The full value is shown and selected.");
    const press = async (name: string) => {
      fireEvent.pointerDown(copy(name));
      fireEvent.click(copy(name));
      await act(async () => {});
    };
    /** On USDC's network step, with Base's copy just refused. */
    const refuse = async (over: Partial<TokenPickerProps> = {}) => {
      clipboard(() => Promise.reject(new Error("refused")));
      const view = render(<TokenPicker {...props(over)} />);
      fireEvent.click(options()[0]!);
      await press("USDC Base");
      expect(shown()).not.toBeNull();
      return view;
    };

    it("shows the whole address in its own row, selected and read out, and claims nothing", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const onSelect = vi.fn();
      await refuse({ onSelect });
      expect(shown()?.textContent).toBe(whole(BASE));
      expect(window.getSelection()?.toString()).toBe(whole(BASE));
      // In the row, beside its copy button: nothing is added around the rows.
      const row = copy("USDC Base").closest('[role="row"]')!;
      expect(shown()!.parentElement).toBe(row);
      expect(within(row as HTMLElement).getAllByRole("gridcell")).toHaveLength(3);
      expect(said()?.closest("[aria-live]")).not.toBeNull();
      expect(screen.queryByText("Copied")).toBeNull();
      expect(copy("USDC Base").innerHTML).toBe(copy("USDC Arbitrum").innerHTML);
      expect(document.activeElement).toBe(copy("USDC Base"));
      // Untimed: the visitor still has to copy it.
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(shown()).not.toBeNull();
      expect(onSelect).not.toHaveBeenCalled();
    });

    it("selects it again on a second press, and moves to the next row's", async () => {
      await refuse();
      window.getSelection()?.removeAllRanges();
      // By keyboard, with no pointer press before it.
      fireEvent.click(copy("USDC Base"));
      await act(async () => {});
      expect(window.getSelection()?.toString()).toBe(whole(BASE));
      await press("USDC Arbitrum");
      expect(document.querySelectorAll(".cd-picker__whole")).toHaveLength(1);
      expect(shown()?.textContent).toBe(whole(ARBITRUM));
    });

    it("stays for a press on it and for the copy keys", async () => {
      await refuse();
      fireEvent.pointerDown(shown()!);
      // false: the press takes neither the selection nor the focus.
      expect(fireEvent.mouseDown(shown()!)).toBe(false);
      fireEvent.keyDown(copy("USDC Base"), { key: "Control", ctrlKey: true });
      fireEvent.keyDown(copy("USDC Base"), { key: "c", ctrlKey: true });
      expect(shown()).not.toBeNull();
    });

    it.each<[string, () => void]>([
      ["a press elsewhere", () => fireEvent.pointerDown(search())],
      ["an arrow key", () => fireEvent.keyDown(copy("USDC Base"), { key: "ArrowDown" })],
      ["Tab", () => fireEvent.keyDown(copy("USDC Base"), { key: "Tab" })],
      ["a search", () => fireEvent.change(search(), { target: { value: "base" } })],
      ["going back", () => fireEvent.keyDown(copy("USDC Base"), { key: "Escape" })],
    ])("leaves with %s", async (_, leave) => {
      await refuse();
      leave();
      expect(shown()).toBeNull();
      expect(said()).toBeNull();
    });

    it("leaves with the picker", async () => {
      const { rerender } = await refuse();
      rerender(<TokenPicker {...props({ open: false })} />);
      rerender(<TokenPicker {...props()} />);
      fireEvent.click(options()[0]!);
      expect(shown()).toBeNull();
    });
  });

  it("moves between a row and its copy with Left and Right, and by row in the same column", () => {
    render(<TokenPicker {...props()} />);
    const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });
    fireEvent.click(options()[0]!);
    key("ArrowDown"); // The chosen network, Base.
    key("ArrowRight");
    expect(document.activeElement).toBe(copy("USDC Base"));
    // Tab reaches the active row's copy, and no other row's.
    expect([copy("USDC Ethereum"), copy("USDC Base")].map((b) => b.tabIndex)).toEqual([-1, 0]);
    key("ArrowRight");
    expect(document.activeElement).toBe(copy("USDC Base"));
    key("ArrowDown");
    expect(document.activeElement).toBe(copy("USDC Arbitrum"));
    key("ArrowLeft");
    expect(document.activeElement).toBe(options()[2]);
    key("ArrowLeft");
    expect(document.activeElement).toBe(options()[2]);
    key("ArrowUp");
    expect(document.activeElement).toBe(options()[1]);
  });

  it("goes from a copy to the row itself with Home and End, and where a row has no copy", () => {
    // DAI and USDT are on one network, USDC between them on two.
    const tokensByChain = new Map<SelectableChainId, readonly Token[]>([
      [ETHEREUM, [token(1, "DAI"), token(1, "USDC"), token(1, "USDT")]],
      [BASE, [token(8453, "USDC")]],
    ]);
    render(<TokenPicker {...props({ tokensByChain })} />);
    const from = (start: HTMLElement, key: string) => {
      act(() => start.focus());
      fireEvent.keyDown(start, { key });
      return document.activeElement;
    };
    expect(from(copy("DAI Ethereum"), "ArrowDown")).toBe(options()[1]);
    expect(from(copy("DAI Ethereum"), "End")).toBe(options()[2]);
    expect(from(copy("USDT Ethereum"), "Home")).toBe(options()[0]);
  });

  it("keeps its place when balances arrive and the rows move", () => {
    const { rerender } = render(<TokenPicker {...props()} />);
    const wallet = walletWith({ [`${ETHEREUM}-DAI`]: 9n * 10n ** 18n });
    act(() => copy("DAI Ethereum").focus());
    rerender(<TokenPicker {...props({ wallet })} />);
    const names = () => options().map((option) => option.getAttribute("aria-label")?.slice(0, 4));
    expect(names()).toEqual(["DAI,", "USDC", "USDT"]);
    expect(options().map((option) => option.tabIndex)).toEqual([0, -1, -1]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(options()[0]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(options()[1]);
  });

  it("keeps a row in Tab's reach when a network chip shortens the list", () => {
    render(<TokenPicker {...props({ selectedToken: token(42161, "USDT") })} />);
    fireEvent.click(screen.getByRole("button", { name: "Base" }));
    expect(options().map((option) => option.tabIndex)).toEqual([0]);
  });

  it("leaves the browser's Back and Forward keys alone", () => {
    render(<TokenPicker {...props()} />);
    const press = (init: object) => fireEvent.keyDown(options()[0]!, { key: "ArrowLeft", ...init });
    // false: the picker took the key.
    expect([press({}), press({ altKey: true }), press({ metaKey: true })]).toEqual([
      false,
      true,
      true,
    ]);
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

  it("keeps the network chips while searching, so a search can be narrowed", () => {
    render(<TokenPicker {...props()} />);
    fireEvent.change(search(), { target: { value: "us" } });
    expect(screen.getByRole("group", { name: "Network" })).toBeTruthy();
  });

  it.each([
    ["tether", ["USDT", "Tether USD"]],
    ["TETHER usd", ["USDT", "Tether USD"]],
    // The symbol matched, or the address, or nothing was typed.
    ["usdt", ["USDT", undefined]],
    [token(1, "USDT").address, ["USDT", undefined]],
    ["", ["USDC", undefined]],
  ])("writes the name beside the symbol only when it alone matched (%s)", (typed, first) => {
    render(<TokenPicker {...props()} />);
    fireEvent.change(search(), { target: { value: typed } });
    const [symbol, name] = options()[0]!.querySelector(".cd-picker__symbol")!.childNodes;
    expect([symbol?.textContent, name?.textContent]).toEqual(first);
  });

  it("finds bridged USDC by either spelling or name and selects its own contract", () => {
    const bridged = {
      ...token(42161, "USDC"),
      address: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8",
      symbol: "USDC_E",
      name: "Bridged USDC",
    };
    const tokensByChain = new Map(TOKENS);
    tokensByChain.set(ARBITRUM, [token(42161, "USDC"), bridged]);
    const onSelect = vi.fn();
    render(<TokenPicker {...props({ tokensByChain, onSelect })} />);
    for (const query of ["USDC_E", "usdc.e", "bridged"]) {
      fireEvent.change(search(), { target: { value: query } });
      expect(options()).toHaveLength(1);
      expect(options()[0]!.querySelector(".cd-picker__symbol")!.textContent).toBe(
        query === "bridged" ? "USDC.eBridged USDC" : "USDC.e",
      );
      expect(copy("USDC.e Arbitrum").title).toBe(bridged.address);
    }
    fireEvent.click(options()[0]!);
    expect(onSelect).toHaveBeenCalledWith(bridged);
  });

  it("says when nothing matches, outside the grid", () => {
    render(<TokenPicker {...props()} />);
    fireEvent.change(search(), { target: { value: "zzz" } });
    const empty = screen.getByRole("status");
    expect(empty.textContent).toBe("No tokens found");
    expect(empty.closest('[role="grid"]')).toBeNull();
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
    expect(within(screen.getByRole("grid")).queryByText("Transfer possible")).toBeNull();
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
      const active = options().find((option) => option.tabIndex === 0)!;
      active.focus();
      // The last tab stop is the list's; Tab from it wraps to the search.
      fireEvent.keyDown(active, { key: "Tab" });
      expect(document.activeElement).toBe(search());
      fireEvent.keyDown(search(), { key: "Tab", shiftKey: true });
      expect(document.activeElement).toBe(active);
      // Focus that reaches something behind the picker comes back to it.
      act(() => outside.focus());
      await waitFor(() => expect(document.activeElement).toBe(search()));
    } finally {
      outside.remove();
    }
  });
});
