// Copyright (c) 2025-2026 Xochi Contributors
// SPDX-License-Identifier: MIT

/**
 * The retry amount for an `amount_too_large` decline (axol-io/Riddler#1533,
 * #1535, served by the Worker as top-level siblings of `max_order_usd`).
 *
 * A decline can carry two ceilings, and either may be the tighter:
 *
 * - `max_from_amount`: origin base units, exact. That amount clears the origin
 *   cap and one unit more fails. Served only where the solver can state it
 *   (today a RAXOL origin, off the same mark it sized the quote with).
 * - `max_order_usd`: a USD ceiling, which may be tighter than the origin cap
 *   (a destination policy or a pair cap). Converting it to origin units needs
 *   the caller's price, so the result is an estimate; it is floored, never
 *   rounded up.
 *
 * The retry is the smaller of the two. Absent fields mean no unit guidance:
 * nothing here invents a figure. The quote that follows still decides.
 */

import type { QuoteResponse } from "./machine/wire.js";

const BASE_UNITS = /^[1-9][0-9]{0,77}$/;

/**
 * A canonical positive decimal integer string as a bigint, or null for
 * anything else (absent, zero, signed, exponent, fraction, padded).
 */
export function parseBaseUnits(value: string | undefined | null): bigint | null {
  return typeof value === "string" && BASE_UNITS.test(value) ? BigInt(value) : null;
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
    decimals > 36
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
  quote: Pick<QuoteResponse, "errorCategory" | "maxFromAmount" | "maxOrderUsd"> | null | undefined;
  /** The origin token's decimals: the unit `max_from_amount` is served in. */
  fromDecimals: number;
  /** USD per origin token, for the `max_order_usd` conversion; omit when unknown. */
  fromPriceUsd?: number | undefined;
}

export interface AmountAboveMaximumRetry {
  /** The `from_amount` to retry with, origin base units. */
  units: bigint;
  /** Which ceiling set it: the exact unit cap or the converted USD cap. */
  source: "max_from_amount" | "max_order_usd";
}

/**
 * The largest `from_amount` an `amount_too_large` decline says to retry with:
 * the smaller of `max_from_amount` and `max_order_usd` converted at
 * `fromPriceUsd`. Null when the quote is not that decline or neither figure is
 * usable. Branches on the served machine key, never on the prose.
 */
export function amountAboveMaximumRetry(
  input: AmountAboveMaximumRetryInput,
): AmountAboveMaximumRetry | null {
  const quote = input.quote;
  if (!quote || quote.errorCategory !== "amount_too_large") return null;

  const exact = parseBaseUnits(quote.maxFromAmount);
  const converted =
    typeof quote.maxOrderUsd === "number" && typeof input.fromPriceUsd === "number"
      ? usdToBaseUnitsFloor(quote.maxOrderUsd, input.fromPriceUsd, input.fromDecimals)
      : null;

  const candidates: AmountAboveMaximumRetry[] = [];
  if (exact !== null) candidates.push({ units: exact, source: "max_from_amount" });
  if (converted !== null && converted > 0n) {
    candidates.push({ units: converted, source: "max_order_usd" });
  }
  if (candidates.length === 0) return null;
  // Ties go to the exact figure, pushed first.
  return candidates.reduce((best, next) => (next.units < best.units ? next : best));
}
