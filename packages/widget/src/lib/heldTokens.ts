/**
 * What the token picker knows about the connected wallet, and the "Your tokens"
 * section built from it.
 *
 * The picker never reads balances or prices itself. Its caller hands it the
 * reads the swap form already holds (`usePublicBalances` and `usePrices` inside
 * `useSwapAmount`), so opening the picker adds no query observer and no request.
 * Disconnected, the caller passes nothing and the picker is unchanged.
 */

import type { SelectableChainId } from "@xochi/client";
import type { LivePrice } from "../hooks/usePrices.js";
import type { Token } from "../types/intent.js";
import { pricingSymbol, toAmount } from "./balances.js";

export interface PickerWallet {
  /** A read balance, or null while it is pending or after it failed (`readBalance`). */
  readBalanceOf: (chainId: number, address: string) => bigint | null;
  /** Live market rates only (`livePriceMap`); a static fallback never values a holding. */
  livePrices: Readonly<Record<string, LivePrice>>;
  isLoading: boolean;
  isError: boolean;
}

export interface HeldToken {
  token: Token;
  balance: bigint;
  amount: number;
  /** Null when the symbol has no live price. */
  usd: number | null;
}

/** A token's read, nonzero balance, valued only at a live price. */
export function heldToken(token: Token, wallet: PickerWallet): HeldToken | null {
  const balance = wallet.readBalanceOf(token.chainId, token.address);
  if (balance === null || balance === 0n) return null;
  const amount = toAmount(balance, token.decimals);
  const price = wallet.livePrices[pricingSymbol(token.symbol)]?.price;
  return { token, balance, amount, usd: price === undefined ? null : amount * price };
}

/**
 * Every advertised token the wallet holds across `chainIds`, highest USD value
 * first. Unpriced holdings follow the priced ones (an amount of one token says
 * nothing about another's worth), in list order. Unread and zero balances are
 * left out, so a failed read only shortens the section.
 */
export function heldTokens(
  chainIds: readonly SelectableChainId[],
  tokensByChain: ReadonlyMap<SelectableChainId, readonly Token[]>,
  wallet: PickerWallet,
  include: (token: Token) => boolean = () => true,
): HeldToken[] {
  const held = chainIds
    .flatMap((chainId) => tokensByChain.get(chainId) ?? [])
    .filter(include)
    .map((token) => heldToken(token, wallet))
    .filter((entry): entry is HeldToken => entry !== null);
  return held
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      if (a.entry.usd !== null && b.entry.usd !== null) return b.entry.usd - a.entry.usd;
      if (a.entry.usd !== null) return -1;
      if (b.entry.usd !== null) return 1;
      return a.index - b.index;
    })
    .map(({ entry }) => entry);
}
