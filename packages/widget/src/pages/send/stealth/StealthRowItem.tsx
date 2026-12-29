import type { ReactNode } from "react";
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
  onSend,
  children,
}: {
  chainId: number;
  amount: bigint;
  /** Undefined for a token the widget doesn't know: only the network shows. */
  info: TokenInfo | undefined;
  status?: string | null;
  onSend?: () => void;
  children?: ReactNode;
}) {
  return (
    <li className="stealth-send__row">
      <span className="stealth-send__lead">
        {info && <TokenIcon symbol={info.symbol} className="stealth-send__token-logo" />}
        <span className="stealth-send__amount">
          {info && (
            <span className="stealth-send__value">
              <Amount amount={amount} info={info} />
            </span>
          )}
          <span className="stealth-send__chain">
            <ChainLogo chainId={chainId} />
            {chainName(chainId)}
          </span>
        </span>
      </span>
      {status ? (
        <span className="stealth-send__status">{status}</span>
      ) : (
        info &&
        onSend && (
          <button
            type="button"
            className="submit-btn send-cta stealth-send__row-send"
            aria-label={`${COPY.send} ${formatFull(amount, info)}, ${chainName(chainId)}`}
            onClick={onSend}
          >
            {COPY.send}
          </button>
        )
      )}
      {children}
    </li>
  );
}
