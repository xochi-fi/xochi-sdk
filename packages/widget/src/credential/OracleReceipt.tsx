/**
 * The oracle receipt: one monospace line for the holder's attestation in an
 * inset well (`ReceiptLine`), then one line saying what the Oracle record
 * makes public (`ReceiptRecordToggle`), which opens a compact card
 * (`ReceiptCardView`: one short line per row). Copy and states:
 * `receiptView.ts`.
 */

import type { ReactNode } from "react";

import { Chevron } from "../components/Chevron.js";
import type { ReceiptCard, ReceiptLine as Line, ReceiptLink } from "./receiptView.js";

export interface ReceiptRenew {
  label: string;
  disabled: boolean;
  onClick: () => void;
}

function Link({ link, label }: { link: ReceiptLink; label: string }) {
  return link.href === null ? (
    <span>{link.text}</span>
  ) : (
    <a href={link.href} target="_blank" rel="noopener noreferrer" aria-label={label}>
      {link.text}
    </a>
  );
}

function Row({
  term,
  oneLine = false,
  children,
}: {
  term: string;
  /** Keep the row's parts on one line (the On row's two short hashes). */
  oneLine?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={
        oneLine ? "credential-receipt-row credential-receipt-row--line" : "credential-receipt-row"
      }
    >
      <dt>{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * The polite live region: each state change (proving, recording, recorded,
 * expires soon, expired, withdrawn) read once. Fed the line's `announce`,
 * which does not tick, so the clock on the line is never read aloud.
 */
export function ReceiptAnnouncer({ text }: { text: string }) {
  return (
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {text}
    </p>
  );
}

/**
 * The receipt line. On a narrow line the provider is cut first, then the
 * claim; the tail (time left, proving clock, end state) is never cut.
 */
export function ReceiptLine({ line }: { line: Line }) {
  return (
    <div className="credential-receipt-line" data-tone={line.tone}>
      <span className="credential-receipt-mark">{line.mark}</span>
      <span className="credential-receipt-claim">{line.claim}</span>
      {line.provider !== null && (
        <span className="credential-receipt-provider">{`\u00a0- ${line.provider}`}</span>
      )}
      {line.tail !== null && <span className="credential-receipt-tail">{line.tail}</span>}
    </div>
  );
}

/**
 * The one line under the receipt; its expander opens the card. While the card
 * is open its Public and Private rows say the same, so only the expander stays.
 */
export function ReceiptRecordToggle({
  text,
  cardId,
  expanded,
  onToggle,
}: {
  text: string;
  cardId: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <p className="credential-receipt-record">
      <button
        type="button"
        className="credential-receipt-expander"
        aria-expanded={expanded}
        aria-controls={cardId}
        aria-label="What it reveals"
        onClick={onToggle}
      >
        <span className="credential-wide">what it reveals</span>
        <span className="credential-narrow">details</span>
        <Chevron open={expanded} />
      </button>
      {!expanded && text}
    </p>
  );
}

export function ReceiptCardView({
  card,
  id,
  tone,
  renew,
  onRetry,
}: {
  card: ReceiptCard;
  id: string;
  tone: Line["tone"];
  /** Renew from inside the card, while the section's own action is not shown. */
  renew: ReceiptRenew | null;
  /** Read the kept transaction again after an RPC failure. */
  onRetry: () => void;
}) {
  const { on, expires } = card;
  return (
    <dl className="credential-receipt-card" id={id} data-tone={tone}>
      <Row term="Proven">
        <span className="credential-receipt-text">{card.proven}</span>
      </Row>
      <Row term="By">
        <span className="credential-receipt-text">
          {card.by.provider}
          {card.by.root !== null && (
            <span className="credential-receipt-faint"> root {card.by.root}</span>
          )}
        </span>
      </Row>
      <Row term="On" oneLine>
        <Link link={on.oracle} label={`Oracle ${on.oracle.text} on the explorer`} />
        {on.tx === "missing" ? (
          <span className="credential-receipt-faint">tx not found</span>
        ) : on.tx === "read-failed" ? (
          <span className="credential-receipt-error">
            tx unread{" "}
            <button type="button" className="credential-receipt-action" onClick={onRetry}>
              retry
            </button>
          </span>
        ) : (
          <span>
            tx <Link link={on.tx} label={`Transaction ${on.tx.text} on the explorer`} />
          </span>
        )}
      </Row>
      <Row term="Public">
        <span className="credential-receipt-text">{card.shared.public}</span>
      </Row>
      <Row term="Private">
        <span className="credential-receipt-text">{card.shared.private}</span>
      </Row>
      <Row term="Unlocks">
        <span className="credential-receipt-text" title={card.unlocks}>
          {card.unlocks}
        </span>
      </Row>
      <Row term="Expires">
        {expires.left !== null && <span className="credential-receipt-keep">{expires.left}</span>}
        <span className="credential-receipt-text">{expires.at}</span>
        {renew !== null && (
          <button
            type="button"
            className="credential-receipt-action"
            disabled={renew.disabled}
            onClick={renew.onClick}
            aria-label={`${renew.label}: sends a new public transaction; the old record stays`}
          >
            {renew.label.toLowerCase()}
          </button>
        )}
        <span
          className="credential-receipt-bar"
          role="meter"
          aria-label="Time left"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(expires.fraction * 100)}
        >
          <span style={{ width: `${String(expires.fraction * 100)}%` }} />
        </span>
      </Row>
    </dl>
  );
}
