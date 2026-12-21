import { useQuery } from "@tanstack/react-query";

import { API_URL } from "../config.js";
import { pricingSymbol, type AggregatedHolding } from "../lib/balances.js";

export const PORTFOLIO_RANGES = ["1d", "1w", "1m"] as const;
export type PortfolioRange = (typeof PORTFOLIO_RANGES)[number];

export interface PortfolioHistoryResponse {
  range: PortfolioRange;
  points: Record<string, readonly (readonly [timestamp: number, price: number])[]>;
}

export interface PortfolioValuePoint {
  timestamp: number;
  value: number;
}

function isRange(value: unknown): value is PortfolioRange {
  return PORTFOLIO_RANGES.includes(value as PortfolioRange);
}

function parseHistoryResponse(value: unknown): PortfolioHistoryResponse {
  if (!value || typeof value !== "object") throw new Error("Invalid price history response");
  const { range, points } = value as { range?: unknown; points?: unknown };
  if (!isRange(range) || !points || typeof points !== "object" || Array.isArray(points)) {
    throw new Error("Invalid price history response");
  }
  const parsed = Object.fromEntries(
    Object.entries(points).map(([symbol, series]) => {
      if (!Array.isArray(series)) throw new Error("Invalid price history series");
      return [
        symbol,
        series.map((point) => {
          if (
            !Array.isArray(point) ||
            point.length !== 2 ||
            !Number.isFinite(point[0]) ||
            !Number.isFinite(point[1]) ||
            point[1] < 0
          ) {
            throw new Error("Invalid price history point");
          }
          return [Number(point[0]), Number(point[1])] as const;
        }),
      ];
    }),
  );
  return { range, points: parsed };
}

export function portfolioHistoryUrl(apiUrl: string, range: PortfolioRange): string {
  return `${apiUrl}/api/prices/history?range=${range}`;
}

async function fetchPortfolioHistory(range: PortfolioRange): Promise<PortfolioHistoryResponse> {
  const response = await fetch(portfolioHistoryUrl(API_URL, range));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseHistoryResponse(await response.json());
}

type PriceSeries = readonly (readonly [timestamp: number, price: number])[];

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/**
 * The endpoint samples each symbol on its own clock: one hour's ETH and USDC
 * prints land seconds apart, never on one shared timestamp. Group prints that
 * fall within half the typical spacing into one sample, timed at the group's
 * latest print, so every symbol is valued at the same instant.
 */
function sampleTimes(series: readonly PriceSeries[]): number[] {
  const timestamps = [...new Set(series.flatMap((points) => points.map(([t]) => t)))].sort(
    (a, b) => a - b,
  );
  const gaps = series.flatMap((points) =>
    points.slice(1).map(([t], index) => t - points[index][0]),
  );
  const tolerance = gaps.length === 0 ? 0 : median(gaps) / 2;
  const groups: number[][] = [];
  for (const timestamp of timestamps) {
    const group = groups.at(-1);
    if (group && timestamp - group[0] <= tolerance) group.push(timestamp);
    else groups.push([timestamp]);
  }
  return groups.map((group) => group[group.length - 1]);
}

/**
 * The price in force at `timestamp`: the latest print at or before it, carried
 * forward over a missed hour. Before a symbol's first print, its first price
 * stands in, so a late-starting series holds flat instead of dropping its
 * holding out of the total (which drew the line to the floor).
 */
function priceAt(points: PriceSeries, timestamp: number): number {
  let price = points[0][1];
  for (const [t, p] of points) {
    if (t > timestamp) break;
    price = p;
  }
  return price;
}

/**
 * Apply past prices to the wallet's current token amounts. The endpoint URL is
 * identical for every visitor: no address, amount, or held-symbol list leaves
 * the browser.
 */
export function portfolioValueSeries(
  holdings: readonly Pick<AggregatedHolding, "symbol" | "amount">[],
  history: PortfolioHistoryResponse | undefined,
): PortfolioValuePoint[] {
  if (!history) return [];
  const priced = holdings.flatMap((holding) => {
    if (holding.amount <= 0) return [];
    const points = (history.points[pricingSymbol(holding.symbol)] ?? [])
      .filter(([, price]) => price > 0)
      .sort(([a], [b]) => a - b);
    return points.length === 0 ? [] : [{ amount: holding.amount, points }];
  });
  if (priced.length === 0) return [];
  return sampleTimes(priced.map(({ points }) => points)).map((timestamp) => ({
    timestamp,
    value: priced.reduce(
      (total, { amount, points }) => total + amount * priceAt(points, timestamp),
      0,
    ),
  }));
}

export function usePortfolioHistory(
  holdings: readonly AggregatedHolding[],
  range: PortfolioRange,
): { points: PortfolioValuePoint[]; isLoading: boolean; isError: boolean } {
  const enabled = holdings.some((holding) => holding.amount > 0);
  const query = useQuery({
    queryKey: ["portfolio-history", API_URL, range],
    queryFn: () => fetchPortfolioHistory(range),
    enabled,
    staleTime: range === "1d" ? 5 * 60_000 : range === "1w" ? 30 * 60_000 : 6 * 60 * 60_000,
    retry: 1,
  });
  return {
    points: portfolioValueSeries(holdings, query.data),
    isLoading: query.isLoading,
    isError: query.isError,
  };
}
