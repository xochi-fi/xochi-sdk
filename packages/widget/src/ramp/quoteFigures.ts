/**
 * The rate of a Peer quote (Buy and Cash out): fiat per USDC, from the quote's
 * exact atomics in integer arithmetic, rounded to two decimals for display.
 * Only the rate is rounded: the amounts a user pays or sends are always shown
 * exactly, with every provider decimal.
 */

const TEN = 10n;

/** `atomic / 10^decimals` rounded half up to hundredths, as a bigint count of hundredths. */
function hundredths(numerator: bigint, denominator: bigint): bigint {
  return (2n * numerator * 100n + denominator) / (2n * denominator);
}

function format(cents: bigint): string {
  return `${(cents / 100n).toString()}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** "1:1.24": fiat per one USDC to two decimals, or undefined for a zero USDC side. */
export function rampRate(
  fiat: { atomic: string; decimals: number },
  usdc: { atomic: string; decimals: number },
): string | undefined {
  const usdcAtomic = BigInt(usdc.atomic);
  if (usdcAtomic <= 0n) return undefined;
  const numerator = BigInt(fiat.atomic) * TEN ** BigInt(usdc.decimals);
  const denominator = usdcAtomic * TEN ** BigInt(fiat.decimals);
  return `1:${format(hundredths(numerator, denominator))}`;
}
