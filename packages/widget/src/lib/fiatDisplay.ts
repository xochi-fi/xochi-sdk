/**
 * Values in the reader's display currency (Preferences), from the same
 * `/api/prices` feed that prices everything else: EUR from the live EURe
 * print, GBP from tGBP, CHF from ZCHF. With no live print the value stays in
 * USD rather than convert at a stale or pegged rate.
 */

import type { PreferenceCurrency } from "@xochi/widget-lib";
import type { LivePrice } from "../hooks/usePrices.js";

/** The token whose live USD price is one unit of each currency. */
const REFERENCE_TOKEN: Readonly<Record<Exclude<PreferenceCurrency, "USD">, string>> = {
  EUR: "EURe",
  GBP: "tGBP",
  CHF: "ZCHF",
};

/** USD per one unit of `currency`, or null when no live print values it. */
export function usdPerUnit(
  currency: PreferenceCurrency,
  livePrices: Readonly<Record<string, LivePrice>>,
): number | null {
  if (currency === "USD") return 1;
  const price = livePrices[REFERENCE_TOKEN[currency]]?.price;
  return price !== undefined && Number.isFinite(price) && price > 0 ? price : null;
}

const FORMATS = new Map<string, Intl.NumberFormat>();

/** `amount` of `currency` as `$1,234.50`, `€1,234.50`, `£1,234.50`, `CHF 1,234.50`. */
export function formatFiat(amount: number, currency: string): string {
  let format = FORMATS.get(currency);
  if (format === undefined) {
    format = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay: "symbol",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    FORMATS.set(currency, format);
  }
  return format.format(amount);
}

/**
 * A USD value shown in `currency` ("--" when unpriced). Falls back to USD
 * when `currency` has no live rate, so the figure is never converted at a guess.
 */
export function formatUsdIn(
  usd: number | null,
  currency: PreferenceCurrency,
  livePrices: Readonly<Record<string, LivePrice>>,
): string {
  if (usd == null) return "--";
  const rate = usdPerUnit(currency, livePrices);
  return rate === null ? formatFiat(usd, "USD") : formatFiat(usd / rate, currency);
}

/** `formatFiat`, but a positive amount under one cent reads "<€0.01", never zero. */
const formatCents = (amount: number, currency: string): string =>
  amount > 0 && amount < 0.005 ? `<${formatFiat(0.01, currency)}` : formatFiat(amount, currency);

/**
 * What an amount of a token is worth, as the picker and Trade show it: as
 * `formatUsdIn`, but "<€0.01" under one cent, and "--" at a price of 0 or less.
 */
export function formatValueIn(
  usd: number | null,
  currency: PreferenceCurrency,
  livePrices: Readonly<Record<string, LivePrice>>,
): string {
  if (usd === null || !(usd > 0)) return "--";
  return convertedFiat(usd, currency, livePrices) ?? formatCents(usd, "USD");
}

/**
 * A USD value in `currency` for a figure that also has a USD wording of its
 * own: null when `currency` is USD or has no live rate, so the caller keeps
 * that wording unchanged. A positive value under one cent reads "<€0.01".
 */
export function convertedFiat(
  usd: number,
  currency: PreferenceCurrency,
  livePrices: Readonly<Record<string, LivePrice>>,
): string | null {
  if (currency === "USD") return null;
  const rate = usdPerUnit(currency, livePrices);
  if (rate === null) return null;
  return formatCents(usd / rate, currency);
}
