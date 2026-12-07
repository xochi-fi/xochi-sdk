/**
 * What proving saves, from two real figures only: the fee the server names
 * for the unlock (`unlocks.ts`, "Verified fee 0.15%") and the quote's own fee
 * layers (`FeeBreakdown`: solver + Xochi + routing, the headline rate the
 * server charged this order; price impact and the network minimum are not
 * fees a proof changes). No quote, or no fee named: no saving, never a guess.
 *
 *     0.22% to 0.15%   on a $4,540 swap   save $3.18 on this swap
 *
 * A proof covers every swap for its 24 h life (the Oracle's TTL), so the rate
 * applies to each order in that window, not only this one.
 */

/** The order on screen, from its quote: the headline fee rate and the pay side in dollars. */
export interface OrderFee {
  /** Solver + Xochi + routing, in basis points, as the quote charged them. */
  feeBps: number;
  /** The pay amount in US dollars, or null without a price for the pay token. */
  inputUsd: number | null;
}

/** The order on screen as the Swap panel knows it: its fee layers and pay amount, priced later. */
export interface OrderQuote {
  /** Solver + Xochi + routing, in basis points, as the quote charged them. */
  feeBps: number;
  /** The pay amount in whole tokens, or null when unparseable. */
  inputTokens: number | null;
  fromSymbol: string;
}

/** The order in dollars: the pay amount at a live market price only (never a fallback price). */
export function orderFee(
  quote: OrderQuote | null,
  livePriceUsd: number | undefined,
): OrderFee | null {
  if (quote === null) return null;
  const usd =
    quote.inputTokens !== null && livePriceUsd !== undefined && livePriceUsd > 0
      ? quote.inputTokens * livePriceUsd
      : null;
  return { feeBps: quote.feeBps, inputUsd: usd !== null && Number.isFinite(usd) ? usd : null };
}

export interface Saving {
  /** This order's rate now, and with the proof, in basis points. */
  fromBps: number;
  toBps: number;
  diffBps: number;
  /** Dollars saved on this order, rounded to the cent; null below a cent or without a price. */
  usd: number | null;
}

/** `0.15%` (or `0.15 %`) as basis points; null for anything else. */
export function percentBps(text: string | null): number | null {
  if (text === null) return null;
  const match = /^(\d+(?:\.\d+)?)\s?%$/.exec(text.trim());
  if (match === null) return null;
  const bps = Number(match[1]) * 100;
  return Number.isFinite(bps) ? Math.round(bps * 100) / 100 : null;
}

/** The fee layers a proof can change, from a quote's breakdown. */
export function headlineBps(fees: {
  solverFeeBps: number;
  venueFeeBps: number;
  routingFeeBps: number;
}): number {
  return fees.solverFeeBps + fees.venueFeeBps + fees.routingFeeBps;
}

/**
 * The saving on this order, or null when there is none to state: no quote, no
 * fee named, or a named fee not below what the order pays now.
 */
export function proofSaving(namedFee: string | null, order: OrderFee | null): Saving | null {
  const toBps = percentBps(namedFee);
  if (toBps === null || order === null || !Number.isFinite(order.feeBps)) return null;
  const diffBps = Math.round((order.feeBps - toBps) * 100) / 100;
  if (diffBps <= 0) return null;
  const cents =
    order.inputUsd === null || !Number.isFinite(order.inputUsd) || order.inputUsd <= 0
      ? 0
      : Math.round((order.inputUsd * diffBps) / 100);
  return { fromBps: order.feeBps, toBps, diffBps, usd: cents >= 1 ? cents / 100 : null };
}

/** Basis points as a percent, to the whole basis point, trailing zeros cut: 7 to `0.07%`, 10 to `0.1%`, 6.5 to `0.07%`. */
export function formatBps(bps: number): string {
  return `${String(Math.round(bps) / 100)}%`;
}

/** `$3.18`, `$1,204.50`. */
export function formatUsd(usd: number): string {
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The short form for the row: `save $3.18`, else `save 0.07%`. */
export function savingShort(saving: Saving): string {
  return saving.usd === null
    ? `save ${formatBps(saving.diffBps)}`
    : `save ${formatUsd(saving.usd)}`;
}
