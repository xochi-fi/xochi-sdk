/**
 * The lead figures of a Peer quote (Buy and Cash out): amounts rounded to two
 * decimals for display, and the rate as fiat per USDC, both computed from the
 * quote's exact atomics in integer arithmetic. Display only: the exact amounts
 * stay in the quote's detail and terms, and nothing is paid or signed from these.
 */

const TEN = 10n;

/** `atomic / 10^decimals` rounded half up to hundredths, as a bigint count of hundredths. */
function hundredths(numerator: bigint, denominator: bigint): bigint {
  return (2n * numerator * 100n + denominator) / (2n * denominator);
}

function format(cents: bigint, fixed: boolean): string {
  const whole = cents / 100n;
  const fraction = (cents % 100n).toString().padStart(2, "0");
  if (!fixed && fraction === "00") return whole.toString();
  return `${whole.toString()}.${fraction}`;
}

/** An amount to two decimals ("6.18", "6.10"), or a whole number without them ("5"). */
export function displayAmount(atomic: string, decimals: number): string {
  return format(hundredths(BigInt(atomic), TEN ** BigInt(decimals)), false);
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
  return `1:${format(hundredths(numerator, denominator), true)}`;
}
