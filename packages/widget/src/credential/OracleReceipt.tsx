/**
 * The oracle receipt: one monospace line for the holder's 0x04 attestation,
 * expanding into a small card (what was proven, by whom, where, what is public,
 * when it expires, what it unlocks). Copy and states: `receiptView.ts`.
 */

import { useId, type ReactNode } from "react";

import type { ReceiptCard, ReceiptLink, ReceiptView } from "./receiptView.js";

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

function Card({ card, id, renew }: { card: ReceiptCard; id: string; renew: ReceiptRenew | null }) {
  const { expires } = card;
  return (
    <dl className="credential-receipt-card" id={id}>
      <Row term="Proven">{card.proven}</Row>
      <Row term="By">
        <span>{card.by.provider}</span>
        {card.by.root !== null && (
          <span className="credential-receipt-faint">root {card.by.root}</span>
        )}
      </Row>
      <Row term="On">
        <span>{card.on.network}</span>
        <Link link={card.on.oracle} label={`Oracle ${card.on.oracle.text} on the explorer`} />
        {card.on.tx === null ? (
          <span className="credential-receipt-faint">tx not on this device</span>
        ) : (
          <span>
            tx <Link link={card.on.tx} label={`Transaction ${card.on.tx.text} on the explorer`} />
            {card.on.tx.href !== null && <span aria-hidden="true"> [-&gt;]</span>}
          </span>
        )}
      </Row>
      <div className="credential-receipt-rule" role="presentation" />
      <Row term="Public">{card.shared.public}</Row>
      <Row term="Private">{card.shared.private}</Row>
      <div className="credential-receipt-rule" role="presentation" />
      <Row term="Expires">
        <span>
          {expires.at}
          {expires.left !== "" && ` (${expires.left})`}
        </span>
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
        {expires.note !== null && <span className="credential-receipt-faint">{expires.note}</span>}
        {renew !== null && (
          <span className="credential-receipt-renew">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={renew.disabled}
              onClick={renew.onClick}
            >
              {renew.label}
            </button>
            <span className="credential-receipt-faint">new public tx; the old record stays</span>
          </span>
        )}
      </Row>
      <Row term="Unlocks">{card.unlocks}</Row>
    </dl>
  );
}

export function OracleReceipt({
  view,
  expanded,
  onToggle,
  renew,
}: {
  view: ReceiptView;
  expanded: boolean;
  onToggle: () => void;
  /** Renew from inside the card, while the outside action is not shown. */
  renew: ReceiptRenew | null;
}) {
  const id = useId();
  const { line, card } = view;
  if (line === null) return null;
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
  return (
    <div className="credential-receipt" data-tone={line.tone}>
      {card === null ? (
        <div className="credential-receipt-line">{content}</div>
      ) : (
        <button
          type="button"
          className="credential-receipt-line"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={onToggle}
        >
          {content}
          <span className="credential-receipt-caret" aria-hidden="true">
            {expanded ? "[^]" : "[v]"}
          </span>
        </button>
      )}
      {expanded && card !== null && <Card card={card} id={id} renew={renew} />}
    </div>
  );
}
