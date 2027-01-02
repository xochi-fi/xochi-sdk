import { describe, it, expect } from "vitest";
import {
  amountTooLargeGuidance,
  amountTooSmallGuidance,
  declineMatchesOrigin,
  liquidityCeilingGuidance,
} from "./declineGuidance.js";
import { PRESET_DECIMALS, parseTokenAmount } from "../utils/format.js";

const declined = (over: Record<string, unknown> = {}) => ({
  errorCategory: "amount_too_small",
  minimumAmountUsd: 12.5,
  minFillableUsd: 4.2,
  ...over,
});

describe("amountTooSmallGuidance", () => {
  it("returns null for anything that is not an amount_too_small decline", () => {
    expect(
      amountTooSmallGuidance({ quote: null, fromSymbol: "USDC", fromDecimals: 6, fromPriceUsd: 1 }),
    ).toBeNull();
    expect(
      amountTooSmallGuidance({
        quote: declined({ errorCategory: "no_liquidity" }),
        fromSymbol: "USDC",
        fromDecimals: 6,
        fromPriceUsd: 1,
      }),
    ).toBeNull();
    // Prose matching is deliberately not enough: the machine key is the contract.
    expect(
      amountTooSmallGuidance({
        quote: declined({ errorCategory: undefined }),
        fromSymbol: "USDC",
        fromDecimals: 6,
        fromPriceUsd: 1,
      }),
    ).toBeNull();
  });

  it("serves the figure and a converted pre-fill", () => {
    const g = amountTooSmallGuidance({
      quote: declined(),
      fromSymbol: "USDC",
      fromDecimals: 6,
      fromPriceUsd: 1,
    });
    expect(g).toEqual({
      minimumUsd: 12.5,
      increaseUsd: "12.50",
      prefillAmount: "12.50",
      fineprintUsd: 4.2,
      exceedsMaximum: false,
    });
  });

  it.each([
    [3, 3n, 1n],
    [3000, 3000n, 1n],
    [0.99, 99n, 100n],
    [1.01, 101n, 100n],
    [7, 7n, 1n],
    [0.0000001, 1n, 10000000n],
    [1.9999999999999998, 19999999999999998n, 10000000000000000n],
    [1, 1n, 1n],
  ] as const)("fills the first sufficient field step at $%s", (fromPriceUsd, price, scale) => {
    for (const fromDecimals of [6, 18, 2, 0]) {
      const places = Math.min(fromDecimals, PRESET_DECIMALS);
      for (let cents = 1; cents <= 2000; cents++) {
        const g = amountTooSmallGuidance({
          quote: declined({ minimumAmountUsd: cents / 100 }),
          fromSymbol: "TOKEN",
          fromDecimals,
          fromPriceUsd,
        });
        const units = parseTokenAmount(g!.prefillAmount!, places);
        const target = BigInt(cents) * scale * 10n ** BigInt(places);
        const step = 100n * price;
        if (units * step < target || (units - 1n) * step >= target) {
          throw new Error(`${cents} cents at ${fromDecimals} decimals filled ${g!.prefillAmount}`);
        }
      }
    }
  });

  it.each([0.07, 0.14, 0.28, 0.55, 0.56, 0.71, 1.12])(
    "keeps a whole-cent minimum of $%s at a dollar per token",
    (minimumAmountUsd) => {
      const g = amountTooSmallGuidance({
        quote: declined({ minimumAmountUsd }),
        fromSymbol: "USDC",
        fromDecimals: 6,
        fromPriceUsd: 1,
      });
      expect(g?.prefillAmount).toBe(minimumAmountUsd.toFixed(2));
    },
  );

  it("converts 28 cents without adding a cent or going below the minimum", () => {
    const g = amountTooSmallGuidance({
      quote: declined({ minimumAmountUsd: 0.28 }),
      fromSymbol: "WETH",
      fromDecimals: 18,
      fromPriceUsd: 3000,
    });
    expect(g?.prefillAmount).toBe("0.000094");
    expect(Number(g?.prefillAmount) * 3000).toBeGreaterThanOrEqual(0.28);
  });

  it("rounds a real fraction of a cent up before converting to tokens", () => {
    const g = amountTooSmallGuidance({
      quote: declined({ minimumAmountUsd: 0.280000001 }),
      fromSymbol: "WETH",
      fromDecimals: 18,
      fromPriceUsd: 3000,
    });
    expect(g?.increaseUsd).toBe("0.29");
    expect(g?.prefillAmount).toBe("0.000097");
    expect(Number(g?.prefillAmount) * 3000).toBeGreaterThanOrEqual(0.29);
  });

  it("rounds the pre-fill up, never down", () => {
    const g = amountTooSmallGuidance({
      quote: declined({ minimumAmountUsd: 10 }),
      fromSymbol: "WETH",
      fromDecimals: 18,
      fromPriceUsd: 3000,
    });
    // 10 / 3000 = 0.00333...; a floor would re-decline. Ceiling happens at
    // the token's display precision, NOT at token hundredths: the old ceil
    // to "0.01" was $30 of WETH under a $10.00 button.
    expect(g?.prefillAmount).toBe("0.003334");
  });

  it("prices the pre-fill at the button's figure, not a token hundredth", () => {
    const g = amountTooSmallGuidance({
      quote: declined({ minimumAmountUsd: 10 }),
      fromSymbol: "WETH",
      fromDecimals: 18,
      fromPriceUsd: 3000,
    });
    // The click must deliver about what the CTA promises: within a display
    // rounding step of $10, nowhere near the $30 the hundredth-ceil produced.
    const usdValue = Number(g?.prefillAmount) * 3000;
    expect(usdValue).toBeGreaterThanOrEqual(10);
    expect(usdValue).toBeLessThan(10.01);
  });

  it("treats a nonsense served magnitude as absent (figure-less CTA)", () => {
    const g = amountTooSmallGuidance({
      quote: declined({ minimumAmountUsd: 1e21, minFillableUsd: 1e21 }),
      fromSymbol: "USDC",
      fromDecimals: 6,
      fromPriceUsd: 1,
    });
    // A hostile or corrupt quote must not put an arbitrary figure on the
    // primary CTA (nor "1e+21" into the pay field via toFixed).
    expect(g).toEqual({
      minimumUsd: null,
      increaseUsd: null,
      prefillAmount: null,
      fineprintUsd: null,
      exceedsMaximum: false,
    });
  });

  it("assumes 1:1 for a USD stable when the price feed is silent", () => {
    const g = amountTooSmallGuidance({
      quote: declined(),
      fromSymbol: "USDT",
      fromDecimals: 6,
      fromPriceUsd: undefined,
    });
    expect(g?.prefillAmount).toBe("12.50");
  });

  it("keeps the figure in copy but drops the pre-fill when unconvertible", () => {
    const g = amountTooSmallGuidance({
      quote: declined(),
      fromSymbol: "WETH",
      fromDecimals: 18,
      fromPriceUsd: undefined,
    });
    expect(g?.minimumUsd).toBe(12.5);
    expect(g?.prefillAmount).toBeNull();
  });

  it("goes figure-less when the server omits the minimum (R7)", () => {
    const g = amountTooSmallGuidance({
      quote: declined({ minimumAmountUsd: undefined }),
      fromSymbol: "USDC",
      fromDecimals: 6,
      fromPriceUsd: 1,
    });
    expect(g).toEqual({
      minimumUsd: null,
      increaseUsd: null,
      prefillAmount: null,
      fineprintUsd: 4.2,
      exceedsMaximum: false,
    });
  });

  it.each([
    [{ maximumUsd: 12.5 }, {}, "12.50"],
    [{ maximumUsd: 12.49 }, {}, null],
    [{}, { maxOrderUsd: 12.49 }, null],
    // Up to cents first: the button would ask for 190.01, or for exactly 1.10.
    [{ maximumUsd: 190.005 }, { minimumAmountUsd: 190.001 }, null],
    [{ maximumUsd: 1.1 }, { minimumAmountUsd: 1.1 }, "1.10"],
  ])("offers no minimum over what the route takes (%o, %o)", (route, served, prefillAmount) => {
    const quote = declined(served);
    expect(
      amountTooSmallGuidance({
        quote,
        fromSymbol: "USDC",
        fromPriceUsd: 1,
        fromDecimals: 6,
        ...route,
      }),
    ).toMatchObject({ prefillAmount, fineprintUsd: 4.2, exceedsMaximum: prefillAmount === null });
  });

  it.each([
    ["USDC", 6, 1.0001, 100, null], // 99.990001 USDC is worth $100.0000000001.
    ["WETH", 18, 3123.45, 250, null], // 0.08004 WETH is worth $250.000938.
    ["WETH", 18, 3125, 250, "0.08"],
  ] as const)(
    "checks the rounded %s preset (%i decimals) at $%s against the cap",
    (fromSymbol, fromDecimals, fromPriceUsd, minimumAmountUsd, prefillAmount) => {
      expect(
        amountTooSmallGuidance({
          quote: declined({ minimumAmountUsd, maxOrderUsd: minimumAmountUsd }),
          fromSymbol,
          fromDecimals,
          fromPriceUsd,
        }),
      ).toMatchObject({ prefillAmount, exceedsMaximum: prefillAmount === null });
    },
  );

  it.each([
    [100, true],
    [190, false],
    [undefined, false],
  ] as const)(
    "without a price, only the USD suggestion can exceed the cap (%s)",
    (maximumUsd, exceedsMaximum) => {
      expect(
        amountTooSmallGuidance({
          quote: declined({ minimumAmountUsd: 190 }),
          fromSymbol: "WETH",
          fromDecimals: 18,
          fromPriceUsd: undefined,
          maximumUsd,
        }),
      ).toMatchObject({ prefillAmount: null, exceedsMaximum });
    },
  );

  it("never promotes the solver floor into the CTA number", () => {
    const g = amountTooSmallGuidance({
      quote: declined({ minimumAmountUsd: undefined, minFillableUsd: 4.2 }),
      fromSymbol: "USDC",
      fromDecimals: 6,
      fromPriceUsd: 1,
    });
    expect(g?.prefillAmount).toBeNull();
    expect(g?.fineprintUsd).toBe(4.2);
  });
});

describe("amountTooLargeGuidance", () => {
  // Riddler's real RAXOL pair-cap refusal (same_chain_quote_test.exs):
  // max_order_usd 250, max_from_amount div(250 * 10^23, 153), and no `leg`.
  const RAXOL_MAX = 163398692810457516339869n;
  const over = (fields: {
    maxFromAmount?: string;
    maxOrderUsd?: number;
    limitLeg?: "origin" | "destination";
  }) => ({ errorCategory: "amount_too_large", ...fields });
  const DECLINED_RAXOL = (164_000n * 10n ** 18n).toString();
  const raxol = { fromSymbol: "RAXOL", fromDecimals: 18, fromAmount: DECLINED_RAXOL };

  it("pre-fills 0.3% under max_from_amount on the no-leg refusal, every decimal kept", () => {
    const guidance = amountTooLargeGuidance({
      ...raxol,
      quote: over({ maxFromAmount: RAXOL_MAX.toString(), maxOrderUsd: 250 }),
      fromPriceUsd: 0.0015,
    });
    const expected = (RAXOL_MAX * 9_970n) / 10_000n;
    expect(guidance?.displayAmount).toBe("162908.496732");
    expect(parseTokenAmount(guidance!.prefillAmount, 18)).toBe(expected);
  });

  it("offers nothing when the converted cap is not below the declined 164,000 RAXOL", () => {
    // $250 at the widget's $0.0015, less 1%, is ~165,000 RAXOL.
    expect(
      amountTooLargeGuidance({ ...raxol, quote: over({ maxOrderUsd: 250 }), fromPriceUsd: 0.0015 }),
    ).toBeNull();
  });

  it("converts max_order_usd 1% under for a stable when the feed is silent", () => {
    expect(
      amountTooLargeGuidance({
        quote: over({ maxOrderUsd: 600 }),
        fromSymbol: "USDT",
        fromDecimals: 6,
        fromPriceUsd: undefined,
        fromAmount: "700000000",
      })?.prefillAmount,
    ).toBe("594");
  });

  it.each([
    [undefined, "99"],
    [999_999.99, "99"],
    [1_000_000, "99"],
    [1_000_000.01, null],
    [5e9, null],
    [Infinity, null],
    [NaN, null],
    [0, null],
    [-1, null],
  ] as const)(
    "checks a served USD cap (%s) even with a usable unit cap",
    (maxOrderUsd, expected) => {
      const guidance = amountTooLargeGuidance({
        quote: over({ maxFromAmount: "100", maxOrderUsd }),
        fromSymbol: "USDC",
        fromDecimals: 0,
        fromPriceUsd: 1,
        fromAmount: "200",
      });
      expect(guidance).toEqual(
        expected === null ? null : { displayAmount: expected, prefillAmount: expected },
      );
    },
  );

  it.each([undefined, 0, -1, NaN, Infinity])(
    "withholds a two-cap retry without a usable RAXOL price (%s)",
    (fromPriceUsd) => {
      expect(
        amountTooLargeGuidance({
          ...raxol,
          quote: over({ maxFromAmount: RAXOL_MAX.toString(), maxOrderUsd: 250 }),
          fromPriceUsd,
        }),
      ).toBeNull();
    },
  );

  it("drops an implausible max_order_usd even with a price", () => {
    const usdt = {
      fromSymbol: "USDT",
      fromDecimals: 6,
      fromPriceUsd: 1,
      fromAmount: "10" + "0".repeat(20),
    };
    // The same priced input yields a retry under the guard's bound...
    expect(
      amountTooLargeGuidance({ ...usdt, quote: over({ maxOrderUsd: 1_000_000 }) }),
    ).not.toBeNull();
    // ...and none past it, so the guard is what refuses it.
    expect(amountTooLargeGuidance({ ...usdt, quote: over({ maxOrderUsd: 5e9 }) })).toBeNull();
  });

  it("offers nothing without a usable ceiling, off the decline, or on a destination unit cap", () => {
    const base = { ...raxol, fromPriceUsd: undefined };
    expect(amountTooLargeGuidance({ ...base, quote: over({ maxOrderUsd: 250 }) })).toBeNull();
    expect(
      amountTooLargeGuidance({
        ...base,
        quote: over({ limitLeg: "destination", maxFromAmount: RAXOL_MAX.toString() }),
      }),
    ).toBeNull();
    expect(
      amountTooLargeGuidance({
        ...base,
        quote: { errorCategory: "no_liquidity", maxFromAmount: RAXOL_MAX.toString() },
      }),
    ).toBeNull();
    expect(amountTooLargeGuidance({ ...base, quote: null })).toBeNull();
  });
});

describe("declineMatchesOrigin", () => {
  const RAXOL_RH = "0x1111111111111111111111111111111111111111";
  const USDC_RH = "0x2222222222222222222222222222222222222222";
  const declined = { fromChainId: 4663, fromToken: RAXOL_RH };

  it("keeps the retry for the origin the decline answered, any address case", () => {
    expect(declineMatchesOrigin(declined, 4663, RAXOL_RH)).toBe(true);
    expect(declineMatchesOrigin(declined, 4663, RAXOL_RH.toUpperCase().replace("0X", "0x"))).toBe(
      true,
    );
  });

  it("hides the retry after a chain switch or a token switch", () => {
    expect(declineMatchesOrigin(declined, 8453, RAXOL_RH)).toBe(false);
    expect(declineMatchesOrigin(declined, 4663, USDC_RH)).toBe(false);
  });
});

describe("liquidityCeilingGuidance (Riddler#1601)", () => {
  const input = {
    errorCategory: "no_liquidity",
    fromSymbol: "USDC",
    fromDecimals: 6,
    fromPriceUsd: undefined,
  };

  it("offers Use $X at the served rung, pre-filled for a stable", () => {
    expect(liquidityCeilingGuidance({ ...input, hintUsd: 500 })).toEqual({
      hintUsd: 500,
      title: "Up to ~$500 on this route.",
      ctaLabel: "Use $500",
      prefillAmount: "500",
    });
    expect(liquidityCeilingGuidance({ ...input, hintUsd: 100_000 })?.ctaLabel).toBe("Use $100,000");
  });

  it("converts at the live price and rounds DOWN, never over the ceiling", () => {
    const weth = { ...input, fromSymbol: "WETH", fromDecimals: 18, fromPriceUsd: 3_000 };
    const out = liquidityCeilingGuidance({ ...weth, hintUsd: 25 });
    expect(out?.prefillAmount).toBe("0.008333");
    expect(Number(out?.prefillAmount) * 3_000).toBeLessThanOrEqual(25);
  });

  it("shows the figure without a pre-fill when no price converts it", () => {
    const out = liquidityCeilingGuidance({ ...input, fromSymbol: "RAXOL", hintUsd: 50 });
    expect(out).toMatchObject({ title: "Up to ~$50 on this route.", prefillAmount: null });
  });

  it("at 0 says the route takes nothing, with no button", () => {
    expect(liquidityCeilingGuidance({ ...input, hintUsd: 0 })).toEqual({
      hintUsd: 0,
      title: "No liquidity on this route. Try later.",
      ctaLabel: null,
      prefillAmount: null,
    });
  });

  it("is null without a hint, on another category, or for a nonsense figure", () => {
    expect(liquidityCeilingGuidance({ ...input, hintUsd: undefined })).toBeNull();
    expect(
      liquidityCeilingGuidance({ ...input, errorCategory: "amount_too_large", hintUsd: 500 }),
    ).toBeNull();
    expect(liquidityCeilingGuidance({ ...input, hintUsd: -1 })).toBeNull();
    expect(liquidityCeilingGuidance({ ...input, hintUsd: 1e12 })).toBeNull();
  });
});
