/**
 * OnrampSteps
 *
 * Everything after the wallet approval of a Peer onramp: payment, capture,
 * fulfillment and status. Shared by the live purchase (BuyOnramp) and by a
 * purchase resumed after a reload or a return from Peer (ResumeOnramp), so both
 * paths offer exactly the same actions for the same snapshot.
 *
 * An `in_doubt` leg offers only "Check status"; payment and
 * fulfillment actions render only while the leg is `action_required`. Focus
 * moves to the current step's heading whenever the step changes and when the
 * user returns to this tab from the Peer extension or app.
 */

import { useEffect, useRef, useState } from "react";
import type { RampClient, RampSnapshot } from "@xochi/client";
import { InfoPopover } from "../../components/InfoPopover.js";
import { buildQrSvg } from "../../lib/qr.js";
import { formatRampTime } from "../availability/model.js";
import type { PeerOnrampRuntime } from "./onramp.js";
import { peerPaymentGuide } from "./paymentGuide.js";
import { TxReceipt } from "./TxReceipt.js";
import { isUserRejection } from "../../lib/signFailure.js";

export interface OnrampStepsProps {
  runtime: PeerOnrampRuntime;
  client: RampClient;
  snapshot: RampSnapshot;
  onSnapshot: (next: RampSnapshot) => void;
  /** Lowercase wallet the operation is bound to. */
  wallet: string;
  /** Currently connected wallet; any other wallet cannot continue the operation. */
  connected?: string;
  /** Whether the wallet approval happened (false only for a failed pre-submission approve). */
  submitted: boolean;
  /** When Peer first reported the payout held (ISO); drives the release estimate. */
  heldSince?: string;
  /** Set when this view was rebuilt from local state after a reload or a lost runtime. */
  resumed?: boolean;
  /** The exact amount to pay, every provider decimal (e.g. "25.996971 USD"). Never rounded. */
  pay?: string;
  /** The public Base transaction that signaled the intent: the shareable receipt. */
  transaction?: string;
  /** Told when an action (a wallet prompt, a cancel, a status read) starts and ends. */
  onBusy?: (busy: boolean) => void;
}

const HOLD_MS = 14 * 24 * 60 * 60 * 1000;
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

function stepTitle(
  snapshot: RampSnapshot,
  phase: string | undefined,
  cancelled: boolean,
  cancelling: boolean,
): string {
  const peer = snapshot.peer;
  // What the chain shows comes first: a cancel that lost to a payment says so.
  if (peer.payout_state === "held") return "Payout held";
  if (peer.state === "completed") return "Purchase complete";
  if (cancelled) return "Cancelled";
  if (cancelling) return "Cancelling";
  if (peer.state === "in_doubt") return "Status unknown";
  if (peer.state === "failed") return "Not completed";
  if (peer.state === "action_required" && phase === "payment") return "Pay";
  if (peer.state === "action_required" && phase === "finalize") return "Confirm in wallet";
  if (peer.state === "action_required" && phase === "capture") return "Checking payment";
  return "In progress";
}

export function OnrampSteps({
  runtime,
  client,
  snapshot,
  onSnapshot,
  wallet,
  connected,
  submitted,
  heldSince,
  resumed,
  pay,
  transaction,
  onBusy,
}: OnrampStepsProps) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  // From the wallet prompt on (a cancel may be broadcast): no pay instructions.
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    onBusy?.(busy || cancelling);
  }, [busy, cancelling, onBusy]);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = snapshot.operation_id;
  const phase = runtime.phase(id);
  const rail = runtime.rail(id);
  const peer = snapshot.peer;
  const otherWallet = connected !== undefined && connected.toLowerCase() !== wallet;
  const cancelled = runtime.cancelled(id);
  const title = stepTitle(snapshot, phase, cancelled, cancelling || runtime.cancelPending(id));

  useEffect(() => {
    heading.current?.focus();
  }, [title]);
  useEffect(() => {
    // Returning from the Peer extension or app: restore focus to this step.
    const back = () => {
      if (document.visibilityState !== "visible") return;
      heading.current?.focus();
      // Back from the payment app, the buyer may have paid: disarm the cancel.
      setConfirmingCancel(false);
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, []);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setNote("");
    try {
      await task();
    } catch {
      setNote("Peer check failed. Check status.");
    } finally {
      setBusy(false);
    }
  }
  const context = () => ({
    expected_revision: snapshot.revision,
    idempotency_key: crypto.randomUUID(),
  });
  /**
   * This view captured the payment: confirming it on Base follows on its own
   * (the wallet prompt opens without another click). Once per capture; a
   * failure leaves "Confirm payment" as the way forward.
   */
  const autoFinalize = useRef(false);
  useEffect(() => {
    if (
      !autoFinalize.current ||
      busy ||
      otherWallet ||
      peer.state !== "action_required" ||
      phase !== "finalize"
    )
      return;
    autoFinalize.current = false;
    void run(async () => onSnapshot(await client.interact(id, {}, context())));
  });
  const checkStatus = () =>
    void run(async () => {
      // A resumed purchase's instructions: one wallet signature, only from this click.
      await runtime.revealPayment(id);
      if (rail) await runtime.checkReadiness(rail);
      onSnapshot(await client.recover(id, "peer", "check_status", context()));
    });

  const recipient = runtime.paymentRecipient(id);
  // Paying is the consent: the rules sit one tap away, never a checkbox.
  const guide = recipient && rail && pay ? peerPaymentGuide(rail, pay, recipient) : undefined;
  const canCancel = runtime.canCancel(id);
  const cancelPending = runtime.cancelPending(id) || (cancelling && !cancelled);
  /**
   * Cancel is irreversible and forfeits a payment already made, so it takes a
   * second, explicit "I haven't paid" press (the only extra click in Buy).
   */
  const cancel = () => {
    if (!confirmingCancel) {
      setConfirmingCancel(true);
      return;
    }
    setConfirmingCancel(false);
    setBusy(true);
    setNote("");
    void (async () => {
      try {
        // One wallet transaction; the closed (or, unconfirmed, in-doubt) state then
        // goes through the client like any status read, so S4 records it.
        await runtime.cancelPurchase(id, () => setCancelling(true));
        onSnapshot(await client.recover(id, "peer", "check_status", context()));
      } catch (error) {
        setNote(isUserRejection(error) ? "Not cancelled." : "Cancel failed. Check status.");
        if (!runtime.cancelPending(id)) setCancelling(false);
      } finally {
        setBusy(false);
      }
    })();
  };
  const cancelButton = (
    <>
      {confirmingCancel && (
        <span id={`${id}-cancel-hint`}>
          {resumed
            ? "Only if you haven’t paid: a payment already sent is lost."
            : "Only if you haven’t paid."}
        </span>
      )}
      <button
        type="button"
        className="onramp-steps__cancel"
        disabled={otherWallet || busy}
        aria-describedby={confirmingCancel ? `${id}-cancel-hint` : undefined}
        onClick={cancel}
      >
        {confirmingCancel ? "Yes, cancel" : "Cancel order"}
      </button>
    </>
  );
  const expiresAt = runtime.expiresAt(id);
  const release = heldSince ? new Date(Date.parse(heldSince) + HOLD_MS) : undefined;
  const canAct = !otherWallet && !busy;

  const expiredAfterSignal =
    peer.state === "failed" && peer.failure_code === "quote_expired" && submitted;
  let status: string;
  if (peer.payout_state === "held")
    status = `Held by Peer up to 14 days. ${
      release ? `Est. release ${formatRampTime(release, true)} (UTC). ` : ""
    }Not guaranteed.`;
  else if (peer.state === "completed") status = "USDC received";
  else if (cancelled) status = "Order cancelled. Don’t pay.";
  else if (cancelPending) status = "Cancel sent. Don’t pay. Check status.";
  else if (peer.state === "in_doubt") status = "Status unknown. Don’t pay again.";
  else if (peer.state === "failed")
    status =
      peer.failure_code === "quote_expired" && !submitted
        ? "Quote expired. Nothing sent."
        : peer.failure_code === "quote_expired"
          ? "Closed (cancelled or expired). Paid already? Contact Peer support. No protocol refund."
          : peer.recoverable
            ? "Failed. Check status or recover."
            : submitted
              ? "Not completed. Contact Peer support."
              : "Not started. Nothing sent.";
  else if (peer.state === "action_required")
    status =
      phase === "capture"
        ? "Peer is checking payment"
        : phase === "finalize"
          ? "Confirm in wallet"
          : "Pay to continue";
  else if (peer.state === "refunded") status = "Funds returned";
  else status = "Waiting for Peer";

  return (
    <section className="onramp-steps" aria-label="Purchase progress">
      <h4 ref={heading} tabIndex={-1} className="onramp-steps__title">
        {title}
      </h4>
      {otherWallet && <p role="alert">Reconnect {short(wallet)} to continue</p>}
      {transaction && <TxReceipt hash={transaction} label="Purchase transaction" />}
      {peer.state === "action_required" && phase === "payment" && !cancelPending && !cancelled && (
        <>
          {resumed && <p>Paid already? Don’t pay again. Capture it in Peer.</p>}
          {recipient ? (
            <div className="onramp-guide__line">
              {pay ? `Pay exactly ${pay} to ${recipient}` : `Pay the exact amount to ${recipient}`}
              {guide?.link && <PaymentLink link={guide.link} app={guide.app} />}
            </div>
          ) : (
            <p>No payment details. Don’t pay. Check status.</p>
          )}
          {guide && (
            <div className="onramp-guide__line">
              {guide.summary}
              <InfoPopover label="Payment rules" align="start">
                <p>Paying any other way, or late, can lose your money: no refund.</p>
                <ul className="onramp-guide__rules">
                  {guide.rules.map((rule) => (
                    <li key={rule.text} data-kind={rule.kind}>
                      <span aria-hidden="true">{rule.kind === "do" ? "✓" : "✕"}</span> {rule.text}
                    </li>
                  ))}
                </ul>
              </InfoPopover>
            </div>
          )}
          {expiresAt !== undefined && (
            <div className="onramp-guide__line">
              Pay by {formatRampTime(expiresAt)}, or no refund.
              {canCancel && cancelButton}
            </div>
          )}
          {recipient && (
            <button
              type="button"
              disabled={!canAct}
              onClick={() => {
                // authenticate must execute synchronously in this user gesture.
                if (!runtime.openFromGesture(id)) {
                  setNote("Peer not ready");
                  return;
                }
                autoFinalize.current = true;
                void run(async () => {
                  try {
                    onSnapshot(await client.interact(id, {}, context()));
                  } finally {
                    // Armed only by a capture Peer accepted: anything else disarms it.
                    if (runtime.phase(id) !== "finalize") autoFinalize.current = false;
                  }
                });
              }}
            >
              Capture payment in Peer
            </button>
          )}
        </>
      )}
      {peer.state === "action_required" && phase === "finalize" && (
        <button
          type="button"
          disabled={!canAct}
          onClick={() => void run(async () => onSnapshot(await client.interact(id, {}, context())))}
        >
          Confirm payment
        </button>
      )}
      {(snapshot.allowed_actions.includes("check_status") ||
        (peer.state === "failed" && peer.recoverable)) && (
        <button type="button" disabled={!canAct} onClick={checkStatus}>
          Check status
        </button>
      )}
      {canCancel && !(peer.state === "action_required" && expiresAt !== undefined) && (
        <div className="onramp-guide__line">Not paying? {cancelButton}</div>
      )}
      {snapshot.allowed_actions.includes("recover_peer") && (
        <button
          type="button"
          disabled={!canAct}
          onClick={() =>
            void run(async () =>
              onSnapshot(await client.recover(id, "peer", "recover_peer", context())),
            )
          }
        >
          {
            // An expired, signaled purchase: the warning above stays, and only the
            // buyer can say nothing was paid. That closes it for a new purchase.
            expiredAfterSignal ? "Didn’t pay. Close" : "Recover"
          }
        </button>
      )}
      {/* While a step is asked for, its heading says it: the line is for screen readers. */}
      <p role="status" className={peer.state === "action_required" ? "sr-only" : undefined}>
        {status}
      </p>
      {note && <p role="status">{note}</p>}
    </section>
  );
}

/** The rail's payment link, with its QR code for paying from a phone. */
function PaymentLink({ link, app }: { link: string; app: string }) {
  const qr = buildQrSvg(link);
  return (
    <>
      <a href={link} target="_blank" rel="noopener noreferrer">
        Open in {app}
      </a>
      <InfoPopover label="Payment QR code" align="start">
        <svg
          className="onramp-guide__qr"
          viewBox={`0 0 ${qr.size} ${qr.size}`}
          role="img"
          aria-label={`QR code for ${link}`}
        >
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.path} fill="#000" shapeRendering="crispEdges" />
        </svg>
      </InfoPopover>
    </>
  );
}
