/**
 * The verified terms of a firm long-tail quote (SPEC §2.3), as rows on the
 * confirm surface. Every value comes from `@xochi/signer`'s
 * `VerifiedLongTailQuote` (`intent.longTailTerms`), never from the raw quote:
 * the proceeds amount is scaled by the allowlisted decimals and named by the
 * registry symbol, the payout leg and seller are the ones the Permit2 witness
 * was recomputed from. Copy is kept to a few words per row (owner rule).
 */

import type { VerifiedLongTailQuote } from "@xochi/signer";
import { formatTokenAmount, payoutDisplayDecimals, safeBigInt } from "../utils/format.js";
import { shortAddress } from "../lib/tokenAddress.js";

export const LONG_TAIL_COPY = {
  sale: "Sale",
  atLeast: "At least ",
  paidInSale: "Paid in sale",
  to: " to ",
  order: "Order",
  atomicSale: "Atomic sale",
  solverFronted: "Solver fronted",
  seller: "Seller",
  permit2Expires: "Permit2 expires",
} as const;

/** A device clock time, `9:40 PM`. */
function clock(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString(undefined, { timeStyle: "short" });
}

export function LongTailTerms({ terms }: { terms: VerifiedLongTailQuote }) {
  const { minSaleProceeds, proceedsFloor, atomicSale } = terms;
  const minOut = formatTokenAmount(safeBigInt(minSaleProceeds.amount), minSaleProceeds.decimals, 6);
  const payout = atomicSale && atomicSale.payout !== "0" ? safeBigInt(atomicSale.payout) : null;
  return (
    <>
      <div className="tx-preview-fee-row">
        <span>{LONG_TAIL_COPY.sale}</span>
        <span>
          {LONG_TAIL_COPY.atLeast}
          {minOut} {proceedsFloor.symbol}
        </span>
      </div>
      {atomicSale && payout !== null && (
        <div className="tx-preview-fee-row">
          <span>{LONG_TAIL_COPY.paidInSale}</span>
          <span>
            {formatTokenAmount(
              payout,
              proceedsFloor.payoutDecimals,
              payoutDisplayDecimals(payout, proceedsFloor.payoutDecimals),
            )}{" "}
            {proceedsFloor.symbol}
            {LONG_TAIL_COPY.to}
            {shortAddress(atomicSale.recipient)}
          </span>
        </div>
      )}
      <div className="tx-preview-fee-row">
        <span>{LONG_TAIL_COPY.order}</span>
        <span>
          {terms.executionOrder === "atomic_sale"
            ? LONG_TAIL_COPY.atomicSale
            : LONG_TAIL_COPY.solverFronted}
        </span>
      </div>
      <div className="tx-preview-fee-row">
        <span>{LONG_TAIL_COPY.seller}</span>
        <span title={terms.seller}>{shortAddress(terms.seller)}</span>
      </div>
      <div className="tx-preview-fee-row">
        <span>{LONG_TAIL_COPY.permit2Expires}</span>
        <span>{clock(terms.pull.deadline)}</span>
      </div>
    </>
  );
}
