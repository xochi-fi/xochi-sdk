import { useRef } from "react";
import { getExplorerTxUrl, type SelectableChainId } from "@xochi/client";
import { chainName } from "../addressSend.js";
import { Amount } from "./Amount.js";
import { STEALTH_SEND_COPY as COPY } from "./copy.js";
import { BackButton } from "./BackButton.js";
import { AssetMark, useFocusOnOpen } from "./Logos.js";
import { formatAmount, type TokenInfo } from "./rows.js";
import { ShortAddress } from "./ShortAddress.js";
import type { SentTo } from "./useStealthQuote.js";

interface Money {
  amount: bigint;
  info: TokenInfo;
  chainId: number;
}

export type SendScreen =
  | ({ kind: "sending"; offline: boolean } & Money)
  | ({ kind: "sent"; to: SentTo; txHash?: string } & Money)
  | { kind: "not_sent"; feeTaken?: bigint; info: TokenInfo };

/** "Sent 20 USDC" with the token and network logos, and the network for screen readers. */
function Title({ word, money }: { word: string; money: Money }) {
  return (
    <>
      {word} <AssetMark symbol={money.info.symbol} chainId={money.chainId} />
      <Amount amount={money.amount} info={money.info} />
      <span className="sr-only">, {chainName(money.chainId)}</span>
    </>
  );
}

function Recipient({ to }: { to: SentTo }) {
  if (to.kind === "address")
    return (
      <div className="stealth-send__to">
        <span className="stealth-send__note">{COPY.to}</span>
        <ShortAddress value={to.address} />
      </div>
    );
  return (
    <p className="stealth-send__note">
      {COPY.sentTo(to.kind === "mine" ? COPY.myWallet : to.label)}
    </p>
  );
}

export function StealthSendStatus({
  screen,
  focus = false,
  onBack,
  onRetry,
}: {
  screen: SendScreen;
  /** Move focus to the heading on open. */
  focus?: boolean;
  onBack: () => void;
  onRetry: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnOpen(heading, focus);
  if (screen.kind === "sending")
    return (
      <section className="stealth-send" aria-labelledby="stealth-sending-title">
        <div className="stealth-send__head">
          <BackButton onClick={onBack} />
          <h2
            id="stealth-sending-title"
            className="stealth-send__title"
            tabIndex={-1}
            ref={heading}
          >
            <Title word={COPY.sending} money={screen} />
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
        <h2
          id="stealth-sent-title"
          className="stealth-send__title"
          role="status"
          tabIndex={-1}
          ref={heading}
        >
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
          <Title word={COPY.sentWord} money={screen} />
        </h2>
        <Recipient to={screen.to} />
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
        <h2 id="stealth-not-sent-title" className="stealth-send__title" tabIndex={-1} ref={heading}>
          {COPY.notSent}
        </h2>
      </div>
      <p className="stealth-send__note" role="alert">
        {screen.feeTaken !== undefined && screen.feeTaken > 0n
          ? COPY.stillHereMinus(formatAmount(screen.feeTaken, screen.info))
          : COPY.stillHere}
      </p>
      <button type="button" className="submit-btn send-cta stealth-send__cta" onClick={onRetry}>
        {COPY.tryAgain}
      </button>
    </section>
  );
}
