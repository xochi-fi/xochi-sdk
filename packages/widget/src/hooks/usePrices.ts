/**
 * usePrices Hook
 *
 * Fetches live token prices from the worker API (DeFi Llama backed).
 * On error or while loading only dollar coins have a price (FALLBACK_PRICES).
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { FALLBACK_PRICES } from "../lib/displayFallbacks.js";
import { API_URL } from "../config.js";

/** Where one `/api/prices` entry came from (xochi#568). */
type PriceSource = "defillama" | "fallback";

/**
 * The `/api/prices` body. `sources` and `updated_at` are optional so a body from
 * a worker that predates them reads as carrying no market rate (fail closed).
 */
export interface PriceResponse {
  prices: Record<string, number>;
  live: boolean;
  sources?: Record<string, PriceSource>;
  updated_at?: Record<string, number>;
}

/**
 * Oldest DeFi Llama print still treated as a market rate, in seconds. Llama's
 * `prices/current` answers with the latest print inside a 6-hour window, so a
 * served price is not necessarily a recent one. CoinGecko-keyed coins update
 * about every minute; EURe, ZCHF and tGBP every 30 minutes, and a few minutes
 * late. 45 minutes covers both, the worker's 60s edge cache and this hook's 60s
 * refetch, but not a missed print. RAXOL prints hours apart and is mostly unpriced.
 */
export const PRICE_MAX_AGE_SECONDS = 45 * 60;

/**
 * Oldest print the check against a loss of over 50% still reads. It looks for a
 * gross loss, so an older rate beats none: RAXOL can print only every 4 hours,
 * and 90 days of its prints up to 5 hours old were never more than 36% off.
 * Only the check reads this limit: Trade's values and its market line keep
 * PRICE_MAX_AGE_SECONDS, and `prices` (the account overview, holdings, the swap
 * confirmation, Activity) has no age limit.
 */
const LOSS_CHECK_MAX_AGE_SECONDS = 5 * 60 * 60;

/** A market rate: a DeFi Llama print and its timestamp (unix seconds). */
export interface LivePrice {
  price: number;
  updatedAt: number;
}

/**
 * The prices in `feed` that are a live market rate: served by DeFi Llama (not a
 * FALLBACK_PRICES entry, pegs included) with a print no older than
 * `maxAgeSeconds` at `nowSeconds`. Anything graded against "the market" reads
 * this map (the excessiveSlippage guard at LOSS_CHECK_MAX_AGE_SECONDS); a missing
 * symbol means unpriced, never a static fallback passed off as a market rate.
 */
export function livePriceMap(
  feed: PriceResponse,
  nowSeconds: number,
  maxAgeSeconds: number = PRICE_MAX_AGE_SECONDS,
): Record<string, LivePrice> {
  const live: Record<string, LivePrice> = {};
  for (const [symbol, price] of Object.entries(feed.prices)) {
    const updatedAt = feed.updated_at?.[symbol];
    if (
      feed.sources?.[symbol] === "defillama" &&
      updatedAt !== undefined &&
      nowSeconds - updatedAt <= maxAgeSeconds
    ) {
      live[symbol] = { price, updatedAt };
    }
  }
  return live;
}

/**
 * The prices to show: the feed's, less the fixed ones it serves for a token it
 * has no print for, or names no source for. Only a dollar coin's
 * (FALLBACK_PRICES) may stand in.
 */
export function shownPrices(feed: PriceResponse): Record<string, number> {
  return Object.fromEntries(
    Object.entries(feed.prices).filter(
      ([symbol]) =>
        (feed.sources?.[symbol] ?? "fallback") !== "fallback" || symbol in FALLBACK_PRICES,
    ),
  );
}

/** Gas tokens the feed never prices: they are left out of a total, not waited for. */
const NEVER_PRICED: ReadonlySet<string> = new Set(["POL", "XDAI"]);

/**
 * The sum of the priced `rows`, or null ("--") while the feed is down or not in
 * yet (`isLive` false) and a held token is missing its price: a sum without it
 * would be too low.
 */
export function totalUsd(
  rows: readonly { symbol: string; usd: number | null }[],
  isLive: boolean,
): number | null {
  const missing = rows.some(
    ({ symbol, usd }) => usd === null && !NEVER_PRICED.has(symbol.toUpperCase()),
  );
  if (missing && !isLive) return null;
  return rows.reduce((total, row) => total + (row.usd ?? 0), 0);
}

async function fetchPrices(): Promise<PriceResponse> {
  const res = await fetch(`${API_URL}/api/prices`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Parse a token amount that may be a number or a display string with thousands
 * separators into a Number. parseFloat stops at the first comma
 * (parseFloat("5,000") === 5), so separators are stripped first; otherwise
 * amounts >= 1000 are truncated by orders of magnitude on the signing screen and
 * the order-bounds guard.
 */
export function parseAmountToNumber(amount: number | string): number {
  if (typeof amount === "number") return amount;
  return parseFloat(amount.replace(/,/g, "")) || 0;
}

export interface UsePricesReturn {
  /** Prices to show, by symbol; a token without one is absent and reads "--" */
  prices: Record<string, number>;
  /** Whether prices are live from DeFi Llama (false = fallback) */
  isLive: boolean;
  /**
   * Only the prices that are a live market rate (see `livePriceMap`), with
   * their print time. Anything graded against the market reads this, never
   * `prices`, which carries static fallbacks (xochi#568).
   */
  livePrices: Record<string, LivePrice>;
  /** `livePrices` up to LOSS_CHECK_MAX_AGE_SECONDS old: for the loss check alone. */
  lossCheckPrices: Record<string, LivePrice>;
  /** Whether the initial fetch is still loading */
  isLoading: boolean;
  /**
   * Estimate USD value for a token amount; null when the symbol is unpriced.
   * Never defaults to a $1 par: an unpriced volatile token (RAXOL is absent
   * from FALLBACK_PRICES by design) would be overvalued by orders of magnitude.
   */
  estimateUsd: (amount: number | string, symbol: string) => number | null;
}

/** USD value of `amount` at `prices[symbol]`, or null when the symbol has no price. */
export function estimateUsdFrom(
  prices: Record<string, number>,
  amount: number | string,
  symbol: string,
): number | null {
  const price = prices[symbol];
  if (price == null) return null;
  return parseAmountToNumber(amount) * price;
}

export function usePrices(): UsePricesReturn {
  const { data, isLoading } = useQuery({
    queryKey: ["prices"],
    queryFn: fetchPrices,
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: 2,
  });

  const prices = useMemo(() => (data ? shownPrices(data) : FALLBACK_PRICES), [data]);
  const isLive = data?.live ?? false;
  // Recomputed each render, not memoized on `data`: a failed refetch keeps the
  // last body, so a print can go stale with `data` unchanged.
  const now = Math.floor(Date.now() / 1000);
  const livePrices = data ? livePriceMap(data, now) : {};
  const lossCheckPrices = data ? livePriceMap(data, now, LOSS_CHECK_MAX_AGE_SECONDS) : {};

  const estimateUsd = (amount: number | string, symbol: string): number | null =>
    estimateUsdFrom(prices, amount, symbol);

  return { prices, isLive, livePrices, lossCheckPrices, isLoading, estimateUsd };
}
