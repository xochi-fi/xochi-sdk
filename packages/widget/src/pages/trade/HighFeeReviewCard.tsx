import { useEffect, useState } from "react";
import type { UseIntentReturn } from "../../hooks/useIntent.js";
import type { QuoteResponse, Token } from "../../types/intent.js";
import { tokenLabel } from "@xochi/client";
import {
  formatTokenAmount,
  payoutDisplayDecimals,
  payoutFieldDecimals,
} from "../../utils/format.js";

export function highFeeTerms(quote: QuoteResponse, origin: Token, destination: Token) {
  const { fromAmount, toAmount, minToAmount, estimatedGasCost } = quote;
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
    return `${display(value, token.decimals, payoutDisplayDecimals(value, token.decimals))} ${tokenLabel(token.symbol)}`;
  };
  const payout = BigInt(toAmount);
  return {
    pay: format(fromAmount, origin),
    feeUsd: `$${estimatedGasCost}`,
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
  classicSend,
  candidateD = false,
  saysPay = false,
  highFeeReview,
  reviewedTerms,
  acknowledge,
  signIn,
  loading,
  dismiss,
}: {
  /** Less what its From and To cards show just above, and side by side. */
  candidateD?: boolean;
  classicSend?: boolean;
  /** From does not show the reviewed amount: the one to receive was typed. */
  saysPay?: boolean;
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
  const signInFailed = reviewSignIn?.review === highFeeReview && reviewSignIn.state === "failed";
  const notNow = (
    <button type="button" className="btn btn--secondary high-fee-review__action" onClick={dismiss}>
      Not now
    </button>
  );
  return (
    <div className={`decline-guidance ${candidateD ? "high-fee-review" : ""}`.trim()}>
      {(candidateD || classicSend) && signInFailed ? (
        <p className="decline-guidance__title high-fee-review__failed" role="status">
          Sign-in failed. Try again.
        </p>
      ) : (
        <p className="decline-guidance__title">High fee for this small transfer</p>
      )}
      <dl className="high-fee-review__terms">
        {candidateD ? (
          <>
            {saysPay && (
              <div>
                <dt>You pay</dt>
                <dd>{reviewedTerms.pay}</dd>
              </div>
            )}
            <div>
              <dt>All-in fee</dt>
              <dd>{reviewedTerms.feeUsd}</dd>
            </div>
            <div>
              <dt>Minimum</dt>
              <dd>{reviewedTerms.minimum}</dd>
            </div>
          </>
        ) : (
          <>
            {(!classicSend || saysPay) && (
              <>
                <dt>You pay</dt>
                <dd>{reviewedTerms.pay}</dd>
              </>
            )}
            <dt>All-in fee</dt>
            <dd>{reviewedTerms.feeUsd}</dd>
            {!classicSend && (
              <>
                <dt>You receive</dt>
                <dd>{reviewedTerms.receive}</dd>
              </>
            )}
            <dt>Minimum</dt>
            <dd>{reviewedTerms.minimum}</dd>
          </>
        )}
      </dl>
      {!candidateD && !classicSend && signInFailed && (
        <p role="status">Sign-in failed. Try again.</p>
      )}
      {candidateD && notNow}
      <button
        type="button"
        className="btn btn--primary high-fee-review__action"
        data-sign-in={classicSend && highFeeReview.needsSignIn ? "" : undefined}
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
            : "I understand, continue"}
      </button>
      {!candidateD && notNow}
    </div>
  );
}
