import { useId, useRef } from "react";
import { chainName } from "../../addressSend.js";
import { Amount } from "../Amount.js";
import { BackButton } from "../BackButton.js";
import { STEALTH_SEND_COPY as COPY } from "../copy.js";
import { AssetMark, useFocusOnOpen } from "../Logos.js";
import { formatAmount } from "../rows.js";
import { SALE_USDC } from "./saleRows.js";

export type CashoutScreen = { chainId: number; amount: bigint; withdraw: boolean } & (
  | { kind: "signing"; offline: boolean }
  | { kind: "failed"; feeTaken: bigint }
  /** Withdrawn only: an opened sale has its own screen. */
  | { kind: "done" }
);

/** The moments around a signed cash-out or Withdraw: under way, failed, or withdrawn. */
export function CashoutStatus({
  screen,
  focus = false,
  onBack,
  onRetry,
}: {
  screen: CashoutScreen;
  focus?: boolean;
  onBack: () => void;
  onRetry: () => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnOpen(heading, focus);
  const { withdraw } = screen;
  if (screen.kind === "failed") {
    const kept = screen.feeTaken > 0n ? formatAmount(screen.feeTaken, SALE_USDC) : null;
    return (
      <section className="stealth-send" aria-labelledby={`${id}-title`}>
        <div className="stealth-send__head">
          <BackButton onClick={onBack} />
          <h2 id={`${id}-title`} className="stealth-send__title" tabIndex={-1} ref={heading}>
            {withdraw ? COPY.notWithdrawn : COPY.notCashedOut}
          </h2>
        </div>
        <p className="stealth-send__note" role="alert">
          {withdraw ? COPY.stillSelling : kept ? COPY.stillHereMinus(kept) : COPY.stillHere}
        </p>
        <button type="button" className="submit-btn send-cta stealth-send__cta" onClick={onRetry}>
          {COPY.tryAgain}
        </button>
      </section>
    );
  }
  const done = screen.kind === "done";
  const word = done ? COPY.withdrawn : withdraw ? COPY.withdrawing : COPY.cashingOut;
  const wait = withdraw
    ? [COPY.dontWithdrawAgain, COPY.offlineWithdraw]
    : [COPY.dontCashOutAgain, COPY.offlineCashOut];
  return (
    <section className="stealth-send" aria-labelledby={`${id}-title`}>
      <div className="stealth-send__head">
        {!done && <BackButton onClick={onBack} />}
        <h2
          id={`${id}-title`}
          className="stealth-send__title"
          tabIndex={-1}
          ref={heading}
          {...(done && { role: "status" })}
        >
          {word} <AssetMark symbol={SALE_USDC.symbol} chainId={screen.chainId} />
          <Amount amount={screen.amount} info={SALE_USDC} />
          <span className="sr-only">, {chainName(screen.chainId)}</span>
        </h2>
      </div>
      {screen.kind === "signing" ? (
        <>
          <div className="stealth-send__progress" aria-hidden="true" />
          <p className="stealth-send__note" role="status">
            {wait[screen.offline ? 1 : 0]}
          </p>
        </>
      ) : (
        <button type="button" className="submit-btn send-cta stealth-send__cta" onClick={onBack}>
          {COPY.done}
        </button>
      )}
    </section>
  );
}
