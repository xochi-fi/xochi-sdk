import { useId, useRef } from "react";
import { StealthArrival } from "../../../components/StealthArrival.js";
import type { UseStealthClaimReturn } from "../../../hooks/useStealthClaim.js";
import { STEALTH_SEND_COPY as COPY } from "./copy.js";
import { useFocusOnOpen } from "./Logos.js";
import type { SendableRow, StealthRow } from "./rows.js";
import type { SaleRow } from "./cashout/saleRows.js";
import { SalesUnchecked } from "./cashout/SalesUnchecked.js";
import { StealthRowItem } from "./StealthRowItem.js";

export interface StealthListProps {
  rows: readonly StealthRow[];
  arrivalFor?: UseStealthClaimReturn["arrivalFor"];
  locked: boolean;
  needsFullScan?: boolean;
  scanning: boolean;
  /** Why a row can't be sent right now; null when it can. */
  status: (row: StealthRow) => string | null;
  /** Move focus to the (screen-reader) title on open. */
  focus?: boolean;
  error?: string | null;
  onUnlock: () => void;
  onShare?: () => void;
  onSend: (row: SendableRow) => void;
  /** Whether a row can be cashed out; the button is absent when not. */
  canCashOut?: (row: StealthRow) => boolean;
  onCashOut?: (row: SendableRow) => void;
  /** Open sales, listed first. */
  sales?: readonly SaleRow[];
  /** Peer's sales could not be read. */
  salesUnchecked?: boolean;
  onRetrySales?: () => void;
}

export function StealthList({
  rows,
  arrivalFor,
  locked,
  needsFullScan,
  scanning,
  status,
  focus = false,
  error,
  onUnlock,
  onShare,
  onSend,
  canCashOut,
  onCashOut,
  sales = [],
  salesUnchecked = false,
  onRetrySales,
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
      ) : rows.length === 0 && sales.length === 0 ? (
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
            {sales.map((sale) => (
              <StealthRowItem key={sale.id} {...sale} />
            ))}
            {rows.map((row) => {
              if (row.kind === "arriving")
                return (
                  <li key={row.id}>
                    <StealthArrival
                      row={row.arrival}
                      blockedBy={needsFullScan ? "incomplete" : undefined}
                      scanning={scanning}
                      onScan={onUnlock}
                      info={row.info}
                    />
                  </li>
                );
              const reason = status(row);
              const arrival =
                row.kind === "payout" && !reason ? arrivalFor?.(row.payment, "send") : undefined;
              return arrival ? (
                <li key={row.id}>
                  <StealthArrival
                    row={arrival}
                    scanning={scanning}
                    onScan={onUnlock}
                    info={row.info}
                    action="send"
                    onReady={() => onSend(row)}
                  />
                </li>
              ) : (
                <StealthRowItem
                  key={row.id}
                  chainId={row.chainId}
                  amount={row.amount}
                  info={row.info}
                  status={reason}
                  onSend={() => onSend(row)}
                  onCashOut={onCashOut && canCashOut?.(row) ? () => onCashOut(row) : undefined}
                />
              );
            })}
          </ul>
        </>
      )}
      {!locked && salesUnchecked && <SalesUnchecked onRetry={onRetrySales} />}
      {error && (
        <p className="stealth-send__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
