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
 * moves to the progress line whenever the step changes and when the user
 * returns to this tab from the Peer extension or app.
 *
 * While Peer or Base is the one to act, the status is read again on a timer.
 * That read never opens the wallet: only "Check status" may ask for a signature.
 */

import { truncateAddress } from "../../utils/format.js";
import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import type { RampClient, RampSnapshot } from "@xochi/client";
import { AddressValue } from "../../components/AddressValue.js";
import { InfoPopover } from "../../components/InfoPopover.js";
import { IconButton, IconLink, QrIcon, RefreshIcon } from "../../components/Icons.js";
import { FlowArrow, RailMark, TokenMark } from "../../components/Marks.js";
import { Elapsed, StepProgress, type StepState } from "../../components/StepProgress.js";
import { buildQrSvg } from "../../lib/qr.js";
import { formatRampDay, formatRampTime, railName } from "../availability/model.js";
import { RampFacts, RAMP_PRIVACY_SUMMARY } from "../availability/RampDisclosure.js";
import { useStepFocus } from "../stepFocus.js";
import type { CaptureBlocker, PeerOnrampRuntime, PeerSetupCode } from "./onramp.js";
import { peerPayable, peerPaymentGuide } from "./paymentGuide.js";
import { paymentMissText } from "./paymentMiss.js";
import { EXTENSION_SETUP, setupMessage } from "./setupCopy.js";
import { baseTxUrl } from "./TxReceipt.js";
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
  /**
   * The quote's exact fiat, every provider decimal (e.g. "25.996971 USD"). The
   * step shows it rounded UP to whole cents, the amount a payment app can send.
   */
  pay?: string;
  /** The public Base transaction that signaled the intent: the shareable receipt. */
  transaction?: string;
  /** Told when an action (a wallet prompt, a cancel, a status read) starts and ends. */
  onBusy?: (busy: boolean) => void;
  /** The payment app and the USDC amount, drawn above the bar. */
  flow?: { rail: { id: string; label: string }; receive: string };
  /** When the wallet approval started (ISO): the steps count from it. */
  since?: string;
}

/** Four steps: the order, the payment, Peer's check, the release on Base. */
export const BUY_STEPS = 4;
/** How often a wait on Peer or Base is read again. */
export const STATUS_CHECK_MS = 30_000;
const HOLD_MS = 14 * 24 * 60 * 60 * 1000;
const short = (address: string) => truncateAddress(address);

/** `[app] → [USDC on Base] 25 USDC`: what this purchase turns into what. */
export function BuyFlowLine({
  rail,
  receive,
  children,
}: {
  rail: { id: string; label: string };
  receive: string;
  /** Icon buttons at the end of the line. */
  children?: ReactNode;
}) {
  return (
    // A div: its tools may hold an (i), whose panel is block content.
    <div className="flow-line">
      <RailMark id={rail.id} label={rail.label} prefix="Paid with" />
      <FlowArrow />
      <TokenMark symbol="USDC" chainId={8453} />
      <span>{receive}</span>
      {children && <span className="flow-line__tools">{children}</span>}
    </div>
  );
}

interface BuyProgress {
  step: number;
  state: StepState;
  label: string;
}

function buyProgress(
  snapshot: RampSnapshot,
  phase: string | undefined,
  o: { cancelled: boolean; cancelling: boolean; submitted: boolean; pay?: string },
): BuyProgress {
  const peer = snapshot.peer;
  // What the chain shows comes first: a cancel that lost to a payment says so.
  if (peer.payout_state === "held") return { step: 3, state: "slow", label: "Held by Peer" };
  if (peer.state === "completed") return { step: 3, state: "done", label: "USDC received" };
  if (o.cancelled) return { step: 1, state: "stopped", label: "Order cancelled" };
  if (o.cancelling) return { step: 1, state: "doubt", label: "Cancel sent" };
  switch (peer.state) {
    case "in_doubt":
      return { step: 1, state: "doubt", label: "Payment unconfirmed" };
    case "failed":
      if (peer.failure_code === "quote_expired")
        return o.submitted
          ? { step: 1, state: "failed", label: "Cancelled or expired" }
          : { step: 0, state: "failed", label: "Quote expired" };
      return {
        step: o.submitted ? 1 : 0,
        state: "failed",
        label: o.submitted ? "Purchase not completed" : "Not started",
      };
    case "refunded":
      return { step: 1, state: "stopped", label: "Funds returned" };
    case "action_required":
      if (phase === "capture") return { step: 2, state: "running", label: "Checking payment" };
      if (phase === "choose") return { step: 2, state: "waiting", label: "Pick your payment" };
      if (phase === "finalize") return { step: 2, state: "waiting", label: "Confirm in wallet" };
      return {
        step: 1,
        state: "waiting",
        label: o.pay ? `Pay exactly ${o.pay}` : "Pay the exact amount",
      };
    default:
      return { step: 3, state: "running", label: "Releasing USDC" };
  }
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
  flow,
  since,
}: OnrampStepsProps) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  /** What the Peer extension needs before Capture can open it (`checkReadiness`). */
  const [setup, setSetup] = useState<PeerSetupCode>();
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  // From the wallet prompt on (a cancel may be broadcast): no pay instructions.
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    onBusy?.(busy || cancelling);
  }, [busy, cancelling, onBusy]);
  const heading = useRef<HTMLParagraphElement>(null);
  const id = snapshot.operation_id;
  // The runtime's own steps (choose -> payment) change without a new snapshot.
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  /** Back from "Pick your payment": the buyer may already have paid. */
  const [backFromChoose, setBackFromChoose] = useState(false);
  const phase = runtime.phase(id);
  const rail = runtime.rail(id);
  const peer = snapshot.peer;
  const otherWallet = connected !== undefined && connected.toLowerCase() !== wallet;
  const cancelled = runtime.cancelled(id);
  // What a payment app can send: the quote rounded up to whole cents (3.09119 -> 3.10 USD).
  const payable = pay ? peerPayable(pay) : undefined;
  const send = payable ? `${payable.amount} ${payable.currency}` : pay;
  const progress = buyProgress(snapshot, phase, {
    cancelled,
    cancelling: cancelling || runtime.cancelPending(id),
    submitted,
    pay: send,
  });
  const title = progress.label;
  const latest = useRef(snapshot);
  latest.current = snapshot;

  const card = useRef<HTMLElement>(null);
  /** The last step change came from the buyer, not from a timed read. */
  const acted = useRef(true);
  const focusStep = useStepFocus(card, heading);
  const focusLatest = useRef(focusStep);
  focusLatest.current = focusStep;
  useEffect(() => {
    focusLatest.current(acted.current);
  }, [title]);
  useEffect(() => {
    // Returning from the Peer extension or app: restore focus to this step.
    const back = () => {
      if (document.visibilityState !== "visible") return;
      focusLatest.current(true);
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
    acted.current = true;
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
    expected_revision: latest.current.revision,
    idempotency_key: crypto.randomUUID(),
  });
  /**
   * This view captured the payment: confirming it on Base follows on its own
   * (the wallet prompt opens without another click). Once per capture; a
   * wallet no leaves "Confirm payment" as the way forward, and a payment Peer
   * does not accept goes back to "Capture again".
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
  const reading = useRef<Promise<void> | undefined>(undefined);
  const publish = useRef(onSnapshot);
  publish.current = onSnapshot;
  // A read that lands after the buyer left (or dismissed the purchase) is
  // dropped: storing it would bring a dismissed purchase back.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Read on while others act: Peer, Base, or the buyer in Peer's own app (an
  // order finished there settles here without a press).
  const waitsOnOthers =
    (peer.state === "processing" ||
      peer.state === "in_doubt" ||
      (peer.state === "action_required" && phase === "payment")) &&
    snapshot.allowed_actions.includes("check_status");
  useEffect(() => {
    if (!waitsOnOthers || busy || otherWallet) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible" || reading.current) return;
      // Read-only: no payment details asked for and no wallet prompt. A read
      // that finds nothing new, or fails, changes nothing: only the buyer's own
      // check may say "Payment unconfirmed".
      reading.current = runtime
        .hasNews(id)
        .then(async (news) => {
          if (!news) return;
          const next = await client.recover(id, "peer", "check_status", {
            expected_revision: latest.current.revision,
            idempotency_key: crypto.randomUUID(),
          });
          if (!mounted.current) return;
          acted.current = false;
          publish.current(next);
        })
        .catch(() => {})
        .finally(() => {
          reading.current = undefined;
        });
    }, STATUS_CHECK_MS);
    return () => clearInterval(timer);
  }, [waitsOnOthers, busy, otherWallet, client, runtime, id]);
  const checkStatus = () =>
    void run(async () => {
      await reading.current;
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
    acted.current = true;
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
            ? "Only if you haven’t paid, in any currency: a sent payment is lost."
            : "Only if you haven’t paid, in any currency."}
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
  const paying = peer.state === "action_required" && phase === "payment";
  const release = heldSince ? new Date(Date.parse(heldSince) + HOLD_MS) : undefined;
  const canAct = !otherWallet && !busy;
  const app = rail ? railName({ rail: { id: rail, label: rail } }) : "your app";
  // Why no payment was found (or Peer refused the one picked), in words, with
  // a mail to Peer support that carries the order link.
  const miss = runtime.paymentMiss(id);
  const missText =
    miss && send
      ? paymentMissText(miss, send, app, runtime.paymentRecipient(id) || undefined)
      : undefined;
  const support = missText
    ? runtime.supportLink(id, `${missText} Expected ${send} to the seller in ${app}.`)
    : undefined;
  const choosing = peer.state === "action_required" && phase === "choose";
  const choices = choosing ? runtime.paymentChoices(id) : [];
  /** Opens the Peer extension: call directly in the click handler, before any await. */
  const capture = () => {
    const blocker = runtime.captureBlocker(id);
    if (blocker !== undefined || !runtime.openFromGesture(id)) {
      explainBlocker(blocker);
      return;
    }
    setSetup(undefined);
    autoFinalize.current = true;
    void run(async () => {
      try {
        onSnapshot(await client.interact(id, {}, context()));
      } finally {
        // Armed only by a capture Peer accepted: anything else disarms it.
        if (runtime.phase(id) !== "finalize") autoFinalize.current = false;
      }
    });
  };
  /** The buyer's pick is the proof: confirming it in the wallet follows at once. Once per pick. */
  const picking = useRef(false);
  const choose = (key: string) => {
    if (picking.current || runtime.phase(id) !== "choose") return;
    picking.current = true;
    void run(async () => {
      try {
        const picked = runtime.choosePayment(id, key);
        if (runtime.phase(id) !== "finalize") return onSnapshot(picked);
        onSnapshot(await client.interact(id, {}, context()));
      } finally {
        picking.current = false;
      }
    });
  };
  /**
   * Why Capture did not open Peer, in words. A stale readiness check (the
   * buyer spent a while paying) is checked again at once: the buyer presses
   * Capture again, since Peer opens only from a press.
   */
  function explainBlocker(blocker: CaptureBlocker | undefined) {
    if (blocker === "stale" || blocker === undefined) {
      if (!rail) return setNote("Check status.");
      setNote("Checking Peer…");
      void runtime.checkReadiness(rail).then(
        (code) => {
          setSetup(code);
          setNote(code ? "" : "Peer ready. Press Capture again.");
        },
        (error: unknown) => {
          console.warn(
            "[xochi-widget] Peer readiness check failed",
            error instanceof Error ? error.name : "unknown",
          );
          setNote("Peer check failed. Press Capture again.");
        },
      );
      return;
    }
    if (blocker === "capturing") return setNote(`Peer is open. Sign in to ${app} there.`);
    if (blocker === "expired") return setNote("The order expired.");
    if (blocker === "no_recipient" || blocker === "not_payable") return setNote("Check status.");
    setNote("");
    setSetup(blocker);
  }
  // While the buyer can capture, keep Peer's readiness fresh (every 20 s, and
  // on coming back to this tab), so Capture opens the extension however long
  // paying took, and a missing or disconnected extension shows before paying.
  const canCapture = paying || choosing;
  useEffect(() => {
    if (!canCapture || !rail) return;
    let live = true;
    const check = () =>
      void runtime.checkReadiness(rail).then(
        (code) => {
          if (!live) return;
          setSetup(code);
          // A "Peer ready" from an earlier press no longer holds.
          if (code) setNote("");
        },
        (error: unknown) =>
          console.warn(
            "[xochi-widget] Peer readiness check failed",
            error instanceof Error ? error.name : "unknown",
          ),
      );
    const back = () => {
      if (document.visibilityState === "visible") check();
    };
    check();
    const timer = setInterval(check, 20_000);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [canCapture, rail, runtime]);
  /** Fixes what the extension needs, from this press, then checks again. */
  const fixSetup = () =>
    void run(async () => {
      if (!rail) return;
      if (setup === "peer_extension_connection") await runtime.connectFromGesture();
      const code = await runtime.checkReadiness(rail);
      setSetup(code);
      if (!code) setNote("Peer ready.");
    });

  const expiredAfterSignal =
    peer.state === "failed" && peer.failure_code === "quote_expired" && submitted;
  // One line under the bar, only where its label does not already say it.
  let status: string | undefined;
  if (peer.payout_state === "held")
    status = release
      ? `Est. release ${formatRampDay(release)}. Not guaranteed.`
      : "Up to 14 days. Not guaranteed.";
  else if (peer.state === "completed") status = undefined;
  else if (cancelled) status = "Don’t pay.";
  else if (cancelPending) status = "Don’t pay. Check status.";
  else if (peer.state === "in_doubt") status = "Don’t pay again.";
  else if (peer.state === "action_required" && phase === "capture")
    status = `Sign in to ${app} in the tab Peer opened.`;
  else if (peer.state === "failed")
    status = expiredAfterSignal
      ? "Paid already? No refund."
      : !submitted
        ? "Nothing sent."
        : peer.recoverable
          ? "Check status or recover."
          : undefined;
  let time: ReactNode;
  if (paying && expiresAt !== undefined)
    time = (
      <>
        by <time dateTime={new Date(expiresAt).toISOString()}>{formatRampTime(expiresAt)}</time>
      </>
    );
  else if (progress.state === "running" && since) time = <Elapsed since={Date.parse(since)} />;
  const checkable =
    snapshot.allowed_actions.includes("check_status") ||
    (peer.state === "failed" && peer.recoverable);
  // One main button: the step's own action first, a status check when there is none.
  const receipt = transaction && baseTxUrl(transaction);
  const checkIsMain =
    peer.state !== "action_required" && !snapshot.allowed_actions.includes("recover_peer");

  return (
    <section ref={card} className="onramp-steps" aria-label="Purchase progress">
      {flow && (
        <BuyFlowLine {...flow}>
          {receipt && <IconLink label="View transaction" href={receipt} />}
          {/* A phone hides the locked amount and its (i) while under way
              (phone.css): Buy's disclosures stay one tap away here. */}
          <InfoPopover label="Buy disclosures" className="onramp-steps__disclosures">
            <p>{RAMP_PRIVACY_SUMMARY.onramp}</p>
            <RampFacts direction="onramp" />
          </InfoPopover>
          {checkable && !checkIsMain && (
            <IconButton
              label={busy ? "Checking…" : "Check status"}
              disabled={!canAct}
              onClick={checkStatus}
            >
              <RefreshIcon />
            </IconButton>
          )}
        </BuyFlowLine>
      )}
      <StepProgress name="Buy" steps={BUY_STEPS} {...progress} time={time} labelRef={heading} />
      {status && (
        <p className="move-card__note" role="status">
          {status}
        </p>
      )}
      {otherWallet && <p role="alert">Reconnect {short(wallet)} to continue</p>}
      {/* Mounted while the buyer can capture, so a change is announced. */}
      {canCapture && !cancelPending && !cancelled && (
        <div className={setup ? "ramp-setup" : "ramp-setup ramp-setup--idle"}>
          <p role="status" className={setup ? undefined : "sr-only"}>
            {setup ? setupMessage(setup) : ""}
          </p>
          {setup && EXTENSION_SETUP.has(setup) && (
            <button type="button" className="send-secondary" disabled={!canAct} onClick={fixSetup}>
              {setup === "peer_extension_connection" ? "Connect Peer extension" : "Check again"}
            </button>
          )}
        </div>
      )}
      {peer.state === "action_required" && phase === "payment" && !cancelPending && !cancelled && (
        <>
          {(resumed || backFromChoose) && <p>Paid already? Don’t pay again. Capture it in Peer.</p>}
          {recipient ? (
            // The amount (large) beside the account: both copyable, one row.
            <div className="onramp-guide__pay">
              {guide && (
                <AddressValue
                  value={`${guide.amount} ${guide.currency}`}
                  short={`${guide.amount} ${guide.currency}`}
                  copyValue={guide.amount}
                  label="Amount"
                  copyLabel={`Copy amount ${guide.amount}`}
                  boxed
                />
              )}
              <AddressValue value={recipient} label="Account" copyLabel="Copy account" boxed />
            </div>
          ) : (
            <p>No payment details. Don’t pay. Check status.</p>
          )}
          {/* The warning in one line with the rules behind its (i); the app link and its QR
              below. The rules open over the rows above, never over Capture. */}
          <div className="onramp-guide__how">
            <p className="move-card__note tone-warn onramp-guide__warn">
              {guide
                ? `${guide.currency} only.${guide.link ? " No card." : ""} Late: no refund.`
                : "Late: no refund."}
            </p>
            {guide && (
              <div className="onramp-guide__line onramp-guide__tools">
                {guide.link && <PaymentLink link={guide.link} app={guide.app} />}
                <InfoPopover label="Payment rules" align="end" className="onramp-guide__rules-info">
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
          </div>
          {recipient && (
            <button
              type="button"
              className="submit-btn send-cta"
              disabled={!canAct}
              // authenticate must execute synchronously in this user gesture.
              onClick={capture}
            >
              Capture payment in Peer
            </button>
          )}
        </>
      )}
      {choosing && (
        <>
          {missText && <p className="move-card__note tone-warn">{missText}</p>}
          {choices.length > 0 && (
            <fieldset className="onramp-choices">
              <legend>Tap yours to confirm in wallet.</legend>
              {choices.map((choice) => (
                <button
                  key={choice.key}
                  type="button"
                  className="onramp-choice"
                  disabled={!canAct}
                  onClick={() => choose(choice.key)}
                >
                  <span className="onramp-choice__amount">
                    {choice.amount} {choice.currency}
                  </span>
                  <span className="onramp-choice__meta">
                    {formatRampTime(choice.at)}
                    {choice.payee ? ` · ${choice.payee}` : ""}
                  </span>
                </button>
              ))}
            </fieldset>
          )}
          <div className="onramp-guide__line">
            {choices.length > 0 && "Not listed?"}
            <button
              type="button"
              className="onramp-steps__cancel"
              disabled={!canAct}
              onClick={capture}
            >
              Capture again
            </button>
            {runtime.canBackToPayment(id) && (
              <button
                type="button"
                className="onramp-steps__cancel"
                disabled={!canAct}
                onClick={() => {
                  // Back to the amount and the account, to pay (or pay the right one).
                  if (runtime.backToPayment(id)) {
                    setNote("");
                    setBackFromChoose(true);
                    refresh();
                  }
                }}
              >
                Payment details
              </button>
            )}
            {support && <SupportLink href={support} />}
          </div>
        </>
      )}
      {!choosing && missText && peer.state !== "completed" && peer.state !== "action_required" && (
        <div className="onramp-guide__line">
          <p className="move-card__note tone-warn">{missText}</p>
          {support && <SupportLink href={support} />}
        </div>
      )}
      {peer.state === "action_required" && phase === "finalize" && (
        <button
          type="button"
          className="submit-btn send-cta"
          disabled={!canAct}
          onClick={() => void run(async () => onSnapshot(await client.interact(id, {}, context())))}
        >
          Confirm payment
        </button>
      )}
      {checkable && (checkIsMain || !flow) && (
        <button
          type="button"
          className={checkIsMain ? "submit-btn send-cta" : "send-secondary"}
          disabled={!canAct}
          onClick={checkStatus}
        >
          {busy && checkIsMain ? "Checking…" : "Check status"}
        </button>
      )}
      {canCancel && (
        <div className="onramp-guide__line">
          {!confirmingCancel && "Not paying?"} {cancelButton}
        </div>
      )}
      {snapshot.allowed_actions.includes("recover_peer") && (
        <button
          type="button"
          className="send-secondary"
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
      {note && <p role="status">{note}</p>}
    </section>
  );
}

/** Peer support, by mail, with the order link and the issue filled in. */
function SupportLink({ href }: { href: string }) {
  return (
    <a className="onramp-support" href={href} target="_blank" rel="noopener noreferrer">
      Email Peer support
    </a>
  );
}

/** The rail's payment link, with its QR code for paying from a phone. */
function PaymentLink({ link, app }: { link: string; app: string }) {
  const qr = buildQrSvg(link);
  return (
    <>
      <a className="onramp-pay-link" href={link} target="_blank" rel="noopener noreferrer">
        Open in {app}
      </a>
      <InfoPopover
        label="Payment QR code"
        align="end"
        icon={<QrIcon />}
        className="onramp-guide__qr-toggle"
      >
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
