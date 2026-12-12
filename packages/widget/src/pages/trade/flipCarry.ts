/**
 * What the pay field holds after the direction flip.
 *
 * The quote API prices exact input only: `/api/intent/quote` takes
 * `from_amount` and has no exact-output request. So the amount the user
 * entered can only ever sit in the pay field, and a flip re-denominates it:
 *
 *  - the entered token comes back to the pay side: the entry, verbatim;
 *  - the entered token moves to the receive side: the payout last quoted for
 *    the entry on this pair, as the new input (the nearest exact-input
 *    equivalent of "receive the entered amount");
 *  - nothing quoted for the entry yet: an empty field. The entry is kept, so
 *    flipping back restores it; a bare number is never carried into a token
 *    it was not entered or quoted in.
 *
 * The output of the quote on screen is NEVER fed back in as an entry. That
 * was the drift: each flip quoted the previous output, net of fees, so the
 * amounts crept down a little on every press.
 */

import type { QuoteResponse } from "../../types/intent.js";
import type { Token } from "../../types/intent.js";
import { formatTokenAmount, parseTokenAmount } from "../../utils/format.js";

/** A chain and token, as one comparable key. */
export const legKey = (chainId: number | string, token: Pick<Token, "address">): string =>
  `${chainId}:${token.address.toLowerCase()}`;

/** The pay amount as entered, with the leg it was entered on. */
export interface AmountEntry {
  key: string;
  text: string;
}

/** The payout quoted for an entry, on the pair it was quoted for. */
export interface EntryPayout {
  fromKey: string;
  toKey: string;
  /** Destination base units. */
  toAmount: string;
}

export interface FlipCarryInput {
  entry: AmountEntry | null;
  payout: EntryPayout | null;
  /** The pay leg before the flip. */
  fromKey: string;
  /** The pay leg after the flip (the old receive leg). */
  nextFromKey: string;
  fromDecimals: number;
  nextFromDecimals: number;
  /** The quote on screen and the input it was requested at. */
  quote: Pick<QuoteResponse, "canSolve" | "toAmount"> | null;
  quotedFromAmount: string | null;
}

export interface FlipCarry {
  /** The pay field after the flip. */
  text: string;
  /** The payout to keep for the entry (refreshed from the quote on screen). */
  payout: EntryPayout | null;
}

const baseUnits = (text: string, decimals: number): string | null => {
  try {
    const units = parseTokenAmount(text, decimals);
    return units > 0n ? units.toString() : null;
  } catch {
    return null;
  }
};

export function flipCarry(input: FlipCarryInput): FlipCarry {
  const { entry, fromKey, nextFromKey, quote } = input;
  let payout = input.payout;
  if (entry === null) return { text: "", payout: null };

  // The quote on screen prices the entry: it is the freshest payout for it.
  if (
    entry.key === fromKey &&
    quote?.canSolve === true &&
    quote.toAmount !== "" &&
    quote.toAmount !== "0" &&
    input.quotedFromAmount !== null &&
    input.quotedFromAmount === baseUnits(entry.text, input.fromDecimals)
  ) {
    payout = { fromKey, toKey: nextFromKey, toAmount: quote.toAmount };
  }

  if (entry.key === nextFromKey) return { text: entry.text, payout };
  if (entry.key === fromKey && payout?.fromKey === fromKey && payout.toKey === nextFromKey) {
    return {
      text: formatTokenAmount(BigInt(payout.toAmount), input.nextFromDecimals, 6),
      payout,
    };
  }
  return { text: "", payout };
}
