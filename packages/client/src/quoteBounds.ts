// Copyright (c) 2025-2026 Xochi Contributors
// SPDX-License-Identifier: MIT

/**
 * The retry amount for an `amount_too_large` decline (axol-io/Riddler#1533,
 * #1535, served by the Worker as top-level siblings of `max_order_usd`).
 *
 * A decline can carry two ceilings, and either may be the tighter:
 *
 * - `max_from_amount`: origin base units, the largest amount the origin cap
 *   accepts at this quote's price (today a RAXOL origin, off the mark the
 *   solver sized the quote with). The re-quote prices again, so any uptick
 *   moves it. It is read unless `leg` is `destination`: Riddler's pair-cap
 *   refusal (the RAXOL path) sends it with no `leg` at all.
 * - `max_order_usd`: a USD ceiling, which may be tighter than the origin cap
 *   (a destination policy or a pair cap). Converting it to origin units needs
 *   the caller's price (or $1 for a silent stable feed), so it is an estimate.
 *
 * The retry is the smaller of the two, each taken below its ceiling so a small
 * price move does not decline the retry again: `max_from_amount` less
 * `MAX_FROM_AMOUNT_MARGIN_BPS`, the converted `max_order_usd` less
 * `MAX_ORDER_USD_MARGIN_BPS`, both floored to base units.
 *
 * A destination-leg cap gets no unit retry: `max_to_amount` is in payout units
 * and turning it into an origin amount needs a rate a decline does not carry.
 * Only its `max_order_usd`, converted at the origin price, can set the retry;
 * that is conservative because fees keep the payout below the origin value.
 *
 * Absent fields mean no unit guidance: nothing here invents a figure. The
 * quote that follows still decides.
 */

import type { QuoteResponse } from "./machine/wire.js";
import { BASE_UNIT_PATTERN } from "./shared/schemas.js";

/**
 * The most decimals a token may declare here. ERC-20 tokens in use stop at
 * 18 (24 for a few); 36 leaves room while keeping `10n ** shift` small.
 */
export const MAX_CONVERSION_DECIMALS = 36;

/**
 * Basis points the `max_from_amount` retry sits under the served cap (0.3%):
 * that cap is exact at the quote's own mark, so it only has to absorb the
 * mark moving between the decline and the re-quote.
 */
export const MAX_FROM_AMOUNT_MARGIN_BPS = 30n;
/**
 * Basis points the converted `max_order_usd` retry sits under the cap (1%):
 * it is converted at the caller's price, not the solver's, so it also has to
 * absorb the gap between the two feeds (a stable printing $1.0002, say).
 */
export const MAX_ORDER_USD_MARGIN_BPS = 100n;

const underBy = (units: bigint, bps: bigint): bigint => (units * (10_000n - bps)) / 10_000n;

/**
 * A canonical positive decimal integer string as a bigint, or null for
 * anything else (absent, zero, signed, exponent, fraction, padded).
 */
export function parseBaseUnits(value: string | undefined | null): bigint | null {
  return typeof value === "string" && BASE_UNIT_PATTERN.test(value) ? BigInt(value) : null;
}

/** A finite positive number as `coef * 10^exp`, exactly as JavaScript prints it. */
function decimalParts(value: number): { coef: bigint; exp: number } | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(value));
  if (!match) return null;
  const [, whole, fraction = "", exponent = "0"] = match;
  return { coef: BigInt(whole + fraction), exp: Number(exponent) - fraction.length };
}

/**
 * `floor(usd / priceUsd * 10^decimals)` in exact integer arithmetic over the
 * numbers' printed decimal forms, or null when either is not a finite positive
 * number or the decimals are not a small non-negative integer.
 */
export function usdToBaseUnitsFloor(
  usd: number,
  priceUsd: number,
  decimals: number,
): bigint | null {
  const cap = decimalParts(usd);
  const price = decimalParts(priceUsd);
  if (
    cap === null ||
    price === null ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > MAX_CONVERSION_DECIMALS
  ) {
    return null;
  }
  const shift = cap.exp - price.exp + decimals;
  return shift >= 0
    ? (cap.coef * 10n ** BigInt(shift)) / price.coef
    : cap.coef / (price.coef * 10n ** BigInt(-shift));
}

/**
 * Base units as an exact decimal string for an amount field: no grouping,
 * trailing fractional zeros trimmed ("163398.692810457516339869").
 */
export function formatBaseUnits(units: bigint, decimals: number): string {
  const digits = units.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : whole;
}

export interface AmountAboveMaximumRetryInput {
  quote:
    | Pick<QuoteResponse, "errorCategory" | "maxFromAmount" | "maxOrderUsd" | "limitLeg">
    | null
    | undefined;
  /** The origin token's decimals: the unit `max_from_amount` is served in. */
  fromDecimals: number;
  /** USD per origin token, for the `max_order_usd` conversion; omit when unknown. */
  fromPriceUsd?: number | undefined;
  /**
   * The `from_amount` (origin base units) that declined. The retry is always
   * below it: a ceiling at or above it (a feed price under the solver's mark,
   * or a misbehaving server) offers nothing rather than the same amount again.
   */
  fromAmount: bigint;
}

export interface AmountAboveMaximumRetry {
  /** The `from_amount` to retry with, origin base units, under the ceiling by its margin. */
  units: bigint;
  /** Which ceiling set it: the unit cap or the converted USD cap. */
  source: "max_from_amount" | "max_order_usd";
}

/**
 * The `from_amount` to retry an `amount_too_large` decline with: the smaller
 * of `max_from_amount` (unless `leg` is `destination`) and `max_order_usd`
 * converted at `fromPriceUsd`, each less its margin and floored. Null unless
 * that is strictly below `fromAmount`, and null when the quote is not that
 * decline or no figure is usable. A served `max_order_usd` that cannot be
 * converted (no `fromPriceUsd`) also gives null: it may be the tighter cap
 * (it includes the destination's), so a figure from `max_from_amount` alone
 * could predictably decline again. Branches on the served machine key, never
 * on the prose.
 */
export function amountAboveMaximumRetry(
  input: AmountAboveMaximumRetryInput,
): AmountAboveMaximumRetry | null {
  const quote = input.quote;
  if (!quote || quote.errorCategory !== "amount_too_large") return null;

  const unitCap = quote.limitLeg === "destination" ? null : parseBaseUnits(quote.maxFromAmount);
  const usdCap =
    typeof quote.maxOrderUsd === "number" && typeof input.fromPriceUsd === "number"
      ? usdToBaseUnitsFloor(quote.maxOrderUsd, input.fromPriceUsd, input.fromDecimals)
      : null;
  // A USD cap we cannot convert may be the tighter one: offer no figure.
  if (typeof quote.maxOrderUsd === "number" && usdCap === null) return null;

  const candidates: AmountAboveMaximumRetry[] = [];
  if (unitCap !== null) {
    const units = underBy(unitCap, MAX_FROM_AMOUNT_MARGIN_BPS);
    if (units > 0n) candidates.push({ units, source: "max_from_amount" });
  }
  if (usdCap !== null) {
    const units = underBy(usdCap, MAX_ORDER_USD_MARGIN_BPS);
    if (units > 0n) candidates.push({ units, source: "max_order_usd" });
  }
  if (candidates.length === 0) return null;
  // Ties go to the unit cap, pushed first.
  const best = candidates.reduce((low, next) => (next.units < low.units ? next : low));
  // Never offer the amount that declined, or more.
  return best.units < input.fromAmount ? best : null;
}
