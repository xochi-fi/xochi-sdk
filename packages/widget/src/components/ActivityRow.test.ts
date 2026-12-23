import { describe, expect, it } from "vitest";
import { amountShortened, shortAmount } from "./ActivityRow.js";

describe("shortAmount", () => {
  it("keeps every amount of cents up to 99.99 as it is", () => {
    const wrong: string[] = [];
    for (let cents = 1; cents < 10_000; cents++) {
      const exact = (cents / 100).toFixed(2).replace(/\.?0+$/, "");
      if (shortAmount(exact) !== exact || amountShortened(exact)) wrong.push(exact);
    }
    expect(wrong).toEqual([]);
  });

  it.each([
    ["0", "0"],
    ["1.005", "1.005"],
    ["1.2349", "1.234"],
    ["25.999999", "25.99"],
    ["100.19", "100.1"],
    ["0.0004", "<0.001"],
    ["0.000999999999999999999", "<0.001"],
    ["999.999999999999999999", "999.9"],
    ["1,100", "1.1k"],
    ["2,300", "2.3k"],
    ["99,999.99", "99.9k"],
    ["123,456", "123k"],
    ["1,234,567", "1.2M"],
    ["9,876,543,210.5", "9.8B"],
    ["1.50", "1.5"],
    ["...", "..."],
  ])("cuts %s to %s", (exact, short) => expect(shortAmount(exact)).toBe(short));

  it("says when the line shows less than the exact amount", () => {
    expect(amountShortened("1,000")).toBe(true);
    expect(amountShortened("25.999999")).toBe(true);
    expect(amountShortened("1.50")).toBe(false);
  });
});
