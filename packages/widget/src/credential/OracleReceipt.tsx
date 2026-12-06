/**
 * The oracle receipt: one monospace line for the holder's 0x04 attestation,
 * shown in the panel header (`ReceiptLine`), expanding into a compact card
 * below it (`ReceiptCardView`: one short line per row). Copy and states:
 * `receiptView.ts`.
 */

import type { ReactNode } from "react";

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

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="credential-receipt-row">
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

/** The collapsed line; a toggle when there is a card to open. */
export function ReceiptLine({
  line,
  cardId,
  expanded,
  onToggle,
}: {
  line: Line;
  /** The card's id, or null when there is nothing to expand. */
  cardId: string | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  const content = (
    <>
      <span className="credential-receipt-mark">{line.mark}</span>
      <span className="credential-receipt-subject">
        {line.subject.map((part, index) => (
          <span
            key={part}
            className={
              index > 0 && index === line.subject.length - 1
                ? "credential-receipt-chain"
                : undefined
            }
          >
            {index > 0 && " - "}
            {part}
          </span>
        ))}
      </span>
      {line.tail !== null && <span className="credential-receipt-tail">{line.tail}</span>}
    </>
  );
  return cardId === null ? (
    <div className="credential-receipt-line" data-tone={line.tone}>
      {content}
    </div>
  ) : (
    <button
      type="button"
      className="credential-receipt-line"
      data-tone={line.tone}
      aria-expanded={expanded}
      aria-controls={cardId}
      onClick={onToggle}
    >
      {content}
      <span className="credential-receipt-caret" aria-hidden="true">
        {expanded ? "[^]" : "[v]"}
      </span>
    </button>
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
      <Row term="On">
        <Link link={on.oracle} label={`Oracle ${on.oracle.text} on the explorer`} />
        {on.tx === "missing" ? (
          <span className="credential-receipt-faint">tx not on this device</span>
        ) : on.tx === "read-failed" ? (
          <span className="credential-receipt-error">
            tx unread{" "}
            <button type="button" className="credential-receipt-action" onClick={onRetry}>
              [retry]
            </button>
          </span>
        ) : (
          <span>
            tx <Link link={on.tx} label={`Transaction ${on.tx.text} on the explorer`} />
            {on.tx.href !== null && <span aria-hidden="true"> [-&gt;]</span>}
          </span>
        )}
      </Row>
      <Row term="Public">
        <span className="credential-receipt-text">{card.shared.public}</span>
      </Row>
      <Row term="Private">
        <span className="credential-receipt-text">{card.shared.private}</span>
      </Row>
      <Row term="Expires">
        <span className="credential-receipt-text">{expires.text}</span>
        {renew !== null && (
          <button
            type="button"
            className="credential-receipt-action"
            disabled={renew.disabled}
            onClick={renew.onClick}
            aria-label={`${renew.label}: sends a new public transaction; the old record stays`}
          >
            [{renew.label.toLowerCase()}]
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
      <Row term="Unlocks">
        <span className="credential-receipt-text" title={card.unlocks}>
          {card.unlocks}
        </span>
      </Row>
    </dl>
  );
}
