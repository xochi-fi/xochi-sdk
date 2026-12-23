import { useState } from "react";
import { formatAmount, formatFull, type TokenInfo } from "./rows.js";

/** An amount shortened to 6 significant digits; a tap shows every digit. */
export function Amount({ amount, info }: { amount: bigint; info: TokenInfo }) {
  const [full, setFull] = useState(false);
  const short = formatAmount(amount, info);
  const whole = formatFull(amount, info);
  if (short === whole) return <>{short}</>;
  return (
    <button
      type="button"
      className="stealth-amount"
      aria-label={whole}
      aria-expanded={full}
      onClick={() => setFull((open) => !open)}
    >
      {full ? whole : short}
    </button>
  );
}
