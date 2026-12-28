import { describe, expect, it } from "vitest";
import { PRICE_MAX_AGE_SECONDS, livePriceMap } from "../hooks/usePrices.js";
import { convertedFiat, formatFiat, formatUsdIn, usdPerUnit } from "./fiatDisplay.js";

const live = {
  EURe: { price: 1.25, updatedAt: 1 },
  tGBP: { price: 1.28, updatedAt: 1 },
  ZCHF: { price: 1.1, updatedAt: 1 },
};

/** The feed's `/api/prices` body with one tGBP entry, `ageSeconds` old. */
const feed = (ageSeconds: number, source: "defillama" | "fallback" = "defillama") =>
  livePriceMap(
    {
      prices: { tGBP: 1.28 },
      live: true,
      sources: { tGBP: source },
      updated_at: { tGBP: NOW - ageSeconds },
    },
    NOW,
  );
const NOW = 1_800_000_000;

describe("display currency", () => {
  it("shows dollars when the feed's GBP rate is too old or a fallback", () => {
    // A print every 30 minutes, a few minutes late, never lapses.
    expect(formatUsdIn(128, "GBP", feed(35 * 60))).toBe("£100.00");
    expect(formatUsdIn(128, "GBP", feed(46 * 60))).toBe("$128.00");
    expect(formatUsdIn(128, "GBP", feed(PRICE_MAX_AGE_SECONDS))).toBe("£100.00");
    expect(formatUsdIn(128, "GBP", feed(PRICE_MAX_AGE_SECONDS + 1))).toBe("$128.00");
    expect(convertedFiat(128, "GBP", feed(PRICE_MAX_AGE_SECONDS + 1))).toBeNull();
    expect(formatUsdIn(128, "GBP", feed(0, "fallback"))).toBe("$128.00");
  });

  it("values EUR, GBP and CHF only from a live print", () => {
    expect(usdPerUnit("USD", {})).toBe(1);
    expect(usdPerUnit("EUR", live)).toBe(1.25);
    expect(usdPerUnit("CHF", live)).toBe(1.1);
    expect(usdPerUnit("GBP", live)).toBe(1.28);
    expect(usdPerUnit("EUR", {})).toBeNull();
    expect(usdPerUnit("GBP", { EURe: live.EURe, ZCHF: live.ZCHF })).toBeNull();
    expect(usdPerUnit("EUR", { EURe: { price: 0, updatedAt: 1 } })).toBeNull();
  });

  it("converts, and stays in USD when there is no live rate", () => {
    expect(formatUsdIn(125, "EUR", live)).toBe("€100.00");
    expect(formatUsdIn(1100, "CHF", live)).toBe("CHF\u00a01,000.00");
    expect(formatUsdIn(1580.16, "GBP", live)).toBe("£1,234.50");
    expect(formatUsdIn(125, "EUR", {})).toBe("$125.00");
    expect(formatUsdIn(125, "GBP", {})).toBe("$125.00");
    expect(formatUsdIn(null, "EUR", live)).toBe("--");
    expect(formatFiat(1234.5, "USD")).toBe("$1,234.50");
  });

  it("converts only when the currency has its own live rate, never to a USD wording", () => {
    expect(convertedFiat(125, "EUR", live)).toBe("€100.00");
    expect(convertedFiat(0.004, "EUR", live)).toBe("<€0.01");
    expect(convertedFiat(0.004, "GBP", live)).toBe("<£0.01");
    expect(convertedFiat(125, "GBP", {})).toBeNull();
    expect(convertedFiat(125, "USD", live)).toBeNull();
    expect(convertedFiat(125, "EUR", {})).toBeNull();
  });
});
