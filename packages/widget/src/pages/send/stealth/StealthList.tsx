import { useId, useRef } from "react";
import { chainName } from "../addressSend.js";
import { Amount } from "./Amount.js";
import { rowStatus, STEALTH_SEND_COPY as COPY, type RefusalMark } from "./copy.js";
import { ChainLogo, useFocusOnOpen } from "./Logos.js";
import { TokenIcon } from "../../../components/TokenIcon.js";
import { formatFull, type SendableRow, type StealthRow } from "./rows.js";

export interface StealthListProps {
  rows: readonly StealthRow[];
  locked: boolean;
  scanning: boolean;
  sent: (row: StealthRow) => boolean;
  tooSmall?: (row: StealthRow) => boolean;
  blocked?: (row: StealthRow) => boolean;
  refusals: ReadonlyMap<string, RefusalMark>;
  /** The time refusals are read at (they expire at 00:00 UTC). */
  now?: number;
  /** Move focus to the (screen-reader) title on open. */
  focus?: boolean;
  error?: string | null;
  onUnlock: () => void;
  onShare?: () => void;
  onSend: (row: SendableRow) => void;
}

export function StealthList({
  rows,
  locked,
  scanning,
  sent,
  tooSmall = () => false,
  blocked = () => false,
  refusals,
  now = Date.now(),
  focus = false,
  error,
  onUnlock,
  onShare,
  onSend,
}: StealthListProps) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnOpen(heading, focus);
  return (
    <section className="stealth-send" aria-labelledby="stealth-send-title">
      {/* The Stealth funds chip names the list; the title is for screen readers. */}
      <h2 id="stealth-send-title" className="sr-only" tabIndex={-1} ref={heading}>
        {COPY.title}
      </h2>
      {locked ? (
        <>
          <p className="stealth-send__note">{COPY.locked}</p>
          <button
            type="button"
            id={`${id}-unlock`}
            className="submit-btn send-cta stealth-send__cta"
            disabled={scanning}
            onClick={onUnlock}
          >
            {COPY.unlock}
          </button>
          {scanning && (
            <div
              className="stealth-send__progress"
              role="progressbar"
              aria-busy="true"
              aria-labelledby={`${id}-unlock`}
            />
          )}
        </>
      ) : rows.length === 0 ? (
        <>
          <p className="stealth-send__note">{COPY.empty}</p>
          {onShare && (
            <button
              type="button"
              className="submit-btn send-cta stealth-send__cta"
              onClick={onShare}
            >
              {COPY.share}
            </button>
          )}
        </>
      ) : (
        <>
          <ul className="stealth-send__rows">
            {rows.map((row) => (
              <li key={row.id} className="stealth-send__row">
                <span className="stealth-send__lead">
                  <TokenIcon symbol={row.info.symbol} className="stealth-send__token-logo" />
                  <span className="stealth-send__amount">
                    <span className="stealth-send__value">
                      <Amount amount={row.amount} info={row.info} />
                    </span>
                    <span className="stealth-send__chain">
                      <ChainLogo chainId={row.chainId} />
                      {chainName(row.chainId)}
                    </span>
                  </span>
                </span>
                <RowAction
                  row={row}
                  sent={sent(row)}
                  tooSmall={tooSmall(row)}
                  blocked={blocked(row)}
                  status={rowStatus(refusals.get(row.id), now)}
                  onSend={onSend}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p className="stealth-send__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function RowAction({
  row,
  sent,
  tooSmall,
  blocked,
  status: refused,
  onSend,
}: {
  row: StealthRow;
  sent: boolean;
  tooSmall: boolean;
  blocked: boolean;
  status: string | null;
  onSend: (row: SendableRow) => void;
}) {
  const status =
    row.kind === "arriving"
      ? COPY.arriving
      : sent
        ? COPY.sending
        : tooSmall
          ? COPY.tooSmall
          : blocked
            ? // Sending is switched off on the server for now.
              COPY.tryLater
            : refused;
  if (status) return <span className="stealth-send__status">{status}</span>;
  if (row.kind === "arriving") return null;
  return (
    <button
      type="button"
      className="submit-btn send-cta stealth-send__row-send"
      aria-label={`${COPY.send} ${formatFull(row.amount, row.info)}, ${chainName(row.chainId)}`}
      onClick={() => onSend(row)}
    >
      {COPY.send}
    </button>
  );
}
