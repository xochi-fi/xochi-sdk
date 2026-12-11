/**
 * What proving saves, from two real figures only: the fee the server names
 * for the unlock (`unlocks.ts`, "Verified fee 0.15%") and the quote's own fee
 * layers (the server's `feeBreakdown`: solver + Xochi + routing, the headline
 * rate it charged this order; price impact and the network minimum are not
 * fees a proof changes). No quote, or no fee named: no saving, never a guess.
 *
 *     Prove: 0.15% fee instead of 0.22% for 24h
 *
 * A proof covers every swap for its 24 h life (the Oracle's TTL), so the
 * saving is stated as a rate, never in dollars: it holds for each order in
 * that window, whatever its amount, and needs no price.
 *
 * The server names one fee per tier, the stable cell of its schedule, so a
 * saving is stated only for a quote charged at the stable rate
 * (`assetClassFromRate`): set against a volatile quote it would overstate the
 * saving about 2.3x. Only the server's own breakdown counts; the client's
 * derived breakdown is a guess, and no saving is built on a guess. A saving
 * is only ever what proving would bring: a held proof is not credited with
 * one, since the quote on screen may still charge the full fee.
 */

import { assetClassFromRate } from "@xochi/client";

/** The order on screen, from its quote: the headline fee rate it was charged. */
export interface OrderFee {
  /** Solver + Xochi + routing, in basis points, from the server's breakdown. */
  feeBps: number;
  /** The quote was charged at the stable schedule (the cell the server's named fee is). */
  stable: boolean;
}

/** The order on screen as the Swap panel knows it: its fee layers and the chain it pays from. */
export interface OrderQuote {
  /** Solver + Xochi + routing, in basis points, from the server's own breakdown. */
  feeBps: number;
  /** The quote's rate matches the stable schedule at the wallet's score. */
  stable: boolean;
  /** The chain the order pays from. */
  chainId: number;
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
 * The Trust row's view of the order on screen, or null when there is none to
 * state a saving on: no quote on screen, a quote being replaced (`refreshing`)
 * or not the one the form asks for (`matches`), or no server breakdown.
 */
export function trustOrderOf(input: {
  quote:
    | {
        feeBreakdown?: { solverFeeBps: number; venueFeeBps: number; routingFeeBps: number } | null;
        xochiFeeRate?: string | null;
      }
    | null
    | undefined;
  ready: boolean;
  refreshing: boolean;
  matches: boolean;
  chainId: number;
  trustScore: number;
}): OrderQuote | null {
  const { quote } = input;
  if (!input.ready || input.refreshing || !input.matches) return null;
  const breakdown = quote?.feeBreakdown;
  if (breakdown === undefined || breakdown === null) return null;
  const feeBps = headlineBps(breakdown);
  if (!Number.isFinite(feeBps)) return null;
  return {
    feeBps,
    stable: assetClassFromRate(input.trustScore, quote?.xochiFeeRate) === "stable",
    chainId: input.chainId,
  };
}

/** The order's fee, or null without a quote or for one on a chain the Trust row does not read. */
export function orderFee(quote: OrderQuote | null, chainIds: readonly number[]): OrderFee | null {
  if (quote === null || !chainIds.includes(quote.chainId)) return null;
  return { feeBps: quote.feeBps, stable: quote.stable };
}

export interface Saving {
  /** This route's rate now, and with the proof, in basis points. */
  fromBps: number;
  toBps: number;
  diffBps: number;
}

/** `0.15%` (or `0.15 %`) as basis points; null for anything else. */
export function percentBps(text: string | null): number | null {
  if (text === null) return null;
  const match = /^(\d+(?:\.\d+)?)\s?%$/.exec(text.trim());
  if (match === null) return null;
  const bps = Number(match[1]) * 100;
  return Number.isFinite(bps) ? Math.round(bps * 100) / 100 : null;
}

/**
 * The rate proving would bring on this route, or null when there is none to
 * state: no quote, no fee named, a quote not at the stable rate the named fee
 * is for, or a named fee less than one basis point below what the order pays.
 */
export function proofSaving(namedFee: string | null, order: OrderFee | null): Saving | null {
  const toBps = percentBps(namedFee);
  if (toBps === null || order === null || !order.stable || !Number.isFinite(order.feeBps))
    return null;
  const diffBps = Math.round((order.feeBps - toBps) * 100) / 100;
  if (diffBps < 1) return null;
  return { fromBps: order.feeBps, toBps, diffBps };
}

/** Basis points as a percent, to a tenth of a basis point, trailing zeros cut: 7 to `0.07%`, 10 to `0.1%`, 12.5 to `0.125%`. */
export function formatBps(bps: number): string {
  return `${String(Math.round(bps * 10) / 1000)}%`;
}
