import { formatRampTime } from "../availability/model.js";
import type { ReactNode } from "react";
import type { RampLegState, XochiRampPreview } from "@xochi/client";
import { chainName } from "../../pages/send/addressSend.js";
import { routeMoney } from "../route/RampRouteSteps.js";
export function OfframpRouteReview({
  status,
  preview,
  receipt,
  busy,
  authorized,
  onAction,
  note,
  children,
}: {
  status: RampLegState;
  preview?: XochiRampPreview;
  receipt: string;
  busy?: boolean;
  authorized: boolean;
  onAction(action: "quote" | "execute" | "check" | "balance"): void;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <section className="send-review" aria-label="Cash-out review">
      <h4>1. Route to Base</h4>
      <p>Two separate steps. Peer fills are estimates and can arrive in parts.</p>
      {children}
      {preview && (
        <dl className="send-review__facts">
          <dt>You pay</dt>
          <dd>
            {routeMoney(preview.pay)}
            {preview.pay.asset.kind === "crypto" &&
              ` on ${chainName(Number(preview.pay.asset.chain_id.slice(7)))}`}
          </dd>
          <dt>You get</dt>
          <dd>{routeMoney(preview.receive)} on Base</dd>
          <dt>Recipient</dt>
          <dd className="send-review__mono">{preview.recipient}</dd>
          <dt>Expires</dt>
          <dd>{formatRampTime(preview.expiresAt)}</dd>
        </dl>
      )}
      {status === "failed" && <p role="alert">Route failed. Peer not started.</p>}
      {["not_started", "action_required", "failed"].includes(status) && (
        <button
          className="send-secondary"
          disabled={busy || !authorized}
          onClick={() => onAction("quote")}
        >
          New quote
        </button>
      )}
      {status === "action_required" && (
        <button
          className="submit-btn send-cta"
          disabled={busy || !authorized || !preview || Date.parse(preview.expiresAt) <= Date.now()}
          onClick={() => onAction("execute")}
        >
          Route to Base
        </button>
      )}
      {["processing", "in_doubt"].includes(status) && (
        <>
          <p role="status">
            {status === "processing" ? "Confirming…" : "Status unknown. Check first."} Cash out not
            started
          </p>
          <button
            type="button"
            className="send-secondary"
            disabled={busy}
            onClick={() => onAction("check")}
          >
            Check status
          </button>
        </>
      )}
      {status === "completed" && (
        <>
          <p>Route receipt: {receipt}</p>
          <button
            type="button"
            className="send-secondary"
            disabled={busy}
            onClick={() => onAction("balance")}
          >
            Check balance
          </button>
        </>
      )}
      <h4>2. Cash out</h4>
      <p>Waits for step 1</p>
      {note && <p role="status">{note}</p>}
    </section>
  );
}
