import { chainName } from "../addressSend.js";
import { rowStatus, STEALTH_SEND_COPY as COPY, type QuoteRefusal } from "./copy.js";
import { formatAmount, type SendableRow, type StealthRow } from "./rows.js";

export interface StealthListProps {
  rows: readonly StealthRow[];
  locked: boolean;
  scanning: boolean;
  sent: (row: StealthRow) => boolean;
  tooSmall?: (row: StealthRow) => boolean;
  blocked?: (row: StealthRow) => boolean;
  refusals: ReadonlyMap<string, QuoteRefusal>;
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
  error,
  onUnlock,
  onShare,
  onSend,
}: StealthListProps) {
  return (
    <section className="stealth-send" aria-labelledby="stealth-send-title">
      <h2 id="stealth-send-title" className="stealth-send__title">
        {COPY.title}
      </h2>
      {locked ? (
        <>
          <p className="stealth-send__note">{COPY.locked}</p>
          <button
            type="button"
            className="submit-btn send-cta stealth-send__cta"
            disabled={scanning}
            onClick={onUnlock}
          >
            {COPY.unlock}
          </button>
          {scanning && <div className="stealth-send__progress" aria-hidden="true" />}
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
          <p className="stealth-send__note">{COPY.subtitle}</p>
          <ul className="stealth-send__rows">
            {rows.map((row) => (
              <li key={row.id} className="stealth-send__row">
                <span className="stealth-send__amount">
                  <span className="stealth-send__value">{formatAmount(row.amount, row.info)}</span>
                  <span className="stealth-send__chain">{chainName(row.chainId)}</span>
                </span>
                <RowAction
                  row={row}
                  sent={sent(row)}
                  tooSmall={tooSmall(row)}
                  blocked={blocked(row)}
                  refusal={refusals.get(row.id)}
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
  refusal,
  onSend,
}: {
  row: StealthRow;
  sent: boolean;
  tooSmall: boolean;
  blocked: boolean;
  refusal: QuoteRefusal | undefined;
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
            ? COPY.cantSend
            : rowStatus(refusal);
  if (status) return <span className="stealth-send__status">{status}</span>;
  if (row.kind === "arriving") return null;
  return (
    <button
      type="button"
      className="submit-btn stealth-send__row-send"
      aria-label={`${COPY.send} ${formatAmount(row.amount, row.info)}, ${chainName(row.chainId)}`}
      onClick={() => onSend(row)}
    >
      {COPY.send}
    </button>
  );
}
