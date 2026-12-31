/**
 * Amount-too-small decline guidance (trade-widget-mvp.md Phase 3; fable
 * pass-1 3.3 and register R7).
 *
 * A below-the-minimum decline is guidance, never a dead end: the server names
 * the smallest amount that works (`minimum_amount_usd`), so the panel offers
 * "Increase to at least $X" and pre-fills the pay field with the converted
 * figure so one tap re-quotes at an amount the server just said it accepts.
 *
 * R7's rules, encoded:
 *   - `minimum_amount_usd` can be absent even on `amount_too_small` (solver
 *     declines may omit it; only the worker's own cost-guard branch always
 *     carries it). Never render a template with a missing number: absent
 *     figure means a figure-less CTA plus the served prose.
 *   - The pre-fill converts USD to the pay token via the price feed (exact
 *     for USD stables, which are 1:1 by definition when the feed is silent).
 *     When neither a price nor the stable assumption is available, the figure
 *     still renders in copy but the CTA stays figure-less: offering a number
 *     the click cannot honor is worse than offering the action alone.
 *   - `min_fillable_usd` feeds fine print only. It is the solver's own cost
 *     to fill, so an order at exactly that figure delivers almost nothing;
 *     it must never become the CTA number.
 *   - The conversion rounds UP. Rounding down can re-decline at the exact
 *     figure the server just recommended.
 */

import {
  amountAboveMaximumRetry,
  formatBaseUnits,
  isStableSymbol,
  parseBaseUnits,
} from "@xochi/client";
import { PRESET_DECIMALS } from "../utils/format.js";
import type { QuoteResponse } from "../types/intent.js";

export interface AmountTooSmallGuidance {
  /** Served minimum in USD for the body copy, or null when omitted (R7). */
  minimumUsd: number | null;
  /** Minimum rounded up to cents, shared by the increase label and pre-fill. */
  increaseUsd: string | null;
  /**
   * Pay-field pre-fill as a decimal string ("12.50"), or null when the CTA
   * must stay figure-less, or the minimum is over what the route takes.
   */
  prefillAmount: string | null;
  /** The suggested dollars or the rounded pay amount exceed an advertised limit. */
  exceedsMaximum: boolean;
  /** Solver floor for the fine-print line, transparency only. */
  fineprintUsd: number | null;
}

/**
 * Guidance for an `amount_too_small` decline, or null when the quote is not
 * one. Branches on the served machine key (`error_category`), never on the
 * error prose, per the wire contract.
 */
export function amountTooSmallGuidance(input: {
  quote: Pick<
    QuoteResponse,
    "errorCategory" | "minimumAmountUsd" | "minFillableUsd" | "maxOrderUsd"
  > | null;
  fromSymbol: string;
  fromDecimals: number;
  /** USD price of the pay token from the price feed; undefined when missing. */
  fromPriceUsd: number | undefined;
  /** The most the matrix lets one order on this route be worth. */
  maximumUsd?: number;
}): AmountTooSmallGuidance | null {
  const quote = input.quote;
  if (!quote || quote.errorCategory !== "amount_too_small") return null;

  const minimumUsd = plausibleUsd(quote.minimumAmountUsd);
  const cents = minimumUsd === null ? null : minimumCents(minimumUsd);
  const fineprintUsd = plausibleUsd(quote.minFillableUsd);
  const maximumUsd = Math.min(input.maximumUsd ?? Infinity, quote.maxOrderUsd ?? Infinity);

  return {
    minimumUsd,
    increaseUsd: cents === null ? null : fieldAmount(cents, 2),
    ...payPreset(cents, input, maximumUsd),
    fineprintUsd,
  };
}

/**
 * Served decline prose, capped to the same budget as ErrorDisplay's generic
 * path (errorCategory.ts). The guidance panel renders the sentence inside a
 * reassuring gold block, so upstream text is display data with a length
 * budget there, never unbounded instruction-shaped copy.
 */
export function truncateServedReason(reason: string): string {
  return reason.length > 100 ? reason.substring(0, 100) + "..." : reason;
}

/**
 * A served USD figure fit to drive copy and a one-tap pre-fill, or null.
 * The upper bound rejects nonsense magnitudes (a hostile or corrupt quote):
 * no real route minimum is near $1M, and beyond ~1e21 `toFixed` would emit
 * scientific notation into the pay field. Out of bounds means absent, which
 * R7 already handles as the figure-less CTA.
 */
const MAX_PLAUSIBLE_USD = 1_000_000;
function plausibleUsd(value: number | undefined): number | null {
  return typeof value === "number" && value > 0 && value <= MAX_PLAUSIBLE_USD ? value : null;
}

// Use the feed's decimal spelling, including prices such as 1e-7.
export function decimalRatio(value: number): [bigint, bigint] {
  const [mantissa, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const shift = Number(exponent) - fraction.length;
  const digits = BigInt(whole + fraction);
  return shift >= 0 ? [digits * 10n ** BigInt(shift), 1n] : [digits, 10n ** BigInt(-shift)];
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

function minimumCents(minimumUsd: number): bigint {
  const [amount, scale] = decimalRatio(minimumUsd);
  return ceilDiv(amount * 100n, scale);
}

function payPreset(
  cents: bigint | null,
  input: { fromSymbol: string; fromDecimals: number; fromPriceUsd: number | undefined },
  maximumUsd: number,
): Pick<AmountTooSmallGuidance, "prefillAmount" | "exceedsMaximum"> {
  if (cents === null) return { prefillAmount: null, exceedsMaximum: false };
  const exceeds = (amount: bigint, scale: bigint) => {
    if (!Number.isFinite(maximumUsd)) return false;
    const [cap, capScale] = decimalRatio(maximumUsd);
    return amount * capScale > cap * scale;
  };
  const price =
    input.fromPriceUsd && input.fromPriceUsd > 0
      ? input.fromPriceUsd
      : isStableSymbol(input.fromSymbol)
        ? 1
        : null;
  // Without a conversion price the dollar suggestion can still prove a breach.
  if (price === null || !Number.isFinite(price)) {
    return { prefillAmount: null, exceedsMaximum: exceeds(cents, 100n) };
  }

  // The first field step worth at least the cents printed on the button.
  const places = Math.min(input.fromDecimals, PRESET_DECIMALS);
  const [value, scale] = decimalRatio(price);
  const denominator = scale * 10n ** BigInt(places);
  const units = ceilDiv(cents * denominator, 100n * value);

  // Rounding up to a field step can take even an exact USD minimum over the cap.
  const exceedsMaximum = exceeds(units * value, denominator);
  return { prefillAmount: exceedsMaximum ? null : fieldAmount(units, places), exceedsMaximum };
}

// Trim trailing zeros, keeping two places where the token allows them.
function fieldAmount(units: bigint, places: number): string {
  const [whole, fraction = ""] = formatBaseUnits(units, places).split(".");
  return places === 0 ? whole : `${whole}.${fraction.padEnd(Math.min(2, places), "0")}`;
}

/**
 * Whether a held decline answered the origin now on the form. Its bounds are
 * in that origin token's base units, so after a chain or token switch they
 * would pre-fill at the wrong scale (18-decimal RAXOL units in a 6-decimal
 * USDC field). Addresses compare case-insensitively.
 */
export function declineMatchesOrigin(
  declined: { fromChainId: number; fromToken: string },
  fromChainId: number,
  fromTokenAddress: string,
): boolean {
  return (
    declined.fromChainId === fromChainId &&
    declined.fromToken.toLowerCase() === fromTokenAddress.toLowerCase()
  );
}

/** The over-the-maximum retry CTA: one line, the existing decline advice. */
export const AMOUNT_TOO_LARGE_RETRY_LABEL = "Try a smaller amount";

export interface AmountTooLargeGuidance {
  /** Pay-field pre-fill: the retry amount, every decimal, as a decimal string. */
  prefillAmount: string;
  /** The same amount for the button, display precision, never rounded up. */
  displayAmount: string;
}

/**
 * Guidance for an `amount_too_large` decline, or null when the quote is not
 * one or names no usable ceiling. `amountAboveMaximumRetry` sets the amount:
 * the smaller of the served `max_from_amount` (unless the cap is on the
 * destination leg, 0.3% under)
 * and `max_order_usd` converted at the feed price (1% under), floored, so a
 * small price move does not decline the retry again. A USD stable reads $1
 * when the feed is silent, as on the below-the-minimum path. A destination
 * unit cap (`max_to_amount`) sets no amount. The pre-fill carries every
 * decimal of that figure; the label truncates, which only ever shows less.
 * `fromAmount` is the declined request's amount (base units): the retry is
 * always below it, else there is none.
 */
export function amountTooLargeGuidance(input: {
  quote: Pick<QuoteResponse, "errorCategory" | "maxFromAmount" | "maxOrderUsd" | "limitLeg"> | null;
  fromSymbol: string;
  fromDecimals: number;
  fromPriceUsd: number | undefined;
  /** The declined request's `from_amount`, base units. */
  fromAmount: string;
}): AmountTooLargeGuidance | null {
  const price =
    input.fromPriceUsd && input.fromPriceUsd > 0
      ? input.fromPriceUsd
      : isStableSymbol(input.fromSymbol)
        ? 1
        : undefined;
  const quote = input.quote;
  const retry = amountAboveMaximumRetry({
    quote: quote
      ? {
          errorCategory: quote.errorCategory,
          maxFromAmount: quote.maxFromAmount,
          limitLeg: quote.limitLeg,
          maxOrderUsd: plausibleUsd(quote.maxOrderUsd) ?? undefined,
        }
      : null,
    fromDecimals: input.fromDecimals,
    fromPriceUsd: price,
    fromAmount: parseBaseUnits(input.fromAmount) ?? 0n,
  });
  if (retry === null) return null;
  return {
    prefillAmount: formatBaseUnits(retry.units, input.fromDecimals),
    displayAmount: truncateDecimals(formatBaseUnits(retry.units, input.fromDecimals), 6),
  };
}

function truncateDecimals(amount: string, places: number): string {
  const [whole, fraction = ""] = amount.split(".");
  const kept = fraction.slice(0, places).replace(/0+$/, "");
  return kept.length > 0 ? `${whole}.${kept}` : whole;
}

/**
 * A liquidity decline that names what THIS route takes right now (the
 * `X-Xochi-Liquidity-Hint-USD` rung, axol-io/Riddler#1601), worded for the
 * panel. The owner's copy rule: a few words per line, no explanation, and
 * never a privacy-mode switch (with Stealth chosen, never "try Public").
 */
export interface LiquidityCeilingGuidance {
  /** The served rung in USD; `0` means the route takes nothing right now. */
  hintUsd: number;
  /** One line: "Up to ~$500 on this route." or the `0` state. */
  title: string;
  /** "Use $500", or null at `0`. */
  ctaLabel: string | null;
  /**
   * Pay-field pre-fill for the CTA: the rung converted to the pay token and
   * rounded DOWN, so the re-quote never asks for more than the route takes.
   * Null at `0`, or when no price converts it (the copy still shows).
   */
  prefillAmount: string | null;
}

export const LIQUIDITY_NONE_TITLE = "No liquidity on this route. Try later.";

export const liquidityCeilingTitle = (hintUsd: number): string =>
  hintUsd > 0 ? `Up to ~$${hintUsd.toLocaleString("en-US")} on this route.` : LIQUIDITY_NONE_TITLE;

export const liquidityCeilingCta = (hintUsd: number): string | null =>
  hintUsd > 0 ? `Use $${hintUsd.toLocaleString("en-US")}` : null;

/**
 * Guidance for a `no_liquidity` decline that carried a route ceiling, or null
 * when it carried none (the generic liquidity copy stays). A USD stable reads
 * $1 when the feed is silent, as on the other decline paths; any other token
 * needs a live price for the pre-fill.
 */
export function liquidityCeilingGuidance(input: {
  errorCategory: string | undefined;
  hintUsd: number | undefined;
  fromSymbol: string;
  fromDecimals: number;
  fromPriceUsd: number | undefined;
}): LiquidityCeilingGuidance | null {
  const { hintUsd } = input;
  if (input.errorCategory !== "no_liquidity") return null;
  if (typeof hintUsd !== "number" || !Number.isFinite(hintUsd) || hintUsd < 0) return null;
  if (hintUsd > MAX_PLAUSIBLE_USD) return null;
  const price =
    input.fromPriceUsd && input.fromPriceUsd > 0
      ? input.fromPriceUsd
      : isStableSymbol(input.fromSymbol)
        ? 1
        : null;
  return {
    hintUsd,
    title: liquidityCeilingTitle(hintUsd),
    ctaLabel: liquidityCeilingCta(hintUsd),
    prefillAmount: hintUsd > 0 && price !== null ? usdToPayAmountDown(hintUsd, price, input) : null,
  };
}

function usdToPayAmountDown(
  usd: number,
  price: number,
  input: { fromDecimals: number },
): string | null {
  const places = Math.max(0, Math.min(input.fromDecimals, 6));
  const scale = 10 ** places;
  const units = Math.floor((usd / price) * scale);
  if (!Number.isSafeInteger(units) || units <= 0) return null;
  const whole = Math.floor(units / scale);
  const frac = String(units % scale)
    .padStart(places, "0")
    .replace(/0+$/, "");
  return frac.length > 0 ? `${whole}.${frac}` : String(whole);
}
