import { expect, it } from "vitest";
import { displayAmount, rampRate } from "./quoteFigures.js";

it("rounds lead amounts to two decimals and drops them for a whole number", () => {
  expect(displayAmount("6182380", 6)).toBe("6.18");
  expect(displayAmount("6304792", 6)).toBe("6.30");
  expect(displayAmount("5000000", 6)).toBe("5");
  expect(displayAmount("4999999", 6)).toBe("5");
  expect(displayAmount("6105000", 6)).toBe("6.11");
  expect(displayAmount("1", 0)).toBe("1");
  expect(displayAmount("0", 6)).toBe("0");
});

it("states the rate as fiat per USDC from the exact atomics", () => {
  // Buy: pay 6.18238 USD, get 5 USDC.
  expect(rampRate({ atomic: "6182380", decimals: 6 }, { atomic: "5000000", decimals: 6 })).toBe(
    "1:1.24",
  );
  // Cash out: send 25 USDC, get about 23.10 EUR (2-decimal fiat).
  expect(rampRate({ atomic: "2310", decimals: 2 }, { atomic: "25000000", decimals: 6 })).toBe(
    "1:0.92",
  );
  expect(rampRate({ atomic: "5000000", decimals: 6 }, { atomic: "5000000", decimals: 6 })).toBe(
    "1:1.00",
  );
  expect(rampRate({ atomic: "1", decimals: 6 }, { atomic: "0", decimals: 6 })).toBeUndefined();
});
