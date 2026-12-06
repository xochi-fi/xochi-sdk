import { Receive } from "./Receive.js";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import type { ReactNode, Ref } from "react";
import type { SwapPrefill } from "../trade/SwapPanel.js";
import { SEND_DESTINATION_KINDS, type SendDestinationKind } from "../trade/WidgetTabs.js";
import type { SendRetryDraft } from "./sendRetry.js";
import { SendForm } from "./SendForm.js";

interface SendPanelProps {
  initialChain?: number;
  retry?: SendRetryDraft;
  onEditRetry?: () => void;
  active: boolean;
  receive: boolean;
  receiveFunds?: ReactNode;
  receiveReviewRequested?: boolean;
  onReceiveConnect?: () => void;
  onReceiveChange: (receive: boolean) => void;
  destinations?: readonly SendDestinationKind[];
  showQuote: boolean;
  quoteMount: Ref<HTMLDivElement>;
  onCloseQuote: () => void;
  onQuote: (order: Omit<SwapPrefill, "nonce">, recipient: ResolvedRecipient) => void;
  onConnectRequest?: () => void;
}

export function SendPanel({
  destinations = SEND_DESTINATION_KINDS,
  active,
  receive,
  receiveFunds,
  receiveReviewRequested,
  onReceiveConnect,
  onReceiveChange,
  showQuote,
  quoteMount,
  onCloseQuote,
  ...props
}: SendPanelProps) {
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
            aria-pressed={receive}
            onClick={() => onReceiveChange(true)}
          >
            Receive
          </button>
        </div>
      </div>
      <div className="send-card" hidden={receive || showQuote}>
        <SendForm
          key={props.retry?.nonce}
          destinations={destinations}
          {...props}
          active={active && !receive && !showQuote}
        />
      </div>
      <section className="send-quote" hidden={receive || !showQuote} aria-label="Send quote">
        <button type="button" className="send-secondary" onClick={onCloseQuote}>
          Back to Send
        </button>
        <div className="send-swap-mount" ref={quoteMount} />
      </section>
      {receive && (
        <div className="send-card" hidden={!active}>
          {receiveFunds}
          {active && (
            <Receive onConnect={onReceiveConnect} reviewRequested={receiveReviewRequested} />
          )}
        </div>
      )}
    </>
  );
}
