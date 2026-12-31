/**
 * The card after a Buy: move the USDC to another token or network, or keep it.
 * One card and one main button in every state. The form is open only while
 * there is something to choose; after a failed quote it folds to one line, and
 * the pencil opens it again.
 *
 * Presentation only: provider and wallet signing material never enters here.
 */

import { useStepFocus } from "../stepFocus.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { tokenLabel, getExplorerTxUrl } from "@xochi/client";
import type { RampAction, RampMoney, RampSnapshot, XochiRampPreview } from "@xochi/client";
import { formatUnits } from "viem";
import type { ExtendedChainId } from "../../types/intent.js";
import { AddressValue } from "../../components/AddressValue.js";
import {
  DoneIcon,
  FailedIcon,
  IconButton,
  IconLink,
  PencilIcon,
  WarningIcon,
} from "../../components/Icons.js";
import { FlowArrow, ModeTag, RailMark, TokenMark } from "../../components/Marks.js";
import { clockLabel, StepProgress, type StepState } from "../../components/StepProgress.js";

export const moneyAmount = (money: RampMoney) =>
  formatUnits(BigInt(money.atomic), money.asset.decimals);

export interface MoveTarget {
  symbol: string;
  chainId: ExtendedChainId;
  /** What arrives, once a quote or a record gives it. */
  amount?: string;
}

export interface MoveProgress {
  steps: number;
  step: number;
  state: StepState;
  label: string;
  time?: ReactNode;
}

export interface MainButton {
  label: string;
  onClick(): void;
  disabled?: boolean;
}

export interface RampRouteStepsProps {
  snapshot: RampSnapshot;
  rail: { id: string; label: string };
  received: RampMoney;
  target?: MoveTarget;
  mode: "Public" | "Stealth";
  /** Someone else's Stealth address, while this page still holds it. */
  recipientValue?: string;
  preview?: XochiRampPreview;
  /** The command under way, if any. */
  pending?: RampAction;
  /** Shown instead of a quote or a Confirm: wallet, network or Stealth setup first. */
  setup?: MainButton;
  setupNote?: string;
  quoteDisabled?: boolean;
  /** The destination form; without one there is nothing to choose. */
  form?: ReactNode;
  /** Whether what is chosen is complete, so the form may fold. */
  formReady?: boolean;
  /** Set while the wallet is asked or the money is on its way. */
  progress?: MoveProgress;
  authorize?: MainButton;
  /** A Stealth move that ends in a claim: how to get there. */
  claim?: { onOpen?: () => void; note?: string };
  /** The payee is someone else, who alone can claim it. */
  payeeOther?: boolean;
  transaction?: { chainId: number; hash: string };
  note?: string;
  onAction(action: RampAction): void;
  /** Leave the finished purchase. */
  onDone?: () => void;
}

export function RampRouteSteps({
  snapshot,
  rail,
  received,
  target,
  mode,
  recipientValue,
  preview,
  pending,
  setup,
  setupNote,
  quoteDisabled,
  form,
  formReady = false,
  progress,
  authorize,
  claim,
  payeeOther = false,
  transaction,
  note,
  onAction,
  onDone,
}: RampRouteStepsProps) {
  const [editing, setEditing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const heading = useRef<HTMLParagraphElement>(null);
  const state = snapshot.xochi?.state ?? "not_started";
  const reviewing = state === "action_required" && preview !== undefined;
  useEffect(() => {
    if (!reviewing) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [reviewing, preview]);
  // A new quote answers the choice: the form folds until it is asked for again.
  useEffect(() => setEditing(false), [preview, state]);
  // A state change moves focus to its title, never on the first render.
  const shown = useRef(state);
  const card = useRef<HTMLElement>(null);
  const acting = pending !== undefined;
  const focusLatest = useRef<(acted: boolean) => void>(() => {});
  focusLatest.current = useStepFocus(card, heading);
  useEffect(() => {
    if (shown.current === state) return;
    shown.current = state;
    focusLatest.current(acting);
  }, [state, acting]);
  if (snapshot.peer.state !== "completed" || snapshot.peer.payout_state === "held") return null;

  const busy = pending !== undefined;
  const can = (action: RampAction) =>
    !busy && (!snapshot.xochi || snapshot.allowed_actions.includes(action));
  const amount = moneyAmount(received);
  const railMark = <RailMark id={rail.id} label={rail.label} prefix="Paid with" />;
  const base = <TokenMark symbol="USDC" chainId={8453} />;
  const targetMark = target && <TokenMark symbol={target.symbol} chainId={target.chainId} />;
  const recipient = mode === "Stealth" && recipientValue && (
    <AddressValue value={recipientValue} label="Stealth address" boxed />
  );
  const main = (button: MainButton) => (
    <button
      type="button"
      className="submit-btn send-cta"
      disabled={button.disabled}
      onClick={button.onClick}
    >
      {button.label}
    </button>
  );
  const quote = (label: string): MainButton => ({
    label: pending === "approve_route" || pending === "recover_route" ? "Getting quote…" : label,
    disabled: quoteDisabled || !can(state === "failed" ? "recover_route" : "approve_route"),
    onClick: () => onAction(state === "failed" ? "recover_route" : "approve_route"),
  });
  const keep = (
    <button
      type="button"
      className="send-secondary"
      disabled={!can("skip_route")}
      onClick={() => onAction("skip_route")}
    >
      Keep USDC
    </button>
  );
  const check = (
    <button
      type="button"
      className="submit-btn send-cta"
      disabled={!can("check_status")}
      onClick={() => onAction("check_status")}
    >
      {pending === "check_status" ? "Checking…" : "Check status"}
    </button>
  );
  const done = onDone && (
    <button type="button" className="send-secondary" onClick={onDone}>
      New purchase
    </button>
  );
  const framed = (children: ReactNode) => (
    <section ref={card} className="move-card" aria-label="Move">
      {children}
      {note && (
        <p className="move-card__note" role="status">
          {note}
        </p>
      )}
    </section>
  );

  if (state === "skipped")
    return framed(
      <>
        <p className="flow-line" ref={heading} tabIndex={-1} role="status">
          {railMark}
          <FlowArrow />
          {base}
          <span>{amount} USDC in wallet</span>
        </p>
        {onDone && main({ label: "New purchase", onClick: onDone })}
      </>,
    );

  if (state === "completed") {
    const got = `${target?.amount ?? ""} ${tokenLabel(target?.symbol ?? "")}`.trim();
    const claiming = mode === "Stealth" && !payeeOther;
    return framed(
      <>
        <p className="flow-line" ref={heading} tabIndex={-1} role="status">
          {railMark}
          <FlowArrow />
          {targetMark}
          <span>
            {got} {claiming ? "to claim" : payeeOther ? "sent" : "received"}
          </span>
        </p>
        <StepProgress name="Move" steps={1} step={0} state="done" label="Done" hideLabel />
        <p className="flow-line flow-line--meta">
          <ModeTag mode={mode} />
          {/* A Stealth ending never links its payment: the link would name it. */}
          {mode === "Public" && transaction && (
            <IconLink
              label="View transaction"
              href={getExplorerTxUrl(
                transaction.chainId as Parameters<typeof getExplorerTxUrl>[0],
                transaction.hash,
              )}
            />
          )}
        </p>
        {recipient}
        {payeeOther && <p className="move-card__note">Only the recipient can claim it.</p>}
        {claiming && claim?.note && <p className="move-card__note">{claim.note}</p>}
        <div className="move-card__actions">
          {claiming && claim?.onOpen && main({ label: "Open Claim", onClick: claim.onOpen })}
          {claiming && claim?.onOpen
            ? done
            : onDone && main({ label: "New purchase", onClick: onDone })}
        </div>
      </>,
    );
  }

  if (progress)
    return framed(
      <>
        <p className="flow-line">
          {base}
          <span>{amount}</span>
          <FlowArrow />
          {targetMark}
          {target?.amount && <span>{target.amount}</span>}
          <ModeTag mode={mode} />
        </p>
        {recipient}
        <StepProgress name="Move" {...progress} />
        {authorize && main(authorize)}
        {progress.state === "slow" && check}
      </>,
    );

  if (state === "in_doubt" || state === "processing")
    return framed(
      <>
        <p className="move-card__title" ref={heading} tabIndex={-1} role="alert">
          <span className="tone-warn">
            <WarningIcon />
          </span>
          {amount} USDC may have moved
        </p>
        <p className="move-card__note">Check before sending again.</p>
        <StepProgress
          name="Move"
          steps={3}
          step={0}
          state="doubt"
          label={`${amount} USDC may have moved`}
          hideLabel
        />
        <p className="flow-line">
          {railMark}
          <FlowArrow />
          {targetMark}
          <ModeTag mode={mode} />
        </p>
        {check}
      </>,
    );

  const failed = state === "failed";
  const open = form !== undefined && (editing || !formReady || (!failed && !reviewing));
  const left = preview ? Date.parse(preview.expiresAt) - Math.max(now, Date.now()) : 0;
  const expired = reviewing && left <= 0;
  const edit = form !== undefined && !open && (
    <IconButton label="Edit" disabled={busy} onClick={() => setEditing(true)}>
      <PencilIcon />
    </IconButton>
  );
  return framed(
    <>
      {failed && (
        <>
          <p className="move-card__title" ref={heading} tabIndex={-1} role="alert">
            <span className="tone-bad">
              <FailedIcon />
            </span>
            {snapshot.xochi?.failure_code === "approval_rejected"
              ? "Declined in wallet"
              : "Move failed"}
          </p>
          <StepProgress
            name="Move"
            steps={3}
            step={0}
            state="failed"
            label="Move failed"
            hideLabel
          />
          <p className="flow-line">
            {railMark}
            <FlowArrow />
            {base}
            <span>{amount} USDC in wallet</span>
          </p>
        </>
      )}
      {reviewing && !open && (
        <p className="flow-line" ref={heading} tabIndex={-1}>
          {railMark}
          <span>{amount} USDC</span>
          <FlowArrow />
          {targetMark}
          <span>{moneyAmount(preview.receive)}</span>
        </p>
      )}
      {reviewing && !open && (
        <p className="flow-line flow-line--meta">
          <ModeTag mode={mode} />
          {edit}
        </p>
      )}
      {!failed && (!reviewing || open) && (
        <p className="flow-line">
          {railMark}
          <span>{amount} USDC bought</span>
          <span className="tone-ok">
            <DoneIcon />
          </span>
        </p>
      )}
      {failed && !open && target && (
        <p className="flow-line">
          <span>Move to</span>
          {targetMark}
          <ModeTag mode={mode} />
          {edit}
        </p>
      )}
      {open ? form : recipient}
      {expired && !open ? (
        <p className="move-card__title" role="status">
          <span className="tone-warn">
            <WarningIcon />
          </span>
          Quote expired
        </p>
      ) : (
        reviewing && !open && <p className="move-card__note">Exact amount or full refund.</p>
      )}
      {setupNote && <p className="move-card__note">{setupNote}</p>}
      <div className="move-card__actions">
        {setup ? (
          main({ ...setup, disabled: setup.disabled || busy })
        ) : reviewing && !open && !expired ? (
          <button
            type="button"
            className="submit-btn send-cta"
            aria-label="Confirm move"
            disabled={!can("execute_route") || quoteDisabled}
            onClick={() => onAction("execute_route")}
          >
            Confirm{" "}
            <span className="tx-preview-timer" aria-hidden="true">
              {clockLabel(left)}
            </span>
          </button>
        ) : (
          main(quote(failed || expired ? "New quote" : "Get quote"))
        )}
        {keep}
      </div>
    </>,
  );
}
