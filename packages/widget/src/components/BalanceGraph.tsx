import type { PortfolioRange, PortfolioValuePoint } from "../hooks/usePortfolioHistory.js";

const RANGE_WORDS: Record<PortfolioRange, string> = {
  "1d": "1 day",
  "1w": "1 week",
  "1m": "1 month",
};

export function balanceGraphPath(
  points: readonly PortfolioValuePoint[],
  width = 400,
  height = 56,
): string {
  if (points.length === 0) return `M0 ${height / 2} H${width}`;
  const firstTime = points[0].timestamp;
  const lastTime = points.at(-1)?.timestamp ?? firstTime;
  const values = points.map(({ value }) => value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const timeSpan = Math.max(1, lastTime - firstTime);
  const valueSpan = Math.max(1e-9, high - low);
  const inset = 3;
  return points
    .map(({ timestamp, value }, index) => {
      const x = ((timestamp - firstTime) / timeSpan) * width;
      const y = inset + (1 - (value - low) / valueSpan) * (height - inset * 2);
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
}

export function BalanceGraph({
  points,
  range,
  change,
  loading,
  error,
}: {
  points: readonly PortfolioValuePoint[];
  range: PortfolioRange;
  change: number | null;
  loading: boolean;
  error: boolean;
}) {
  const path = balanceGraphPath(points);
  const direction =
    change === null
      ? "change unavailable"
      : `${change >= 0 ? "up" : "down"} ${Math.abs(change).toFixed(2)}%`;
  return (
    <svg
      className={`overview-graph${loading ? " overview-graph--loading" : ""}${error ? " overview-graph--error" : ""}`}
      viewBox="0 0 400 56"
      preserveAspectRatio="none"
      role="img"
      aria-label={`Value over ${RANGE_WORDS[range]}: ${direction}`}
    >
      {points.length > 1 && <path className="overview-graph__fill" d={`${path} L400 56 L0 56 Z`} />}
      <path className="overview-graph__line" d={path} />
    </svg>
  );
}
