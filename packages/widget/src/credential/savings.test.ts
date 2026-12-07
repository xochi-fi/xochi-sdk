/**
 * What proving saves, from the fee the server names and the quote's own fee
 * layers: the arithmetic, the rounding, and every case that must state no
 * saving rather than guess one.
 */

import { describe, expect, it } from "vitest";

import {
  formatBps,
  formatUsd,
  headlineBps,
  orderFee,
  percentBps,
  proofSaving,
  savingShort,
} from "./savings.js";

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
    expect(proofSaving("0.15%", { feeBps: 22, inputUsd: 4540 })).toEqual({
      fromBps: 22,
      toBps: 15,
      diffBps: 7,
      usd: 3.18,
    });
    // 7 bps of $1,000,000 = $700.
    expect(proofSaving("0.15%", { feeBps: 22, inputUsd: 1_000_000 })?.usd).toBe(700);
    // Half a cent rounds up; under half a cent states the rate only.
    expect(proofSaving("0.15%", { feeBps: 22, inputUsd: 7.15 })?.usd).toBe(0.01);
    expect(proofSaving("0.15%", { feeBps: 22, inputUsd: 7 })?.usd).toBeNull();
  });

  it("states no saving when there is none to state", () => {
    expect(proofSaving(null, { feeBps: 22, inputUsd: 100 })).toBeNull();
    expect(proofSaving("0.15%", null)).toBeNull();
    expect(proofSaving("0.22%", { feeBps: 22, inputUsd: 100 })).toBeNull();
    expect(proofSaving("0.30%", { feeBps: 22, inputUsd: 100 })).toBeNull();
    expect(proofSaving("0.15%", { feeBps: Number.NaN, inputUsd: 100 })).toBeNull();
  });

  it("gives the rate without dollars when the pay token has no live price", () => {
    const saving = proofSaving("0.15%", { feeBps: 22, inputUsd: null });
    expect(saving?.usd).toBeNull();
    expect(saving === null ? null : savingShort(saving)).toBe("save 0.07%");
  });

  it("prices the order at a live price only", () => {
    const quote = { feeBps: 22, inputTokens: 4540, fromSymbol: "USDC" };
    expect(orderFee(quote, 1)).toEqual({ feeBps: 22, inputUsd: 4540 });
    expect(orderFee(quote, undefined)).toEqual({ feeBps: 22, inputUsd: null });
    expect(orderFee({ ...quote, inputTokens: null }, 1)).toEqual({ feeBps: 22, inputUsd: null });
    expect(orderFee(null, 1)).toBeNull();
  });

  it("formats rates to the whole basis point and dollars to the cent", () => {
    expect(formatBps(7)).toBe("0.07%");
    expect(formatBps(10)).toBe("0.1%");
    expect(formatBps(22)).toBe("0.22%");
    expect(formatBps(6.5)).toBe("0.07%");
    expect(formatUsd(3.18)).toBe("$3.18");
    expect(formatUsd(1204.5)).toBe("$1,204.50");
    expect(savingShort({ fromBps: 22, toBps: 15, diffBps: 7, usd: 3.18 })).toBe("save $3.18");
  });
});
