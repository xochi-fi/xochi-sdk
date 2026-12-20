import { describe, expect, it } from "vitest";
import { convertedFiat, formatFiat, formatUsdIn, usdPerUnit } from "./fiatDisplay.js";

const live = {
  EURe: { price: 1.25, updatedAt: 1 },
  ZCHF: { price: 1.1, updatedAt: 1 },
};

describe("display currency", () => {
  it("values EUR and CHF only from a live print", () => {
    expect(usdPerUnit("USD", {})).toBe(1);
    expect(usdPerUnit("EUR", live)).toBe(1.25);
    expect(usdPerUnit("CHF", live)).toBe(1.1);
    expect(usdPerUnit("EUR", {})).toBeNull();
    expect(usdPerUnit("EUR", { EURe: { price: 0, updatedAt: 1 } })).toBeNull();
  });

  it("converts, and stays in USD when there is no live rate", () => {
    expect(formatUsdIn(125, "EUR", live)).toBe("€100.00");
    expect(formatUsdIn(1100, "CHF", live)).toBe("CHF\u00a01,000.00");
    expect(formatUsdIn(125, "EUR", {})).toBe("$125.00");
    expect(formatUsdIn(null, "EUR", live)).toBe("--");
    expect(formatFiat(1234.5, "USD")).toBe("$1,234.50");
  });

  it("converts only when the currency has its own live rate, never to a USD wording", () => {
    expect(convertedFiat(125, "EUR", live)).toBe("€100.00");
    expect(convertedFiat(0.004, "EUR", live)).toBe("<€0.01");
    expect(convertedFiat(125, "USD", live)).toBeNull();
    expect(convertedFiat(125, "EUR", {})).toBeNull();
  });
});
