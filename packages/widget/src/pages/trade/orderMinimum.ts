import { orderBoundsViolation } from "@xochi/client";

/** Whole dollars, or two digits of cents, rounded up: never "$0", never under the floor. */
const formatUsdBound = (amount: number): string => {
  // To a millionth first: 0.1 * 100 is a hair over 10.
  const cents = Math.ceil(Number((amount * 100).toFixed(6))) || 1;
  const digits = cents % 100 === 0 ? 0 : 2;
  return `$${(cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
};

/**
 * Stable client-side guidance before quoting. Maximum size is deliberately not
 * an input: live destination inventory belongs to the solver's quote decision.
 */
export function minimumOrderNotice(amountUsd: number, minimumUsd: number): string | null {
  // max: Infinity -- a maximum is quote-time inventory, never gated client-side.
  return orderBoundsViolation(amountUsd, { min: minimumUsd, max: Infinity }) === "below_min"
    ? `Minimum order is ${formatUsdBound(minimumUsd)}.`
    : null;
}
