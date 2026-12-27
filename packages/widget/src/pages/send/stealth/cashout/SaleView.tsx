import { useId, useRef } from "react";
import { StepProgress } from "../../../../components/StepProgress.js";
import { CASH_OUT_STEPS, cashOutProgress } from "../../../../ramp/offramp/model.js";
import { salePhase, saleSold, type SaleFacts } from "../../../../ramp/offramp/privateSale.js";
import { chainName } from "../../addressSend.js";
import { Amount } from "../Amount.js";
import { BackButton } from "../BackButton.js";
import { STEALTH_SEND_COPY as COPY } from "../copy.js";
import { AssetMark, useFocusOnOpen } from "../Logos.js";
import { SALE_USDC } from "./saleRows.js";

export type WithdrawState =
  | { status: "idle" | "working" }
  | { status: "refused"; words: string; retry: boolean }
  | { status: "ready"; fee: bigint; returns: bigint };

function saleProgress(facts: SaleFacts | null) {
  const phase = facts && salePhase(facts);
  if (!facts || !phase) return { step: 0, state: "running" as const, label: COPY.openingSale };
  const { timed: _timed, ...progress } = cashOutProgress(phase, 0, {
    deposited: saleSold(facts).toString(),
    filled: facts.filled,
    withdrawable: facts.unmatched,
    withdrawn: facts.withdrawn,
  });
  return progress;
}

/** One sale: where it is, and Withdraw for the part no buyer has reserved. */
export function SaleView({
  chainId,
  amount,
  facts,
  withdraw,
  canWithdraw,
  stopped = false,
  focus = false,
  onBack,
  onQuote,
  onWithdraw,
}: {
  chainId: number;
  /** What was put up for sale. */
  amount: bigint;
  facts: SaleFacts | null;
  withdraw: WithdrawState;
  /** False while the server takes no Withdraws. */
  canWithdraw: boolean;
  /** Already closed to new buyers; what is left is with a buyer. */
  stopped?: boolean;
  focus?: boolean;
  onBack: () => void;
  onQuote: () => void;
  onWithdraw: () => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnOpen(heading, focus);
  const refused = withdraw.status === "refused" ? withdraw : null;
  const returnable = facts !== null && BigInt(facts.unmatched) > 0n;
  const unsold = facts !== null && BigInt(facts.remaining) > 0n && (returnable || !stopped);
  const action = returnable ? COPY.withdraw : COPY.stopSelling;
  return (
    <section className="stealth-send" aria-labelledby={`${id}-title`}>
      <div className="stealth-send__head">
        <BackButton onClick={onBack} />
        <h2 id={`${id}-title`} className="stealth-send__title" tabIndex={-1} ref={heading}>
          {COPY.selling} <AssetMark symbol={SALE_USDC.symbol} chainId={chainId} />
          <Amount amount={amount} info={SALE_USDC} />
          <span className="sr-only">, {chainName(chainId)}</span>
        </h2>
      </div>
      <StepProgress name={COPY.cashOut} steps={CASH_OUT_STEPS} {...saleProgress(facts)} />
      {returnable && !stopped && facts.ratePaused && (
        <p className="stealth-send__note" role="status">
          {COPY.ratePaused}
        </p>
      )}
      {withdraw.status === "working" && (
        <div
          className="stealth-send__progress"
          role="progressbar"
          aria-busy="true"
          aria-label={COPY.withdraw}
        />
      )}
      {refused && (
        <p className="stealth-send__error" role="alert">
          {refused.words}
        </p>
      )}
      {withdraw.status === "ready" && unsold && (
        <dl className="stealth-send__facts">
          <div>
            <dt>{COPY.fee}</dt>
            <dd>
              <Amount amount={withdraw.fee} info={SALE_USDC} />
            </dd>
          </div>
          {withdraw.returns > 0n && (
            <div>
              <dt>{COPY.returns}</dt>
              <dd>
                <Amount amount={withdraw.returns} info={SALE_USDC} />
              </dd>
            </div>
          )}
        </dl>
      )}
      {unsold && !canWithdraw && <p className="stealth-send__note">{COPY.tryLater}</p>}
      {unsold && canWithdraw && (
        <button
          type="button"
          className={`${withdraw.status === "ready" ? "submit-btn send-cta" : "send-secondary"} stealth-send__cta`}
          disabled={withdraw.status === "working" || (refused !== null && !refused.retry)}
          onClick={withdraw.status === "ready" ? onWithdraw : onQuote}
        >
          {refused?.retry ? COPY.tryAgain : action}
        </button>
      )}
    </section>
  );
}
