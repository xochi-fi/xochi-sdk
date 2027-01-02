// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PickerWallet } from "../lib/heldTokens.js";
import type { PairAvailability } from "../lib/pairAvailability.js";
import { TokenSelector } from "../pages/trade/Selectors.js";
import type { Token } from "../types/intent.js";
import { TokenSearchModal } from "./TokenSearchModal.js";
import type { SelectableChainId } from "@xochi/client";

const ETHEREUM = 1;
const BASE = 8453;

const usdc: Token = {
  address: "0x1111111111111111111111111111111111111111",
  symbol: "USDC",
  name: "USD Coin",
  decimals: 6,
  chainId: BASE,
};
const raxol: Token = {
  address: "0x2222222222222222222222222222222222222222",
  symbol: "RAXOL",
  name: "Raxol",
  decimals: 18,
  chainId: BASE,
};
const eurc: Token = {
  address: "0x4444444444444444444444444444444444444444",
  symbol: "EURC",
  name: "EURC",
  decimals: 6,
  chainId: BASE,
};
const usdG: Token = {
  address: "0x3333333333333333333333333333333333333333",
  symbol: "USDG",
  name: "Global Dollar",
  decimals: 6,
  chainId: ETHEREUM,
};
const daiEth: Token = {
  address: "0x5555555555555555555555555555555555555555",
  symbol: "DAI",
  name: "Dai",
  decimals: 18,
  chainId: ETHEREUM,
};

const chainIds = [BASE, ETHEREUM] as const;
const tokensByChain: ReadonlyMap<SelectableChainId, readonly Token[]> = new Map([
  [BASE, [usdc, raxol, eurc]],
  [ETHEREUM, [usdG, daiEth]],
]);
const available = (): PairAvailability => ({ state: "available" });

const NOW = Math.floor(Date.now() / 1000);

function walletOf(
  balances: Record<string, bigint | null>,
  livePrices: Record<string, number> = {},
  state: Partial<Pick<PickerWallet, "isLoading" | "isError">> = {},
): PickerWallet {
  return {
    readBalanceOf: (chainId, address) => balances[`${chainId}:${address}`] ?? null,
    livePrices: Object.fromEntries(
      Object.entries(livePrices).map(([symbol, price]) => [symbol, { price, updatedAt: NOW }]),
    ),
    isLoading: state.isLoading ?? false,
    isError: state.isError ?? false,
  };
}

const key = (token: Token): string => `${token.chainId}:${token.address}`;

// USDC $100, RAXOL $500, USDG held but unpriced, DAI $40, EURC zero.
const funded = walletOf(
  {
    [key(usdc)]: 100n * 10n ** 6n,
    [key(raxol)]: 1000n * 10n ** 18n,
    [key(eurc)]: 0n,
    [key(usdG)]: 7n * 10n ** 6n,
    [key(daiEth)]: 40n * 10n ** 18n,
  },
  { USDC: 1, RAXOL: 0.5, DAI: 1 },
);

Element.prototype.scrollIntoView = () => {};

afterEach(cleanup);

function heldGroup(): HTMLElement {
  return screen.getByRole("group", { name: "Your tokens" });
}

function heldSymbols(): string[] {
  return Array.from(
    heldGroup().querySelectorAll(".token-search-row--held .token-search-row-symbol"),
  ).map((node) => node.textContent ?? "");
}

/** A held row by symbol; its (i) button is named "<symbol> 0x…" and is skipped. */
function heldRow(symbol: string): HTMLElement {
  return within(heldGroup()).getByRole("button", { name: new RegExp(`^${symbol}(?! 0x)`) });
}

function listRows(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(".token-search-row:not(.token-search-row--held)"),
  );
}

describe("TokenSearchModal: Your tokens", () => {
  it("lists every held token across chains by USD value, unpriced last, zero hidden", () => {
    render(
      <TokenSearchModal
        open
        onClose={() => {}}
        onSelect={() => {}}
        chainIds={chainIds}
        tokensByChain={tokensByChain}
        initialChainId={BASE}
        classify={available}
        wallet={funded}
      />,
    );

    expect(heldSymbols()).toEqual(["RAXOL", "USDC", "DAI", "USDG"]);
    const usdgRow = heldRow("USDG");
    // No live price, so no dollar figure, never a fallback one.
    expect(usdgRow.textContent).not.toContain("$");
    expect(heldRow("RAXOL").textContent).toContain("$500.00");
    // The Ethereum holdings show with the Base filter on, each with its chain badge.
    expect(heldRow("DAI").textContent).toContain("ETH");

    // The chain list keeps every token, held ones first by value, each held
    // balance stated inline.
    const rows = listRows();
    expect(rows.map((row) => row.querySelector(".token-search-row-symbol")?.textContent)).toEqual([
      "RAXOL",
      "USDC",
      "EURC",
    ]);
    expect(rows[1].querySelector(".token-search-row-amount")?.textContent).toBe("100.00");
    expect(rows[2].querySelector(".token-search-row-amount")).toBeNull();
  });

  it("orders the chain list held-first by value, the rest in today's order", () => {
    const usdcOnly = walletOf({ [key(usdc)]: 5n * 10n ** 6n, [key(daiEth)]: 0n }, { USDC: 1 });
    // Unheld EURC was listed before USDC: the held USDC now leads, the rest keep order.
    const reordered: ReadonlyMap<SelectableChainId, readonly Token[]> = new Map([
      [BASE, [eurc, raxol, usdc]],
      [ETHEREUM, [usdG, daiEth]],
    ]);
    const symbols = (): (string | null | undefined)[] =>
      listRows().map((row) => row.querySelector(".token-search-row-symbol")?.textContent);
    const { rerender } = render(
      <TokenSearchModal
        open
        onClose={() => {}}
        onSelect={() => {}}
        chainIds={chainIds}
        tokensByChain={reordered}
        initialChainId={BASE}
        classify={available}
        wallet={usdcOnly}
      />,
    );
    expect(symbols()).toEqual(["USDC", "EURC", "RAXOL"]);

    // A held token whose pair is blocked is not lifted: it keeps its explained row.
    const blockUsdc = (token: Token): PairAvailability =>
      token.symbol === "USDC" ? { state: "unsupported" } : { state: "available" };
    rerender(
      <TokenSearchModal
        open
        onClose={() => {}}
        onSelect={() => {}}
        chainIds={chainIds}
        tokensByChain={reordered}
        initialChainId={BASE}
        classify={blockUsdc}
        wallet={usdcOnly}
      />,
    );
    expect(symbols()).toEqual(["EURC", "RAXOL", "USDC"]);

    // Disconnected: today's order.
    rerender(
      <TokenSearchModal
        open
        onClose={() => {}}
        onSelect={() => {}}
        chainIds={chainIds}
        tokensByChain={reordered}
        initialChainId={BASE}
        classify={available}
      />,
    );
    expect(symbols()).toEqual(["EURC", "RAXOL", "USDC"]);
  });

  it("searches across both sections", () => {
    render(
      <TokenSearchModal
        open
        onClose={() => {}}
        onSelect={() => {}}
        chainIds={chainIds}
        tokensByChain={tokensByChain}
        initialChainId={BASE}
        classify={available}
        wallet={funded}
      />,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Search tokens" }), {
      target: { value: "usd" },
    });
    expect(heldSymbols()).toEqual(["USDC", "USDG"]);
    expect(
      listRows().map((row) => row.querySelector(".token-search-row-symbol")?.textContent),
    ).toEqual(["USDC"]);
  });

  it("is absent while disconnected: today's list, label and rows unchanged", () => {
    const { container } = render(
      <TokenSearchModal
        open
        onClose={() => {}}
        onSelect={() => {}}
        chainIds={chainIds}
        tokensByChain={tokensByChain}
        initialChainId={BASE}
        classify={available}
      />,
    );

    expect(screen.queryByRole("group", { name: "Your tokens" })).toBeNull();
    expect(screen.queryByText("Your tokens")).toBeNull();
    // The favorites row comes first, so "All tokens" scrolls with the list.
    const label = document.querySelector(".token-search-section-label");
    expect(label?.textContent).toBe("All tokens");
    expect(label?.previousElementSibling?.className).toBe("token-search-favorites");
    expect(listRows()).toHaveLength(3);
    expect(document.querySelector(".token-search-row-holding")).toBeNull();
    expect(container.ownerDocument.querySelector(".balance-max")).toBeNull();
  });

  it("still picks a token when every balance read failed", () => {
    const onSelect = vi.fn();
    render(
      <TokenSearchModal
        open
        onClose={() => {}}
        onSelect={onSelect}
        chainIds={chainIds}
        tokensByChain={tokensByChain}
        initialChainId={BASE}
        classify={available}
        wallet={walletOf({}, { USDC: 1 }, { isError: true })}
      />,
    );

    expect(within(heldGroup()).getByRole("status").textContent).toBe("Balances unavailable.");
    fireEvent.click(listRows()[0]);
    expect(onSelect).toHaveBeenCalledWith(usdc);
  });

  it("shows skeleton rows while loading without blocking the list", () => {
    const onSelect = vi.fn();
    render(
      <TokenSearchModal
        open
        onClose={() => {}}
        onSelect={onSelect}
        chainIds={chainIds}
        tokensByChain={tokensByChain}
        initialChainId={BASE}
        classify={available}
        wallet={walletOf({}, {}, { isLoading: true })}
      />,
    );

    expect(heldGroup().querySelectorAll(".token-search-skeleton-row")).toHaveLength(2);
    fireEvent.click(listRows()[1]);
    expect(onSelect).toHaveBeenCalledWith(raxol);
  });

  it("leaves a held but blocked pair out of Your tokens", () => {
    const classify = (token: Token): PairAvailability =>
      token.symbol === "RAXOL" ? { state: "unsupported" } : { state: "available" };
    render(
      <TokenSearchModal
        open
        onClose={() => {}}
        onSelect={() => {}}
        chainIds={chainIds}
        tokensByChain={tokensByChain}
        initialChainId={BASE}
        classify={classify}
        wallet={funded}
      />,
    );

    expect(heldSymbols()).toEqual(["USDC", "DAI", "USDG"]);
  });
});

describe("TokenSelector: Your tokens pick", () => {
  function renderSelector(props: { onMaxSelect?: (token: Token) => void } = {}) {
    const onChange = vi.fn();
    const onChainChange = vi.fn();
    render(
      <>
        <input id="swap-pay-amount" aria-label="Pay amount" />
        <TokenSelector
          look="classic"
          chainId={BASE}
          value={usdc}
          chainIds={chainIds}
          tokensByChain={tokensByChain}
          classify={available}
          onChange={onChange}
          onChainChange={onChainChange}
          showChain
          isSource
          wallet={funded}
          amountInputId="swap-pay-amount"
          {...props}
        />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "USDC - Change token" }));
    return { onChange, onChainChange };
  }

  it("sets token and chain together, closes, and focuses the amount", () => {
    const { onChange, onChainChange } = renderSelector();

    fireEvent.click(heldRow("DAI"));

    expect(onChainChange).toHaveBeenCalledWith(ETHEREUM);
    expect(onChange).toHaveBeenCalledWith(daiEth);
    expect(screen.queryByRole("dialog", { name: "Select token" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Pay amount" }));
  });

  it("offers Max only where the form has one, and hands the pick to it", () => {
    const onMaxSelect = vi.fn();
    const { onChange } = renderSelector({ onMaxSelect });

    fireEvent.click(
      within(heldGroup()).getByRole("button", { name: "Use max balance: 1,000 RAXOL" }),
    );

    expect(onChange).toHaveBeenCalledWith(raxol);
    expect(onMaxSelect).toHaveBeenCalledWith(raxol);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Pay amount" }));
  });

  it("keeps Max on the keyboard path and marks the current token's row for touch", () => {
    renderSelector({ onMaxSelect: () => {} });
    const maxes = (): HTMLElement[] =>
      within(heldGroup()).getAllByRole("button", { name: /^Use max balance: / });

    // Arrow from search onto the first held row: its Max is the next Tab stop.
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search tokens" }), {
      key: "ArrowDown",
    });
    expect(maxes().map((max) => max.tabIndex)).toEqual([0, -1, -1, -1]);
    const firstHeld = heldGroup().querySelector(".token-search-row--held");
    fireEvent.keyDown(firstHeld as HTMLElement, { key: "ArrowDown" });
    expect(maxes().map((max) => max.tabIndex)).toEqual([-1, 0, -1, -1]);

    // USDC is the current pay token: on touch (no hover) its row shows Max.
    const selected = heldGroup().querySelectorAll(".token-search-held--selected");
    expect(selected).toHaveLength(1);
    expect(selected[0].textContent).toContain("USDC");
  });

  it("has no Max without the form's", () => {
    renderSelector();
    expect(within(heldGroup()).queryByRole("button", { name: /Use max balance/ })).toBeNull();
  });
});
