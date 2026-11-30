import { expect, it } from "vitest";
import { rampRate } from "./quoteFigures.js";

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
