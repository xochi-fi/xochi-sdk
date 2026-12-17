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
  const totals = new Map<number, number>();
  for (const holding of holdings) {
    if (holding.amount <= 0) continue;
    const series = history.points[pricingSymbol(holding.symbol)];
    if (!series) continue;
    for (const [timestamp, price] of series) {
      totals.set(timestamp, (totals.get(timestamp) ?? 0) + holding.amount * price);
    }
  }
  return [...totals.entries()]
    .map(([timestamp, value]) => ({ timestamp, value }))
    .sort((a, b) => a.timestamp - b.timestamp);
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
