/**
 * What proving saves, from the fee the server names and the quote's own fee
 * layers: the arithmetic and rounding, the order the Swap panel hands the row
 * (`trustOrderOf`: a ready, matching quote with the server's breakdown only),
 * the chains it counts on, and every case that must state no saving rather
 * than guess one (a volatile route, a guessed breakdown, under a basis point).
 */

import { getFeeSchedule, headlineBps as scheduleBps } from "@xochi/client";
import { describe, expect, it } from "vitest";

import {
  formatBps,
  formatUsd,
  headlineBps,
  orderFee,
  percentBps,
  proofSaving,
  savingShort,
  trustOrderOf,
} from "./savings.js";

const STABLE = { feeBps: 22, inputUsd: 4540, stable: true };

/** A served breakdown and rate at score 0 (Standard), for the class asked. */
function served(assetClass: "stable" | "volatile") {
  const layers = getFeeSchedule(0, assetClass);
  return {
    feeBreakdown: {
      solverFeeBps: layers.solverBps,
      venueFeeBps: layers.venueBps,
      routingFeeBps: layers.routingBps,
    },
    xochiFeeRate: `${String(scheduleBps(layers) / 100)}%`,
  };
}

const ORDER = {
  ready: true,
  refreshing: false,
  matches: true,
  fromAmount: "4540000000",
  fromDecimals: 6,
  fromSymbol: "USDC",
  chainId: 84532,
  trustScore: 0,
};

describe("proof saving", () => {
  it("reads a named fee as basis points, and nothing else", () => {
    expect(percentBps("0.15%")).toBe(15);
    expect(percentBps("0.15 %")).toBe(15);
    expect(percentBps("1%")).toBe(100);
    expect(percentBps("0.125%")).toBe(12.5);
    expect(percentBps("fifteen")).toBeNull();
    expect(percentBps("0.15")).toBeNull();
    expect(percentBps(null)).toBeNull();
  });

  it("sums the layers a proof changes, not price impact", () => {
    expect(headlineBps({ solverFeeBps: 8, venueFeeBps: 6, routingFeeBps: 8 })).toBe(22);
  });

  it("saves the rate difference on this order, to the cent", () => {
    // 0.22% to 0.15% on a $4,540 swap: 7 bps of 4540 = 3.178, so $3.18.
    expect(proofSaving("0.15%", STABLE)).toEqual({ fromBps: 22, toBps: 15, diffBps: 7, usd: 3.18 });
    expect(proofSaving("0.15%", { ...STABLE, inputUsd: 1_000_000 })?.usd).toBe(700);
    // Half a cent rounds up; under half a cent states the rate only.
    expect(proofSaving("0.15%", { ...STABLE, inputUsd: 7.15 })?.usd).toBe(0.01);
    expect(proofSaving("0.15%", { ...STABLE, inputUsd: 7 })?.usd).toBeNull();
  });

  it("states a fractional named fee exactly", () => {
    // 22 - 12.5 = 9.5 bps: 0.095%, not a rounded 0.1%.
    const saving = proofSaving("0.125%", STABLE);
    expect(saving?.diffBps).toBe(9.5);
    expect(formatBps(saving?.toBps ?? 0)).toBe("0.125%");
    expect(saving === null ? null : savingShort({ ...saving, usd: null })).toBe("save 0.095%");
  });

  it("states no saving under one basis point", () => {
    expect(proofSaving("0.215%", STABLE)).toBeNull();
    expect(proofSaving("0.21%", STABLE)?.diffBps).toBe(1);
  });

  it("states no saving against a volatile quote: the named fee is the stable cell", () => {
    // A 0.40% volatile quote against the 0.15% stable fee would claim 0.25%;
    // Verified volatile is 0.29%, so the real saving is 0.11%.
    expect(proofSaving("0.15%", { feeBps: 40, inputUsd: 4540, stable: false })).toBeNull();
  });

  it("states no saving when there is none to state", () => {
    expect(proofSaving(null, STABLE)).toBeNull();
    expect(proofSaving("0.15%", null)).toBeNull();
    expect(proofSaving("0.22%", STABLE)).toBeNull();
    expect(proofSaving("0.30%", STABLE)).toBeNull();
    expect(proofSaving("0.15%", { ...STABLE, feeBps: Number.NaN })).toBeNull();
  });

  it("states the rate without dollars for a zero or unpriced amount", () => {
    // The rate holds for every swap for 24 h, so it is worth stating alone.
    for (const inputUsd of [null, 0]) {
      const saving = proofSaving("0.15%", { ...STABLE, inputUsd });
      expect(saving?.usd).toBeNull();
      expect(saving === null ? null : savingShort(saving)).toBe("save 0.07%");
    }
  });

  it("prices the order at a live price only, and only on a chain the row reads", () => {
    const quote = {
      feeBps: 22,
      inputTokens: 4540,
      fromSymbol: "USDC",
      stable: true,
      chainId: 84532,
    };
    expect(orderFee(quote, 1, [84532])).toEqual(STABLE);
    expect(orderFee(quote, undefined, [84532])).toEqual({ ...STABLE, inputUsd: null });
    expect(orderFee({ ...quote, inputTokens: null }, 1, [84532])?.inputUsd).toBeNull();
    expect(orderFee(quote, 1, [11155111])).toBeNull();
    expect(orderFee(null, 1, [84532])).toBeNull();
  });

  it("formats rates to a tenth of a basis point and dollars to the cent", () => {
    expect(formatBps(7)).toBe("0.07%");
    expect(formatBps(10)).toBe("0.1%");
    expect(formatBps(22)).toBe("0.22%");
    expect(formatBps(12.5)).toBe("0.125%");
    expect(formatUsd(3.18)).toBe("$3.18");
    expect(formatUsd(12_345.67)).toBe("$12,345.67");
    expect(savingShort({ fromBps: 22, toBps: 15, diffBps: 7, usd: 3.18 })).toBe("save $3.18");
  });
});

describe("the order the Swap panel hands the row", () => {
  it("takes the server's breakdown and marks a stable route", () => {
    expect(trustOrderOf({ ...ORDER, quote: served("stable") })).toEqual({
      feeBps: 22,
      inputTokens: 4540,
      fromSymbol: "USDC",
      stable: true,
      chainId: 84532,
    });
    const volatile = trustOrderOf({ ...ORDER, quote: served("volatile") });
    expect(volatile?.stable).toBe(false);
    expect(volatile?.feeBps).toBe(scheduleBps(getFeeSchedule(0, "volatile")));
  });

  it("builds nothing on a guessed breakdown", () => {
    const { xochiFeeRate } = served("stable");
    expect(trustOrderOf({ ...ORDER, quote: { xochiFeeRate } })).toBeNull();
    expect(trustOrderOf({ ...ORDER, quote: { xochiFeeRate, feeBreakdown: null } })).toBeNull();
    expect(trustOrderOf({ ...ORDER, quote: null })).toBeNull();
  });

  it("builds nothing while the quote is replaced, mismatched or not on screen", () => {
    const quote = served("stable");
    expect(trustOrderOf({ ...ORDER, quote, refreshing: true })).toBeNull();
    expect(trustOrderOf({ ...ORDER, quote, matches: false })).toBeNull();
    expect(trustOrderOf({ ...ORDER, quote, ready: false })).toBeNull();
  });

  it("keeps a zero amount as no tokens, and refuses an unparseable one", () => {
    expect(
      trustOrderOf({ ...ORDER, quote: served("stable"), fromAmount: "0" })?.inputTokens,
    ).toBeNull();
    expect(trustOrderOf({ ...ORDER, quote: served("stable"), fromAmount: "1.5" })).toBeNull();
  });

  it("carries the paying chain, so the row can refuse one it does not read", () => {
    const order = trustOrderOf({ ...ORDER, quote: served("stable"), chainId: 8453 });
    expect(order?.chainId).toBe(8453);
    expect(orderFee(order, 1, [84532, 11155111])).toBeNull();
  });
});
