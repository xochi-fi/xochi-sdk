/**
 * The amounts an amount slider stops at, in atomic units: its two ends exactly,
 * and round steps between them (1, 2 or 5 times a power of ten, at most 1% of
 * the right end). A stop is counted from the left end, which is stop 0.
 */

export interface AmountScale {
  low: bigint;
  high: bigint;
  step: bigint;
  /** The right end's stop; 0 when the ends are equal. */
  last: number;
}

function roundStep(high: bigint): bigint {
  const most = high / 100n;
  if (most < 1n) return 1n;
  const power = 10n ** BigInt(most.toString().length - 1);
  return (most >= 5n * power ? 5n : most >= 2n * power ? 2n : 1n) * power;
}

/** The first round amount above the left end. */
const firstRound = ({ low, step }: Pick<AmountScale, "low" | "step">) => (low / step + 1n) * step;

/** With `high` not above `low` there is one stop, `low`. */
export function amountScale(low: bigint, high: bigint): AmountScale {
  const step = roundStep(high);
  if (high <= low) return { low, high, step, last: 0 };
  const first = firstRound({ low, step });
  const between = first < high ? (high - 1n - first) / step + 1n : 0n;
  return { low, high, step, last: Number(between) + 1 };
}

export function amountAt(scale: AmountScale, stop: number): bigint {
  if (stop <= 0) return scale.low;
  if (stop >= scale.last) return scale.high;
  return firstRound(scale) + BigInt(stop - 1) * scale.step;
}

/** The stop nearest `amount`: an end only at or past it, or with no stop between the ends. */
export function stopOf(scale: AmountScale, amount: bigint): number {
  const { low, high, step, last } = scale;
  if (amount <= low) return 0;
  if (amount >= high) return last;
  const nearest = Number((amount - firstRound(scale) + step + step / 2n) / step);
  return Math.min(Math.max(nearest, 1), Math.max(last - 1, 1));
}

/** The stops at a quarter, a half and three quarters of the right end. */
export function quarterStops(scale: AmountScale): number[] {
  const stops = [1n, 2n, 3n]
    .map((quarter) => stopOf(scale, (scale.high * quarter) / 4n))
    .filter((stop) => stop > 0 && stop < scale.last);
  return [...new Set(stops)];
}
