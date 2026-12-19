import { useEffect, useState } from "react";
import type { UseIntentReturn } from "../../hooks/useIntent.js";
import type { QuoteResponse, Token } from "../../types/intent.js";
import {
  formatTokenAmount,
  payoutDisplayDecimals,
  payoutFieldDecimals,
} from "../../utils/format.js";

export function highFeeTerms(quote: QuoteResponse, origin: Token, destination: Token) {
  const { feeBreakdown, feeDenomination, fromAmount, toAmount, minToAmount, estimatedGasCost } =
    quote;
  if (
    !fromAmount ||
    !/^[1-9][0-9]*$/.test(fromAmount) ||
    !/^[1-9][0-9]*$/.test(toAmount) ||
    !/^[1-9][0-9]*$/.test(minToAmount) ||
    BigInt(minToAmount) > BigInt(toAmount) ||
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(estimatedGasCost)
  )
    return null;
  // Truncated to the same precision as the quote headline, so never overstated;
  // a non-zero amount below that precision reads "<0.000001", never "0".
  const display = (value: bigint, decimals: number, places: number) => {
    const text = formatTokenAmount(value, decimals, places);
    return value > 0n && text === "0" ? `<${(1 / 10 ** places).toFixed(places)}` : text;
  };
  const format = (amount: string, token: Token) => {
    const value = BigInt(amount);
    return `${display(value, token.decimals, payoutDisplayDecimals(value, token.decimals))} ${token.symbol}`;
  };
  const payout = BigInt(toAmount);
  return {
    pay: format(fromAmount, origin),
    feeUsd: `$${estimatedGasCost}`,
    feeTotal:
      feeDenomination && feeBreakdown && /^(?:0|[1-9][0-9]*)$/.test(feeBreakdown.totalFee)
        ? format(feeBreakdown.totalFee, feeDenomination === "origin" ? origin : destination)
        : undefined,
    receive: format(toAmount, destination),
    minimum: format(minToAmount, destination),
    /** The reviewed payout for the panel's receive field (payoutFieldDecimals). */
    receiveField: display(
      payout,
      destination.decimals,
      payoutFieldDecimals(payout, destination.decimals),
    ),
  };
}

type HighFeeReview = NonNullable<UseIntentReturn["highFeeReview"]>;

export function HighFeeReviewCard({
  highFeeReview,
  reviewedTerms,
  acknowledge,
  signIn,
  loading,
  dismiss,
}: {
  highFeeReview: HighFeeReview;
  reviewedTerms: NonNullable<ReturnType<typeof highFeeTerms>>;
  acknowledge: UseIntentReturn["acknowledgeHighFee"];
  signIn: UseIntentReturn["signInForHighFeeReview"];
  loading: boolean;
  dismiss: () => void;
}) {
  const [expiredHighFeeReview, setExpiredHighFeeReview] = useState<typeof highFeeReview>();
  const [reviewSignIn, setReviewSignIn] = useState<{
    review: NonNullable<typeof highFeeReview>;
    state: "pending" | "failed";
  }>();
  useEffect(() => {
    if (!highFeeReview || highFeeReview.expiresAt === undefined) return;
    const timeout = setTimeout(
      () => setExpiredHighFeeReview(highFeeReview),
      Math.min(2_147_483_647, Math.max(0, highFeeReview.expiresAt * 1000 - Date.now())),
    );
    return () => clearTimeout(timeout);
  }, [highFeeReview]);
  return (
    <div className="decline-guidance">
      <p className="decline-guidance__title">High fee for this small transfer</p>
      <p className="decline-guidance__body">Allow high-fee quotes for this wallet for 90 days.</p>
      <dl className="high-fee-review__terms">
        <dt>You pay</dt>
        <dd>{reviewedTerms.pay}</dd>
        <dt>All-in fee</dt>
        <dd>{reviewedTerms.feeUsd}</dd>
        {reviewedTerms.feeTotal && (
          <>
            <dt>Fee breakdown total</dt>
            <dd>{reviewedTerms.feeTotal}</dd>
          </>
        )}
        <dt>You receive</dt>
        <dd>{reviewedTerms.receive}</dd>
        <dt>Minimum receive</dt>
        <dd>{reviewedTerms.minimum}</dd>
      </dl>
      <p className="decline-guidance__fineprint">You’ll confirm the trade separately.</p>
      {reviewSignIn?.review === highFeeReview && reviewSignIn.state === "failed" && (
        <p role="status">Sign-in did not finish. Try again to review this fee.</p>
      )}
      <button
        type="button"
        className="btn btn--primary btn--sm decline-guidance__cta"
        onClick={() => {
          if (!highFeeReview.needsSignIn) {
            acknowledge(highFeeReview);
            return;
          }
          setReviewSignIn({ review: highFeeReview, state: "pending" });
          void signIn(highFeeReview).then((ok) => {
            if (!ok) setReviewSignIn({ review: highFeeReview, state: "failed" });
          });
        }}
        disabled={
          loading || (reviewSignIn?.review === highFeeReview && reviewSignIn.state === "pending")
        }
      >
        {highFeeReview.needsSignIn
          ? "Sign in to review high fees"
          : expiredHighFeeReview === highFeeReview
            ? "Get a new quote"
            : "I understand – continue to review"}
      </button>
      <button type="button" className="btn btn--secondary btn--sm" onClick={dismiss}>
        Not now
      </button>
    </div>
  );
}
