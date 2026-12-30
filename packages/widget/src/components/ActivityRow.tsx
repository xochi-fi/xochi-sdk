/**
 * One Activity row, for every kind of order: logos, amount, status and age on
 * one line. Opening it shows only what the line does not, with one main button
 * at most; every other action is an icon with a spoken name.
 */

import type { ReactNode } from "react";
import { elapsedSincePayment } from "../lib/fillTiming.js";
import { formatTimeAgo } from "../utils/format.js";
import { Chevron } from "./Chevron.js";
import { ClockIcon, DoneIcon, FailedIcon, ReturnIcon, WarningIcon } from "./Icons.js";
import { FlowArrow, ModeTag } from "./Marks.js";

export type RowStatus =
  | "Done"
  | "Pending"
  | "Failed"
  /** Funds may have moved: never read as a plain failure. */
  | "Unconfirmed"
  | "Refunded"
  | "Expired"
  | "Cancelled"
  | "Held"
  | "Withdrawn"
  | "Partial";

const STATUS: Record<RowStatus, { tone: string; Icon: () => ReactNode }> = {
  Done: { tone: "ok", Icon: DoneIcon },
  Pending: { tone: "run", Icon: ClockIcon },
  Failed: { tone: "bad", Icon: FailedIcon },
  Unconfirmed: { tone: "warn", Icon: WarningIcon },
  Refunded: { tone: "back", Icon: ReturnIcon },
  Expired: { tone: "back", Icon: ClockIcon },
  Cancelled: { tone: "back", Icon: ReturnIcon },
  Held: { tone: "warn", Icon: ClockIcon },
  Withdrawn: { tone: "back", Icon: ReturnIcon },
  Partial: { tone: "back", Icon: ReturnIcon },
};

export function StatusWord({ status }: { status: RowStatus }) {
  const { tone, Icon } = STATUS[status];
  return (
    <span className={`status-word status-word--${tone}`}>
      <Icon />
      {status}
    </span>
  );
}

/** The whole and decimal digits of a plain amount, or null when it is not one. */
function digits(exact: string): { whole: string; decimals: string } | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(exact.replaceAll(",", ""));
  return match && { whole: match[1]!.replace(/^0+(?=\d)/, ""), decimals: match[2] ?? "" };
}

/** Cut, never rounded, and never through a float: 32.3 must not become 32.29. */
const cut = (whole: string, decimals: string, places: number): string => {
  const kept = decimals.slice(0, places).replace(/0+$/, "");
  return kept ? `${whole}.${kept}` : whole;
};

/**
 * At most about five characters: "5", "1.234", "12.3k". The open row shows the
 * exact amount whenever this differs from it.
 */
export function shortAmount(exact: string): string {
  const amount = digits(exact);
  if (!amount) return exact;
  const { whole, decimals } = amount;
  const scaled = (power: number, places: number) =>
    cut(whole.slice(0, -power), whole.slice(-power), places);
  if (whole.length > 9) return `${scaled(9, 1)}B`;
  if (whole.length > 6) return `${scaled(6, 1)}M`;
  if (whole.length > 3) return `${scaled(3, whole.length > 5 ? 0 : 1)}k`;
  if (whole === "0" && /^000\d*[1-9]/.test(decimals)) return "<0.001";
  return cut(whole, decimals, Math.max(1, 4 - whole.length));
}

/** Whether the closed line shows less than the exact amount. */
export function amountShortened(exact: string): boolean {
  const amount = digits(exact);
  return (
    amount !== null &&
    cut(amount.whole, amount.decimals, amount.decimals.length) !== shortAmount(exact)
  );
}

const formatDate = (timestamp: number): string =>
  new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export interface ActivityRowProps {
  from: ReactNode;
  to: ReactNode;
  /** The exact amount; the line shortens it. */
  amount: string;
  /** Which side the amount belongs to: what was sent, or the USDC bought. */
  amountAfter?: "from" | "to";
  status: RowStatus;
  timestamp: number;
  isExpanded: boolean;
  onToggle: () => void;
  mode: "Public" | "Stealth" | "Shielded" | undefined;
  /** "Swap", "Send", "Move", "Buy", "Cash out". */
  type: string;
  /** More facts on the meta line, such as the fee. */
  meta?: ReactNode;
  /** The one main button. */
  main?: ReactNode;
  /** Icon buttons: view transaction, report. */
  icons?: ReactNode;
  /** The result or warning, the recipient, the progress bar. */
  children?: ReactNode;
}

export function ActivityRow({
  from,
  to,
  amount,
  amountAfter = "from",
  status,
  timestamp,
  isExpanded,
  onToggle,
  mode,
  type,
  meta,
  main,
  icons,
  children,
}: ActivityRowProps) {
  const figure = <b className="activity-line__amount">{shortAmount(amount)}</b>;
  const facts = (
    <div className="activity-open__meta">
      {mode && <ModeTag mode={mode} />}
      <span>{type}</span>
      <time dateTime={new Date(timestamp).toISOString()}>{formatDate(timestamp)}</time>
      {meta}
    </div>
  );
  return (
    <div className="activity-item">
      <button type="button" className="activity-line" aria-expanded={isExpanded} onClick={onToggle}>
        <span className="activity-line__flow">
          {from}
          {amountAfter === "from" && figure}
          <FlowArrow />
          {to}
          {amountAfter === "to" && figure}
        </span>
        <StatusWord status={status} />
        <time dateTime={new Date(timestamp).toISOString()}>{formatTimeAgo(timestamp)}</time>
        <Chevron open={isExpanded} className="activity-line__chevron" />
      </button>
      {isExpanded && (
        <div className="activity-open">
          {children}
          {main ? (
            <>
              {facts}
              <div className="activity-open__actions">
                {main}
                {icons}
              </div>
            </>
          ) : (
            <div className="activity-open__actions">
              {facts}
              {icons}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Time since the payment was seen, or since the order when it was not. */
export const rowElapsed = (startedAt: number | undefined, timestamp: number, now: number): number =>
  elapsedSincePayment(startedAt, now) ?? Math.max(0, now - timestamp);
