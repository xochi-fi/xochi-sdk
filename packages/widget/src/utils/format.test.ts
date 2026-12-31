import { describe, it, expect } from "vitest";
import { formatPayout, formatTokenAmount, payoutFieldDecimals, safeBigInt } from "./format.js";

// Regression: a USD-formatted estimatedGasCost ("0.05") reached a wei BigInt()
// call in QuoteDetails/TransactionPreview and white-screened the trade view.
// safeBigInt must never throw; the quote-display components route every numeric
// field through it.
describe("safeBigInt", () => {
  it("parses valid integer strings", () => {
    expect(safeBigInt("100")).toBe(100n);
    expect(safeBigInt("0")).toBe(0n);
    expect(safeBigInt("1000000000000000000")).toBe(1000000000000000000n);
  });

  it("returns the fallback for decimals and invalid input without throwing", () => {
    expect(safeBigInt("0.05")).toBe(0n); // the exact crash value
    expect(safeBigInt("1.5")).toBe(0n);
    expect(safeBigInt("abc")).toBe(0n);
    expect(safeBigInt("")).toBe(0n);
    expect(safeBigInt(null)).toBe(0n);
    expect(safeBigInt(undefined)).toBe(0n);
  });

  it("honors a custom fallback", () => {
    expect(safeBigInt("0.05", 7n)).toBe(7n);
    expect(safeBigInt(undefined, 42n)).toBe(42n);
  });
});

describe("formatPayout", () => {
  it.each([
    [0n, "0"],
    [1n, "<0.000001"],
    [999_999_999_999n, "<0.000001"],
    [1_000_000_000_000n, "0.000001"],
    [2_100_000_000_000_000n, "0.0021"],
    [1_234_567_890_000_000_000_000n, "1,234.56"],
  ])("prints %s wei as %s", (raw, text) => {
    expect(formatPayout(raw, 18)).toBe(text);
  });
});

// Characterization tests: pin the exact behavior of the raw-amount formatter
// extracted from OrderHistory/ActivityFeed (string input, up to 4 decimals,
// trailing zeros trimmed, no separators, "..." on invalid input).
describe("payoutFieldDecimals", () => {
  // The 390px payout field holds 9 characters at its type floor (#16
  // regression: "14,205.38" at 13px clipped its last digit). Every payout below
  // 10,000,000 has to fit, and the field must never overstate the payout.
  const field = (raw: bigint, decimals: number) =>
    formatTokenAmount(raw, decimals, payoutFieldDecimals(raw, decimals));

  it("fits every payout below 10,000,000 in 9 characters", () => {
    const worst = [
      "0.999999999999999999",
      "9.999999999999999999",
      "999.999999999999999999",
      "99999.999999999999999999",
      "999999.999999999999999999",
      "1000000.000000000000000000",
      "9999999.999999999999999999",
    ];
    for (const whole of worst) {
      const [int, frac = ""] = whole.split(".");
      const raw = BigInt(int + frac.padEnd(18, "0").slice(0, 18));
      expect(field(raw, 18).length, whole).toBeLessThanOrEqual(9);
    }
  });

  it("truncates, never rounding a payout up", () => {
    // 14,205.389 RAXOL and 123,456.99 RAXOL.
    expect(field(14_205_389_000_000_000_000_000n, 18)).toBe("14,205.38");
    expect(field(123_456_990_000_000_000_000_000n, 18)).toBe("123,456");
  });
});
