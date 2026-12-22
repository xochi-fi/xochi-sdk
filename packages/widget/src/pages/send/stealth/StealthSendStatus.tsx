import { getExplorerTxUrl, type SelectableChainId } from "@xochi/client";
import { STEALTH_SEND_COPY as COPY } from "./copy.js";
import { BackButton } from "./BackButton.js";

export type SendScreen =
  | { kind: "sending"; amount: string; offline: boolean }
  | { kind: "sent"; amount: string; to: string; chainId: number; txHash?: string }
  | { kind: "not_sent"; feeTaken?: string };

export function StealthSendStatus({
  screen,
  onBack,
  onRetry,
}: {
  screen: SendScreen;
  onBack: () => void;
  onRetry: () => void;
}) {
  if (screen.kind === "sending")
    return (
      <section className="stealth-send" aria-labelledby="stealth-sending-title">
        <div className="stealth-send__head">
          <BackButton onClick={onBack} />
          <h2 id="stealth-sending-title" className="stealth-send__title">
            {COPY.sendingTitle(screen.amount)}
          </h2>
        </div>
        <div className="stealth-send__progress" aria-hidden="true" />
        <p className="stealth-send__note" role="status">
          {screen.offline ? COPY.offline : COPY.dontSendAgain}
        </p>
      </section>
    );
  if (screen.kind === "sent") {
    const explorer =
      screen.txHash && getExplorerTxUrl(screen.chainId as SelectableChainId, screen.txHash);
    return (
      <section className="stealth-send" aria-labelledby="stealth-sent-title">
        <h2 id="stealth-sent-title" className="stealth-send__title" role="status">
          <svg
            className="stealth-send__check"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            aria-hidden="true"
          >
            <path d="m4 12 5 5L20 6" />
          </svg>
          {COPY.sentTitle(screen.amount)}
        </h2>
        <p className="stealth-send__note">{COPY.sentTo(screen.to)}</p>
        <button type="button" className="submit-btn send-cta stealth-send__cta" onClick={onBack}>
          {COPY.done}
        </button>
        {explorer && (
          <a className="stealth-send__link" href={explorer} target="_blank" rel="noreferrer">
            {COPY.view}
          </a>
        )}
      </section>
    );
  }
  return (
    <section className="stealth-send" aria-labelledby="stealth-not-sent-title">
      <div className="stealth-send__head">
        <BackButton onClick={onBack} />
        <h2 id="stealth-not-sent-title" className="stealth-send__title">
          {COPY.notSent}
        </h2>
      </div>
      <p className="stealth-send__note" role="alert">
        {COPY.stillHere}
        {screen.feeTaken && ` ${COPY.feeTaken(screen.feeTaken)}`}
      </p>
      <button type="button" className="submit-btn send-cta stealth-send__cta" onClick={onRetry}>
        {COPY.tryAgain}
      </button>
    </section>
  );
}
