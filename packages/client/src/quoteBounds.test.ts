// Copyright (c) 2025-2026 Xochi Contributors
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import retryVectors from "../../../proofs/quoteBounds/vectors.json";
import {
  amountAboveMaximumRetry,
  formatBaseUnits,
  parseBaseUnits,
  usdToBaseUnitsFloor,
} from "./quoteBounds.js";
import { QuoteResponseSchema } from "./shared/schemas.js";
import { isQuoteResponseWire, mapQuoteResponse } from "./machine/wire.js";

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
  it("parses Riddler's real RAXOL pair-cap body (no leg) and maps it as strings", () => {
    // same_chain_quote_test.exs: the pair-cap refusal carries max_order_usd
    // 250.0 and max_from_amount, and no `leg`.
    const quote = mapQuoteResponse(
      QuoteResponseSchema.parse(decline({ max_order_usd: 250, max_from_amount: RAXOL_MAX_STRING })),
    );
    expect(quote.maxOrderUsd).toBe(250);
    expect(quote.maxFromAmount).toBe(RAXOL_MAX_STRING);
    expect(quote.maxToAmount).toBeUndefined();
    expect(quote.limitLeg).toBeUndefined();
    expect(() => JSON.stringify(quote)).not.toThrow();
  });

  it.each([undefined, 250, 263.18])("ignores legacy liquidity ceilings (%s)", (legacy) => {
    const raw = decline({
      error_category: "no_liquidity",
      error: "Solver inventory has $263.18 available",
      max_order_usd: legacy,
      max_to_amount: "263180000",
    });
    expect(isQuoteResponseWire(raw)).toBe(true);
    if (!isQuoteResponseWire(raw)) throw new Error("Invalid fixture");
    expect(mapQuoteResponse(raw)).toMatchObject({
      error: "Not enough liquidity for this route.",
      liquidityHintUsd: undefined,
      maxOrderUsd: undefined,
      maxToAmount: undefined,
    });
  });

  it.each([
    ["250", 250],
    ["0", 0],
    ["1", 1],
    ["50", 50],
    ["100000", 100_000],
    ["263.18", undefined],
    ["2.5e2", undefined],
    ["0250", undefined],
    ["250, 250", undefined],
    ["-1", undefined],
    ["0.0", undefined],
    ["", undefined],
    [null, undefined],
  ] as const)("accepts only published bucket headers (%s)", (hint, expected) => {
    const inventory = QuoteResponseSchema.parse(decline({ error_category: "no_liquidity" }));
    expect(mapQuoteResponse(inventory, hint).liquidityHintUsd).toBe(expected);
    const policyCap = QuoteResponseSchema.parse(decline({ max_order_usd: 250 }));
    expect(mapQuoteResponse(policyCap, hint).liquidityHintUsd).toBeUndefined();
  });

  it("maps an origin-leg cap's leg", () => {
    const quote = mapQuoteResponse(
      QuoteResponseSchema.parse(decline({ max_order_usd: 250, leg: "origin" })),
    );
    expect(quote.limitLeg).toBe("origin");
  });

  it("maps a destination unit cap", () => {
    const quote = mapQuoteResponse(
      QuoteResponseSchema.parse(decline({ max_to_amount: "250000000", leg: "destination" })),
    );
    expect(quote.maxToAmount).toBe("250000000");
    expect(quote.limitLeg).toBe("destination");
  });

  it("drops a malformed hint without failing the decline, on the transport's path", () => {
    // Production validates with isQuoteResponseWire and maps the RAW body, so
    // the schema's .catch never applies: mapQuoteResponse has to clean it.
    for (const bad of ["0", "-1", "1e24", "1.5", "0123", " 1", 1000, null]) {
      const raw: unknown = decline({ max_from_amount: bad, max_to_amount: bad, leg: "sideways" });
      expect(isQuoteResponseWire(raw)).toBe(true);
      if (!isQuoteResponseWire(raw)) continue;
      const quote = mapQuoteResponse(raw);
      expect(quote.maxFromAmount).toBeUndefined();
      expect(quote.maxToAmount).toBeUndefined();
      expect(quote.limitLeg).toBeUndefined();
      expect(quote.errorCategory).toBe("amount_too_large");
    }
  });

  it.each([0, -1, null, "100", Infinity, NaN])("rejects malformed USD caps (%s)", (bad) => {
    expect(isQuoteResponseWire(decline({ max_from_amount: "100", max_order_usd: bad }))).toBe(
      false,
    );
  });

  it("keeps well-formed hints on the transport's path", () => {
    const raw: unknown = decline({
      max_order_usd: 250,
      max_from_amount: RAXOL_MAX_STRING,
      max_to_amount: "250000000",
      leg: "destination",
    });
    expect(isQuoteResponseWire(raw)).toBe(true);
    if (!isQuoteResponseWire(raw)) return;
    expect(mapQuoteResponse(raw)).toMatchObject({
      maxOrderUsd: 250,
      maxFromAmount: RAXOL_MAX_STRING,
      maxToAmount: "250000000",
      limitLeg: "destination",
    });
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
  // Riddler's real pair-cap body: no `leg`.
  const quote = (fields: {
    maxFromAmount?: string;
    maxOrderUsd?: number;
    limitLeg?: "origin" | "destination";
  }) => ({ errorCategory: "amount_too_large", ...fields });
  /** 164,000 RAXOL: $250.92 at the solver's $0.00153, so over the $250 cap. */
  const DECLINED_RAXOL = 164_000n * 10n ** 18n;
  const over = 10n ** 30n;

  it.each(retryVectors)(
    "matches Lean selection for declined=$declined, unit=$unit, converted USD=$usd",
    ({ declined, unit, usd, expected }) => {
      const retry = amountAboveMaximumRetry({
        quote: quote({
          maxFromAmount: unit?.toString(),
          // A positive sub-unit USD cap converts to zero at this price.
          maxOrderUsd: usd === 0 ? 0.5 : (usd ?? undefined),
        }),
        fromDecimals: 0,
        fromPriceUsd: 1,
        fromAmount: BigInt(declined),
      });
      expect(retry?.units ?? null).toBe(expected === null ? null : BigInt(expected));
    },
  );

  it("retries 0.3% under max_from_amount on the no-leg pair-cap refusal", () => {
    const retry = amountAboveMaximumRetry({
      quote: quote({ maxFromAmount: RAXOL_MAX_STRING, maxOrderUsd: 250 }),
      fromDecimals: RAXOL_DECIMALS,
      fromPriceUsd: 0.0015,
      fromAmount: DECLINED_RAXOL,
    });
    expect(retry).toEqual({ units: (RAXOL_MAX * 9_970n) / 10_000n, source: "max_from_amount" });
    expect(retry!.units < DECLINED_RAXOL).toBe(true);
  });

  it("164,000 RAXOL at a widget price of $0.0015: never offers the declined amount or more", () => {
    // $250 / $0.0015 less 1% is ~165,000 RAXOL: above the 164,000 that declined.
    const converted = (usdToBaseUnitsFloor(250, 0.0015, RAXOL_DECIMALS)! * 99n) / 100n;
    expect(converted > DECLINED_RAXOL).toBe(true);
    expect(
      amountAboveMaximumRetry({
        quote: quote({ maxOrderUsd: 250 }),
        fromDecimals: RAXOL_DECIMALS,
        fromPriceUsd: 0.0015,
        fromAmount: DECLINED_RAXOL,
      }),
    ).toBeNull();
    // 1004 less 0.3% floors to 1000, the declined amount: nothing either.
    expect(
      amountAboveMaximumRetry({
        quote: quote({ maxFromAmount: "1004" }),
        fromDecimals: 0,
        fromAmount: 1000n,
      }),
    ).toBeNull();
    // 1003 less 0.3% floors to 999: offered.
    expect(
      amountAboveMaximumRetry({
        quote: quote({ maxFromAmount: "1003" }),
        fromDecimals: 0,
        fromAmount: 1000n,
      }),
    ).toEqual({ units: 999n, source: "max_from_amount" });
  });

  it("retries 1% under the converted max_order_usd when that is tighter", () => {
    const retry = amountAboveMaximumRetry({
      quote: quote({ maxFromAmount: RAXOL_MAX_STRING, maxOrderUsd: 250 }),
      fromDecimals: RAXOL_DECIMALS,
      fromPriceUsd: 0.00153,
      fromAmount: DECLINED_RAXOL,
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
        fromAmount: 700_000_000n,
      }),
    ).toEqual({ units: 594_000_000n, source: "max_order_usd" });
  });

  it.each([
    ["1", 100, null],
    ["100", 1, null],
    ["100", 0.5, null],
    ["100", 100, { units: 99n, source: "max_from_amount" }],
    ["2", 100, { units: 1n, source: "max_from_amount" }],
    ["100", 2, { units: 1n, source: "max_order_usd" }],
  ] as const)(
    "respects both caps at max_from_amount=%s and max_order_usd=%s",
    (maxFromAmount, maxOrderUsd, expected) => {
      expect(
        amountAboveMaximumRetry({
          quote: mapQuoteResponse(
            QuoteResponseSchema.parse(
              decline({ max_from_amount: maxFromAmount, max_order_usd: maxOrderUsd }),
            ),
          ),
          fromDecimals: 0,
          fromPriceUsd: 1,
          fromAmount: 200n,
        }),
      ).toEqual(expected);
    },
  );

  it("reads max_from_amount unless the cap is on the destination leg", () => {
    const input = { fromDecimals: RAXOL_DECIMALS, fromAmount: DECLINED_RAXOL };
    expect(
      amountAboveMaximumRetry({
        ...input,
        quote: quote({ maxFromAmount: RAXOL_MAX_STRING, limitLeg: "origin" }),
      })?.source,
    ).toBe("max_from_amount");
    expect(
      amountAboveMaximumRetry({
        ...input,
        quote: quote({ maxFromAmount: RAXOL_MAX_STRING, limitLeg: "destination" }),
      }),
    ).toBeNull();
  });

  it("offers no figure when max_order_usd is served but cannot be converted", () => {
    // No RAXOL price: max_from_amount alone could sit above a tighter
    // destination cap folded into max_order_usd.
    expect(
      amountAboveMaximumRetry({
        quote: quote({ maxFromAmount: RAXOL_MAX_STRING, maxOrderUsd: 250 }),
        fromDecimals: RAXOL_DECIMALS,
        fromAmount: DECLINED_RAXOL,
      }),
    ).toBeNull();
    // Without a served max_order_usd, max_from_amount alone sets it.
    expect(
      amountAboveMaximumRetry({
        quote: quote({ maxFromAmount: RAXOL_MAX_STRING }),
        fromDecimals: RAXOL_DECIMALS,
        fromAmount: DECLINED_RAXOL,
      })?.source,
    ).toBe("max_from_amount");
  });

  it("offers nothing without a usable figure", () => {
    // A USD cap without a price is no unit guidance.
    expect(
      amountAboveMaximumRetry({
        quote: quote({ maxOrderUsd: 600 }),
        fromDecimals: 6,
        fromAmount: over,
      }),
    ).toBeNull();
    expect(
      amountAboveMaximumRetry({
        quote: quote({}),
        fromDecimals: 6,
        fromPriceUsd: 1,
        fromAmount: over,
      }),
    ).toBeNull();
    // A cap so small that the margin floors it to zero.
    expect(
      amountAboveMaximumRetry({
        quote: quote({ maxFromAmount: "1" }),
        fromDecimals: 0,
        fromAmount: over,
      }),
    ).toBeNull();
  });

  it("answers only an amount_too_large decline", () => {
    for (const errorCategory of ["no_liquidity", "amount_too_small", undefined]) {
      expect(
        amountAboveMaximumRetry({
          quote: { errorCategory, maxFromAmount: RAXOL_MAX_STRING, maxOrderUsd: 250 },
          fromDecimals: RAXOL_DECIMALS,
          fromPriceUsd: 0.00153,
          fromAmount: DECLINED_RAXOL,
        }),
      ).toBeNull();
    }
    expect(amountAboveMaximumRetry({ quote: null, fromDecimals: 6, fromAmount: over })).toBeNull();
  });
});
