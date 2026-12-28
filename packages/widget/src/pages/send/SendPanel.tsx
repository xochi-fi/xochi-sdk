import { Receive } from "./Receive.js";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import { useLayoutEffect, useState, type ReactNode, type Ref } from "react";
import { StealthFundsSend, type StealthFundsSendProps } from "./StealthFundsSend.js";
import type { SwapPrefill } from "../trade/SwapPanel.js";
import { SEND_DESTINATION_KINDS, type SendDestinationKind } from "../trade/WidgetTabs.js";
import type { SendRetryDraft } from "./sendRetry.js";
import { SendForm } from "./SendForm.js";
import { useLook } from "../../hooks/useLook.js";

interface SendPanelProps {
  initialChain?: number;
  retry?: SendRetryDraft;
  onEditRetry?: () => void;
  active: boolean;
  receiveButton?: Ref<HTMLButtonElement>;
  receive: boolean;
  receiveFunds?: ReactNode;
  receiveReviewRequested?: boolean;
  onReceiveConnect?: () => void;
  onReceiveChange: (receive: boolean) => void;
  destinations?: readonly SendDestinationKind[];
  stealthFunds?: StealthFundsSendProps;
  showQuote: boolean;
  quoteMount: Ref<HTMLDivElement>;
  onCloseQuote: () => void;
  onQuote: (order: Omit<SwapPrefill, "nonce">, recipient: ResolvedRecipient) => void;
  onConnectRequest?: () => void;
}

export function SendPanel({
  destinations = SEND_DESTINATION_KINDS,
  active,
  receiveButton,
  receive,
  receiveFunds,
  receiveReviewRequested,
  onReceiveConnect,
  onReceiveChange,
  showQuote,
  stealthFunds,
  quoteMount,
  onCloseQuote,
  ...props
}: SendPanelProps) {
  const candidateD = useLook() === "candidate-d";
  const [funding, setFunding] = useState<"wallet" | "stealth">("wallet");
  const selected = stealthFunds?.selected;
  useLayoutEffect(() => {
    if (selected) setFunding("stealth");
  }, [selected]);
  const canSendStealthFunds = !!stealthFunds && destinations.includes("address") && !props.retry;
  const fromStealth = canSendStealthFunds && funding === "stealth";
  return (
    <>
      <div className="widget-bar">
        <div
          className="order-type-toggle widget-tabs trade-modes"
          role="group"
          aria-label="Send or receive"
        >
          <button
            type="button"
            className={`type-btn widget-tabs__tab ${!receive ? "active" : ""}`}
            aria-pressed={!receive}
            onClick={() => onReceiveChange(false)}
          >
            Send
          </button>
          <button
            type="button"
            className={`type-btn widget-tabs__tab ${receive ? "active" : ""}`}
            ref={receiveButton}
            aria-pressed={receive}
            onClick={() => onReceiveChange(true)}
          >
            Receive
          </button>
        </div>
      </div>
      {canSendStealthFunds && !receive && !showQuote && (
        <div className="widget-bar">
          {/* Candidate D names the second choice where it is made. */}
          {candidateD && (
            <span className="send-source-label" aria-hidden="true">
              Pay with
            </span>
          )}
          <div
            className="order-type-toggle widget-tabs trade-modes"
            role="group"
            aria-label="Funding source"
          >
            <button
              type="button"
              className={`type-btn widget-tabs__tab ${!fromStealth ? "active" : ""}`}
              aria-pressed={!fromStealth}
              onClick={() => setFunding("wallet")}
            >
              Wallet
            </button>
            <button
              type="button"
              className={`type-btn widget-tabs__tab ${fromStealth ? "active" : ""}`}
              aria-pressed={fromStealth}
              onClick={() => setFunding("stealth")}
            >
              Stealth funds
            </button>
          </div>
        </div>
      )}
      <div className="send-card" hidden={receive || showQuote || fromStealth}>
        <SendForm
          key={props.retry?.nonce}
          destinations={destinations}
          {...props}
          active={active && !receive && !showQuote && !fromStealth}
        />
      </div>
      {stealthFunds && fromStealth && active && !receive && !showQuote && (
        <div className="send-card">
          <StealthFundsSend onShare={() => onReceiveChange(true)} {...stealthFunds} />
        </div>
      )}
      <section className="send-quote" hidden={receive || !showQuote} aria-label="Send quote">
        <button type="button" className="send-secondary send-quote__back" onClick={onCloseQuote}>
          {/* A phone shows "Back" on the recipient card's line (phone.css). */}
          Back <span className="send-quote__back-rest">to Send</span>
        </button>
        <div className="send-swap-mount" ref={quoteMount} />
      </section>
      {receive && (
        <div className="send-card" hidden={!active}>
          {receiveFunds}
          {active && (
            <Receive
              compact={candidateD}
              onConnect={onReceiveConnect}
              reviewRequested={receiveReviewRequested}
            />
          )}
        </div>
      )}
    </>
  );
}
