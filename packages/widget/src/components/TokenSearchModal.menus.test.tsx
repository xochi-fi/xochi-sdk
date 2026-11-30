// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CANTON_COIN,
  CANTON_MAINNET_CHAIN_ID,
  TRON_CHAIN_ID,
  TRON_USDT,
  type SelectableChainId,
} from "@xochi/client";
import { CHAIN_ICONS } from "../assets/chains/index.js";
import type { PairAvailability } from "../lib/pairAvailability.js";
import type { Token } from "../types/intent.js";
import { TokenIcon } from "./TokenIcon.js";
import { TokenSearchModal } from "./TokenSearchModal.js";

const ETHEREUM = 1;
const BASE = 8453;
const GNOSIS = 100;

// Real contracts, written lowercase so the checksum is the picker's work.
const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const USDC_BASE_CHECKSUM = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DAI_ETH = "0x6B175474E89094C44Da98b954EedeAC495271d0F";

const token = (chainId: Token["chainId"], symbol: string, address: string): Token => ({
  address,
  symbol,
  name: symbol,
  decimals: 6,
  chainId,
});

const usdcBase = token(BASE, "USDC", USDC_BASE);
const raxolBase = token(BASE, "RAXOL", "0x2222222222222222222222222222222222222222");
const daiEth = token(ETHEREUM, "DAI", DAI_ETH);
const usdcEth = token(ETHEREUM, "USDC", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
const ethNative = token(ETHEREUM, "ETH", "0x0000000000000000000000000000000000000000");
const xdaiNative = token(GNOSIS, "xDAI", "native");
const tronUsdt = { ...TRON_USDT, chainId: TRON_CHAIN_ID } as Token;
const cantonCoin = { ...CANTON_COIN, chainId: CANTON_MAINNET_CHAIN_ID } as Token;

const available = (): PairAvailability => ({ state: "available" });

Element.prototype.scrollIntoView = () => {};

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function picker(
  chainIds: readonly SelectableChainId[],
  tokens: readonly Token[],
  props: Partial<Parameters<typeof TokenSearchModal>[0]> = {},
) {
  const byChain = new Map<SelectableChainId, Token[]>();
  for (const chainId of chainIds) byChain.set(chainId, []);
  for (const t of tokens) byChain.get(t.chainId as SelectableChainId)?.push(t);
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(
    <TokenSearchModal
      open
      onClose={onClose}
      onSelect={onSelect}
      chainIds={chainIds}
      tokensByChain={byChain}
      classify={available}
      {...props}
    />,
  );
  return { onSelect, onClose, dialog: screen.getByRole("dialog") };
}

/** The list row for a token (not its favorite chip, not its info button). */
function listRow(symbol: string, chainShort: string): HTMLElement {
  const row = Array.from(document.querySelectorAll<HTMLElement>(".token-search-row")).find(
    (node) =>
      node.querySelector(".token-search-row-symbol")?.textContent === symbol &&
      (node.textContent ?? "").includes(chainShort),
  );
  if (!row) throw new Error(`no row ${symbol} ${chainShort}`);
  return row;
}

function openMenu(name: string | RegExp): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name }));
  return screen.getByRole("menu", { name });
}

describe("token address menu", () => {
  it("shows the short checksummed address and copies the full one exactly", async () => {
    picker([BASE], [usdcBase]);
    const row = listRow("USDC", "");
    expect(row.querySelector(".token-search-row-address")?.textContent).toBe("0x8335…2913");

    const trigger = screen.getByRole("button", { name: "USDC 0x8335…2913" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    const menu = openMenu("USDC 0x8335…2913");
    const copy = within(menu).getByRole("menuitem", { name: "Copy address" });
    expect(document.activeElement).toBe(copy);
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(writeText).toHaveBeenCalledWith(USDC_BASE_CHECKSUM);
    expect(within(menu).getByRole("menuitem", { name: "Copied" })).toBeTruthy();
    expect(within(menu).getByRole("status").textContent).toBe("Copied");
  });

  it("links View details to the token on its own chain's explorer, in a new tab", () => {
    picker([BASE, ETHEREUM, TRON_CHAIN_ID], [usdcBase, daiEth, tronUsdt]);
    const cases: [string, string][] = [
      ["USDC 0x8335…2913", `https://basescan.org/address/${USDC_BASE_CHECKSUM}`],
      ["DAI 0x6B17…1d0F", `https://etherscan.io/address/${DAI_ETH}`],
      ["USDT TR7NHq…Lj6t", `https://tronscan.org/#/address/${TRON_USDT.address}`],
    ];
    for (const [name, href] of cases) {
      const menu = openMenu(name);
      const link = within(menu).getByRole("menuitem", { name: "View details" });
      expect(link.getAttribute("href")).toBe(href);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      fireEvent.keyDown(link, { key: "Escape" });
    }
  });

  it("keeps Tron's base58 address verbatim", async () => {
    picker([TRON_CHAIN_ID], [tronUsdt]);
    const menu = openMenu("USDT TR7NHq…Lj6t");
    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy address" }));
    });
    expect(writeText).toHaveBeenCalledWith("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t");
  });

  it("shows no address or menu for native assets or Canton", () => {
    picker([ETHEREUM, GNOSIS, CANTON_MAINNET_CHAIN_ID], [ethNative, xdaiNative, cantonCoin]);
    expect(document.querySelector(".token-search-row-address")).toBeNull();
    expect(document.querySelector(".token-search-row-menu")).toBeNull();
    expect(screen.getAllByRole("button").some((b) => /0x|TR/.test(b.textContent ?? ""))).toBe(
      false,
    );
  });

  it("Escape closes the menu and returns focus to its button, not closing the picker", () => {
    const { onClose } = picker([BASE], [usdcBase]);
    const trigger = screen.getByRole("button", { name: "USDC 0x8335…2913" });
    const menu = openMenu("USDC 0x8335…2913");
    const [copy, view] = within(menu).getAllByRole("menuitem");
    fireEvent.keyDown(copy!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(view);
    fireEvent.keyDown(view!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(copy);
    fireEvent.keyDown(copy!, { key: "Escape" });
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("chain info menu", () => {
  it("copies the chain ID and links each chain's explorer", async () => {
    picker([BASE, TRON_CHAIN_ID, CANTON_MAINNET_CHAIN_ID], [usdcBase], { mode: "chain" });
    const cases: [string, number, string][] = [
      [`Chain ${BASE}`, BASE, "https://basescan.org"],
      [`Chain ${TRON_CHAIN_ID}`, TRON_CHAIN_ID, "https://tronscan.org"],
      [`Chain ${CANTON_MAINNET_CHAIN_ID}`, CANTON_MAINNET_CHAIN_ID, "https://ccview.io"],
    ];
    for (const [name, chainId, href] of cases) {
      const menu = openMenu(name);
      await act(async () => {
        fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy chain ID" }));
      });
      expect(writeText).toHaveBeenLastCalledWith(String(chainId));
      expect(
        within(menu).getByRole("menuitem", { name: "View details" }).getAttribute("href"),
      ).toBe(href);
      fireEvent.keyDown(menu, { key: "Escape" });
    }
  });

  it("does not select the chain when its menu is used", () => {
    const onChainSelect = vi.fn();
    picker([BASE, ETHEREUM], [usdcBase], { mode: "chain", onChainSelect });
    openMenu("Chain 1");
    expect(onChainSelect).not.toHaveBeenCalled();
  });
});

describe("favorite tokens", () => {
  it("offers the supported stablecoins in order, each picking its token and chain", () => {
    const { onSelect } = picker([BASE, ETHEREUM], [raxolBase, usdcBase, daiEth, usdcEth]);
    const chips = Array.from(document.querySelectorAll<HTMLElement>(".token-search-favorite"));
    // RAXOL is not a favorite; USDC comes from the first chain that lists it.
    expect(chips.map((chip) => chip.getAttribute("aria-label"))).toEqual([
      "USDC Base",
      "DAI Ethereum",
    ]);
    expect(chips.map((chip) => chip.textContent)).toEqual(["USDC", "DAI"]);
    expect(chips[1]!.querySelector("img.token-search-favorite-chain")?.getAttribute("src")).toBe(
      CHAIN_ICONS[ETHEREUM],
    );
    fireEvent.click(screen.getByRole("button", { name: "DAI Ethereum" }));
    expect(onSelect).toHaveBeenCalledWith(daiEth);
  });

  it("prefers the current token's chain, and follows the network filter", () => {
    picker([BASE, ETHEREUM], [usdcBase, usdcEth], { selectedToken: usdcEth });
    expect(screen.getByRole("button", { name: "USDC Ethereum" }).getAttribute("aria-current")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Base" }));
    expect(screen.getByRole("button", { name: "USDC Base" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "USDC Ethereum" })).toBeNull();
  });

  it("sits above All tokens, skips unpickable tokens and hides while searching", () => {
    picker([BASE, ETHEREUM], [usdcBase, daiEth], {
      classify: (t) => (t.symbol === "DAI" ? { state: "unsupported" } : { state: "available" }),
    });
    const favorites = document.querySelector(".token-search-favorites");
    expect(favorites?.nextElementSibling?.textContent).toBe("All tokens");
    expect(favorites?.textContent).toBe("USDC");
    fireEvent.change(screen.getByRole("textbox", { name: "Search tokens" }), {
      target: { value: "usd" },
    });
    expect(document.querySelector(".token-search-favorites")).toBeNull();
  });
});

describe("Gnosis native icon", () => {
  it("renders the Gnosis mark for xDAI however the wallet spells it", () => {
    for (const symbol of ["XDAI", "xDAI"]) {
      const { container, unmount } = render(<TokenIcon symbol={symbol} className="x" />);
      const img = container.querySelector("img");
      expect(img?.getAttribute("src")).toBe(CHAIN_ICONS[GNOSIS]);
      expect(container.querySelector(".token-fallback")).toBeNull();
      unmount();
    }
  });
});
