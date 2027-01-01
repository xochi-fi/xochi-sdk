import type { CSSProperties, ReactNode } from "react";
import { tokenLabel } from "@xochi/client";
import { TokenIcon } from "../../../components/TokenIcon.js";
import { chainName } from "../addressSend.js";
import { Amount } from "./Amount.js";
import { STEALTH_SEND_COPY as COPY } from "./copy.js";
import { ChainLogo } from "./Logos.js";
import { formatFull, type TokenInfo } from "./rows.js";

/** One Stealth payment: logos and amount, then its status or Send. */
export function StealthRowItem({
  chainId,
  amount,
  info,
  status = null,
  tag,
  onSend,
  onCashOut,
  onView,
  children,
}: {
  chainId: number;
  /** Null for a sale not read yet: only its token and network show. */
  amount: bigint | null;
  /** Undefined for a token the widget doesn't know: only the network shows. */
  info: TokenInfo | undefined;
  status?: string | null;
  /** What the payment is doing, beside its network ("Selling"). */
  tag?: string;
  onSend?: () => void;
  onCashOut?: () => void;
  onView?: () => void;
  children?: ReactNode;
}) {
  const actions = [
    { label: COPY.cashOut, className: "send-secondary", onClick: onCashOut },
    { label: COPY.send, className: "submit-btn send-cta", onClick: onSend },
    { label: COPY.view, className: "send-secondary", onClick: onView },
  ].filter((action) => action.onClick);
  // Beside the network, as "Selling" is: on a line of its own it pushes lists past the fold.
  const blocked = status === COPY.stopSellingFirst;
  const beside = blocked ? status : tag;
  const line = beside ? `${chainName(chainId)} · ${beside}` : chainName(chainId);
  return (
    <li className="stealth-send__row">
      <span className="stealth-send__lead">
        {info && <TokenIcon symbol={info.symbol} className="stealth-send__token-logo" />}
        <span className="stealth-send__amount">
          {info && amount !== null && (
            <span className="stealth-send__value">
              <Amount amount={amount} info={info} />
            </span>
          )}
          <span
            className={`stealth-send__chain${beside ? " stealth-send__chain--beside" : ""}`}
            {...(beside && { style: { "--chars": line.length } as CSSProperties })}
          >
            <ChainLogo chainId={chainId} />
            {line}
          </span>
        </span>
      </span>
      {blocked ? null : status ? (
        <span className="stealth-send__status">{status}</span>
      ) : (
        info &&
        actions.length > 0 && (
          <span className="stealth-send__actions">
            {actions.map(({ label, className, onClick }) => (
              <button
                key={label}
                type="button"
                className={`${className} stealth-send__row-send`}
                aria-label={`${label} ${amount === null ? tokenLabel(info.symbol) : formatFull(amount, info)}, ${chainName(chainId)}`}
                onClick={onClick}
              >
                {label}
              </button>
            ))}
          </span>
        )
      )}
      {children}
    </li>
  );
}
