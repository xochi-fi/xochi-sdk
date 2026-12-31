/**
 * The verified sale of a firm long-tail quote (SPEC §2.3), as rows on the
 * confirm surface. Every value comes from `@xochi/signer`'s
 * `VerifiedLongTailQuote` (`intent.longTailTerms`), never from the raw quote:
 * the proceeds amount is scaled by the allowlisted decimals and named by the
 * registry symbol, and the in-sale payout and recipient are the ones the
 * Permit2 witness was recomputed from. Owner rule: these two rows only, a few
 * words each.
 */

import type { VerifiedLongTailQuote } from "@xochi/signer";
import { tokenLabel } from "@xochi/client";
import { formatTokenAmount, payoutDisplayDecimals, safeBigInt } from "../utils/format.js";
import { AddressValue } from "./AddressValue.js";

export const LONG_TAIL_COPY = {
  sale: "Sale",
  atLeast: "At least ",
  paidInSale: "Paid in sale",
  to: " to ",
} as const;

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
          {minOut} {tokenLabel(proceedsFloor.symbol)}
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
            {tokenLabel(proceedsFloor.symbol)}
            {LONG_TAIL_COPY.to}
            <AddressValue value={atomicSale.recipient} label="Sale recipient" copy={false} />
          </span>
        </div>
      )}
    </>
  );
}
