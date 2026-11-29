// Copyright (c) 2025-2026 Xochi Contributors
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import {
  amountAboveMaximumRetry,
  formatBaseUnits,
  parseBaseUnits,
  usdToBaseUnitsFloor,
} from "./quoteBounds.js";
import { QuoteResponseSchema } from "./shared/schemas.js";
import { mapQuoteResponse } from "./machine/wire.js";

// Riddler same_chain_quote_test.exs: a $250 RAXOL -> USDG pair cap at a solver
// mark of $0.00153 serves max_from_amount = div(250 * 10^23, 153), the cap at
// that quote's price.
const RAXOL_MAX = 163398692810457516339869n;
const RAXOL_MAX_STRING = RAXOL_MAX.toString();
const RAXOL_DECIMALS = 18;

const decline = (fields: Record<string, unknown>) => ({
  success: true,
  preview: true,
  can_solve: false,
  expiry: "2026-11-29T16:00:30Z",
  error: "Amount above the maximum for this trade. Try a smaller amount.",
  error_category: "amount_too_large",
  settlement_options: [],
  ...fields,
});

describe("decline wire fields", () => {
  it("parses the Worker's top-level unit hints and maps them as strings", () => {
    const parsed = QuoteResponseSchema.parse(
      decline({
        max_order_usd: 250,
        max_from_amount: RAXOL_MAX_STRING,
        leg: "origin",
      }),
    );
    const quote = mapQuoteResponse(parsed);
    expect(quote.maxOrderUsd).toBe(250);
    expect(quote.maxFromAmount).toBe(RAXOL_MAX_STRING);
    expect(quote.maxToAmount).toBeUndefined();
    expect(quote.limitLeg).toBe("origin");
    expect(() => JSON.stringify(quote)).not.toThrow();
  });

  it("maps a destination unit cap", () => {
    const quote = mapQuoteResponse(
      QuoteResponseSchema.parse(decline({ max_to_amount: "250000000", leg: "destination" })),
    );
    expect(quote.maxToAmount).toBe("250000000");
    expect(quote.limitLeg).toBe("destination");
  });

  it("drops a malformed hint without failing the decline", () => {
    for (const bad of ["0", "-1", "1e24", "1.5", "0123", " 1", 1000, null]) {
      const parsed = QuoteResponseSchema.safeParse(
        decline({ max_from_amount: bad, max_to_amount: bad, leg: "sideways" }),
      );
      expect(parsed.success).toBe(true);
      if (!parsed.success) continue;
      const quote = mapQuoteResponse(parsed.data);
      expect(quote.maxFromAmount).toBeUndefined();
      expect(quote.maxToAmount).toBeUndefined();
      expect(quote.limitLeg).toBeUndefined();
      expect(quote.errorCategory).toBe("amount_too_large");
    }
  });
});

describe("parseBaseUnits", () => {
  it("reads only canonical positive integers, exactly", () => {
    expect(parseBaseUnits(RAXOL_MAX_STRING)).toBe(RAXOL_MAX);
    for (const bad of [undefined, null, "", "0", "-5", "1e3", "1.0", "007"]) {
      expect(parseBaseUnits(bad)).toBeNull();
    }
  });
});

describe("usdToBaseUnitsFloor", () => {
  it("matches Riddler's exact floor at the solver mark", () => {
    expect(usdToBaseUnitsFloor(250, 0.00153, RAXOL_DECIMALS)).toBe(RAXOL_MAX);
  });

  it("handles exponent-printed numbers and refuses non-positive inputs", () => {
    expect(usdToBaseUnitsFloor(1, 1e-7, 6)).toBe(10_000_000_000_000n);
    expect(usdToBaseUnitsFloor(1e21, 1, 0)).toBe(10n ** 21n);
    expect(usdToBaseUnitsFloor(0, 1, 6)).toBeNull();
    expect(usdToBaseUnitsFloor(1, 0, 6)).toBeNull();
    expect(usdToBaseUnitsFloor(Number.NaN, 1, 6)).toBeNull();
    expect(usdToBaseUnitsFloor(1, 1, 1.5)).toBeNull();
  });
});

describe("formatBaseUnits", () => {
  it("prints base units exactly, without grouping", () => {
    expect(formatBaseUnits(RAXOL_MAX, RAXOL_DECIMALS)).toBe("163398.692810457516339869");
    expect(formatBaseUnits(250_000_000n, 6)).toBe("250");
    expect(formatBaseUnits(1n, 6)).toBe("0.000001");
    expect(formatBaseUnits(5n, 0)).toBe("5");
  });
});

describe("amountAboveMaximumRetry", () => {
  const quote = (fields: {
    maxFromAmount?: string;
    maxOrderUsd?: number;
    limitLeg?: "origin" | "destination";
  }) => ({ errorCategory: "amount_too_large", limitLeg: "origin" as const, ...fields });

  it("retries 0.3% under max_from_amount on an origin-leg cap", () => {
    // The widget's own mark ($0.0015) converts $250 to more units than the
    // solver's, so the unit cap sets the retry.
    const retry = amountAboveMaximumRetry({
      quote: quote({ maxFromAmount: RAXOL_MAX_STRING, maxOrderUsd: 250 }),
      fromDecimals: RAXOL_DECIMALS,
      fromPriceUsd: 0.0015,
    });
    expect(retry).toEqual({ units: (RAXOL_MAX * 9_970n) / 10_000n, source: "max_from_amount" });
  });

  it("retries 1% under the converted max_order_usd when that is tighter", () => {
    const retry = amountAboveMaximumRetry({
      quote: quote({ maxFromAmount: RAXOL_MAX_STRING, maxOrderUsd: 250 }),
      fromDecimals: RAXOL_DECIMALS,
      fromPriceUsd: 0.00153,
    });
    // Same cap from both: 1% under beats 0.3% under.
    expect(retry).toEqual({ units: (RAXOL_MAX * 9_900n) / 10_000n, source: "max_order_usd" });
    // A $600 USDT cap on a silent feed ($1): 594 USDT, so a $1.0002 print
    // ($594.12) still clears the cap.
    expect(
      amountAboveMaximumRetry({
        quote: quote({ maxOrderUsd: 600 }),
        fromDecimals: 6,
        fromPriceUsd: 1,
      }),
    ).toEqual({ units: 594_000_000n, source: "max_order_usd" });
  });

  it("reads max_from_amount only on an origin-leg cap", () => {
    for (const limitLeg of ["destination", undefined] as const) {
      expect(
        amountAboveMaximumRetry({
          quote: { ...quote({ maxFromAmount: RAXOL_MAX_STRING }), limitLeg },
          fromDecimals: RAXOL_DECIMALS,
        }),
      ).toBeNull();
    }
  });

  it("offers nothing without a usable figure", () => {
    // A USD cap without a price is no unit guidance.
    expect(
      amountAboveMaximumRetry({ quote: quote({ maxOrderUsd: 600 }), fromDecimals: 6 }),
    ).toBeNull();
    expect(
      amountAboveMaximumRetry({ quote: quote({}), fromDecimals: 6, fromPriceUsd: 1 }),
    ).toBeNull();
    // A cap so small that the margin floors it to zero.
    expect(
      amountAboveMaximumRetry({ quote: quote({ maxFromAmount: "1" }), fromDecimals: 0 }),
    ).toBeNull();
  });

  it("answers only an amount_too_large decline", () => {
    for (const errorCategory of ["no_liquidity", "amount_too_small", undefined]) {
      expect(
        amountAboveMaximumRetry({
          quote: {
            errorCategory,
            limitLeg: "origin",
            maxFromAmount: RAXOL_MAX_STRING,
            maxOrderUsd: 250,
          },
          fromDecimals: RAXOL_DECIMALS,
          fromPriceUsd: 0.00153,
        }),
      ).toBeNull();
    }
    expect(amountAboveMaximumRetry({ quote: null, fromDecimals: 6 })).toBeNull();
  });
});
