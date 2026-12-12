import { describe, it, expect } from "vitest";
import { flipCarry, legKey, type AmountEntry, type EntryPayout } from "./flipCarry.js";

const USDC = legKey(8453, { address: "0xUSDC" });
const ETH = legKey(42161, { address: "0xWETH" });

/** 1 USDC (6 dp) buys 0.0003 ETH (18 dp), less 0.5% in fees, either way. */
const quoteFor = (fromKey: string, units: bigint): string =>
  fromKey === USDC
    ? ((units * 300_000_000_000_000n * 995n) / 1000n / 1_000_000n).toString()
    : ((units * 1_000_000n * 995n) / 1000n / 300_000_000_000_000n).toString();

const decimals = (key: string): number => (key === USDC ? 6 : 18);

describe("flipCarry", () => {
  it("returns the entry verbatim when its token comes back to the pay side", () => {
    const entry: AmountEntry = { key: USDC, text: "100" };
    expect(
      flipCarry({
        entry,
        payout: null,
        fromKey: ETH,
        nextFromKey: USDC,
        fromDecimals: 18,
        nextFromDecimals: 6,
        quote: { canSolve: true, toAmount: "99000000" },
        quotedFromAmount: "30000000000000000",
      }).text,
    ).toBe("100");
  });

  it("carries the payout quoted for the entry, not any other quote's output", () => {
    const entry: AmountEntry = { key: USDC, text: "100" };
    const carry = flipCarry({
      entry,
      payout: null,
      fromKey: USDC,
      nextFromKey: ETH,
      fromDecimals: 6,
      nextFromDecimals: 18,
      quote: { canSolve: true, toAmount: "29850000000000000" },
      quotedFromAmount: "100000000",
    });
    expect(carry.text).toBe("0.02985");
    // A quote for some other input (mid-edit) is not the entry's payout.
    expect(
      flipCarry({
        entry,
        payout: null,
        fromKey: USDC,
        nextFromKey: ETH,
        fromDecimals: 6,
        nextFromDecimals: 18,
        quote: { canSolve: true, toAmount: "29850000000000000" },
        quotedFromAmount: "99000000",
      }).text,
    ).toBe("");
  });

  it("never carries a declined quote or a bare number into the other token", () => {
    const entry: AmountEntry = { key: USDC, text: "100" };
    const base = {
      entry,
      payout: null,
      fromKey: USDC,
      nextFromKey: ETH,
      fromDecimals: 6,
      nextFromDecimals: 18,
      quotedFromAmount: "100000000",
    };
    expect(flipCarry({ ...base, quote: { canSolve: false, toAmount: "0" } }).text).toBe("");
    expect(flipCarry({ ...base, quote: null }).text).toBe("");
    expect(flipCarry({ ...base, entry: null, quote: null }).text).toBe("");
  });

  it("ignores a held payout for another pair", () => {
    const payout: EntryPayout = {
      fromKey: USDC,
      toKey: legKey(1, { address: "0xDAI" }),
      toAmount: "1",
    };
    expect(
      flipCarry({
        entry: { key: USDC, text: "100" },
        payout,
        fromKey: USDC,
        nextFromKey: ETH,
        fromDecimals: 6,
        nextFromDecimals: 18,
        quote: null,
        quotedFromAmount: null,
      }).text,
    ).toBe("");
  });

  it("settles on the same two amounts across ten flips, quoted or not in between", () => {
    for (const quotedBetween of [true, false]) {
      const entry: AmountEntry = { key: USDC, text: "100" };
      let payout: EntryPayout | null = null;
      let from = USDC;
      let to = ETH;
      let pay = "100";
      // The entry's own quote has landed before the first flip.
      let quote: { canSolve: boolean; toAmount: string } | null = {
        canSolve: true,
        toAmount: quoteFor(USDC, 100_000_000n),
      };
      let quotedFromAmount: string | null = "100000000";
      const seen: string[] = [];
      for (let flip = 0; flip < 10; flip++) {
        const carry = flipCarry({
          entry,
          payout,
          fromKey: from,
          nextFromKey: to,
          fromDecimals: decimals(from),
          nextFromDecimals: decimals(to),
          quote,
          quotedFromAmount,
        });
        payout = carry.payout;
        [from, to] = [to, from];
        pay = carry.text;
        seen.push(pay);
        if (quotedBetween) {
          const units = BigInt(
            Math.round(Number(pay) * 10 ** decimals(from)).toLocaleString("en-US", {
              useGrouping: false,
            }),
          );
          quote = { canSolve: true, toAmount: quoteFor(from, units) };
          quotedFromAmount = units.toString();
        } else {
          // The flip reset the quote and the next one has not landed.
          quote = null;
          quotedFromAmount = null;
        }
      }
      expect(seen).toEqual(Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? "0.02985" : "100")));
      expect(pay).toBe("100");
    }
  });
});
