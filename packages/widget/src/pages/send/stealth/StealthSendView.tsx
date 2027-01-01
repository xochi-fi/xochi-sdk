import { tokenLabel } from "@xochi/client";
import { useId, useRef } from "react";
import { chainName } from "../addressSend.js";
import { StealthInvite } from "../StealthInvite.js";
import { BackButton } from "./BackButton.js";
import { Amount } from "./Amount.js";
import { passing, refusalWords, STEALTH_SEND_COPY as COPY } from "./copy.js";
import { HoldToSend } from "./HoldToSend.js";
import { AssetMark, useFocusOnOpen } from "./Logos.js";
import type { SendableRow } from "./rows.js";
import { ShortAddress } from "./ShortAddress.js";
import type { QuoteState } from "./useStealthQuote.js";

export interface StealthSendViewProps {
  row: SendableRow;
  input: string;
  mine: boolean;
  state: QuoteState;
  /** Move focus to the heading on open. */
  focus?: boolean;
  /** The address field's id (the form focuses it on Try again). */
  fieldId?: string;
  onBack: () => void;
  onEdit: (value: string) => void;
  onMine: () => void;
  onPaste: () => void;
  onRetry?: () => void;
  onSend: () => void;
}

export function StealthSendView({
  row,
  input,
  mine,
  state,
  focus = false,
  fieldId,
  onBack,
  onEdit,
  onMine,
  onPaste,
  onRetry,
  onSend,
}: StealthSendViewProps) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useFocusOnOpen(heading, focus);
  const ready = state.status === "ready" ? state : null;
  const route = ready?.quote.route;
  const plain = route?.kind === "plain" ? route.target : null;
  const warning = plain?.own ? COPY.linksWallet : plain?.paidBefore ? COPY.linksLast : null;
  const problem =
    state.status === "not_found"
      ? COPY.notFound
      : state.status === "cant_send"
        ? COPY.cantSend
        : state.status === "cant_pay"
          ? COPY.cantPay
          : state.status === "refused"
            ? refusalWords(state.refusal)
            : null;
  const retry = state.status === "refused" && passing(state.refusal) && onRetry ? onRetry : null;

  return (
    <section className="stealth-send" aria-labelledby={`${id}-title`}>
      <div className="stealth-send__head">
        <BackButton onClick={onBack} />
        <h2 id={`${id}-title`} className="stealth-send__title" tabIndex={-1} ref={heading}>
          <span className="sr-only">{COPY.send}</span>{" "}
          <AssetMark symbol={row.info.symbol} chainId={row.chainId} />
          <Amount amount={row.amount} info={row.info} />
          <span className="sr-only">, {chainName(row.chainId)}</span>
        </h2>
      </div>
      <div
        className={`stealth-send__input${state.status === "not_found" ? " stealth-send__input--bad" : ""}`}
      >
        <input
          ref={field}
          id={fieldId ?? `${id}-field`}
          className="send-field__control"
          aria-label={COPY.placeholder}
          placeholder={COPY.placeholder}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={mine ? COPY.myWallet : input}
          aria-invalid={state.status === "not_found" || undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
          aria-busy={state.status === "looking" || undefined}
          onChange={(event) => onEdit(event.target.value)}
        />
        <button
          type="button"
          className="send-secondary send-icon-button"
          aria-label={COPY.paste}
          onClick={onPaste}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <rect x="8" y="2" width="8" height="4" rx="1" />
            <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
          </svg>
        </button>
      </div>
      {state.status === "looking" && (
        <div
          className="stealth-send__progress"
          role="progressbar"
          aria-busy="true"
          aria-labelledby={fieldId ?? `${id}-field`}
        />
      )}
      <div aria-live="polite" className="stealth-send__match">
        {route?.kind === "one_time" && <p className="stealth-send__ok">{COPY.newAddress}</p>}
        {plain && <ShortAddress value={plain.address} />}
      </div>
      {problem && (
        <p id={`${id}-problem`} className="stealth-send__error" role="alert">
          {problem}
        </p>
      )}
      {ready && (
        <dl className="stealth-send__facts">
          <div>
            <dt>{COPY.fee}</dt>
            <dd>
              {ready.quote.fee === 0n ? (
                COPY.free
              ) : (
                <Amount amount={ready.quote.fee} info={row.info} />
              )}
            </dd>
          </div>
          {/* A free send arrives whole: the title already says how much. */}
          {ready.quote.fee !== 0n && (
            <div>
              <dt>{COPY.arrives}</dt>
              <dd>
                <Amount amount={ready.quote.arrives} info={row.info} />
              </dd>
            </div>
          )}
        </dl>
      )}
      {plain && !warning && (
        <p className="stealth-send__note">
          {COPY.mustAccept(tokenLabel(row.info.symbol), chainName(row.chainId))}
        </p>
      )}
      {warning && (
        <p id={`${id}-warn`} className="stealth-send__warn">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M12 3 2 21h20L12 3Z" />
            <path d="M12 10v5M12 18v.01" />
          </svg>
          {warning}
        </p>
      )}
      {plain?.paidBefore && !plain.own && ready?.invite && <StealthInvite />}
      {retry ? (
        <button type="button" className="submit-btn send-cta stealth-send__cta" onClick={retry}>
          {COPY.tryAgain}
        </button>
      ) : warning ? (
        <HoldToSend disabled={!ready} describedBy={`${id}-warn`} onConfirm={onSend} />
      ) : (
        <button
          type="button"
          className="submit-btn send-cta stealth-send__cta"
          disabled={!ready}
          onClick={onSend}
        >
          {COPY.send}
        </button>
      )}
      {!mine && !input.trim() && (
        <button
          type="button"
          className="stealth-send__quiet"
          onClick={() => {
            onMine();
            field.current?.focus();
          }}
        >
          {COPY.myWallet}
        </button>
      )}
    </section>
  );
}
