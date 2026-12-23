/**
 * Property-based tests for safeBigInt. Seed fixed for reproducible CI.
 */

import { describe, it } from "vitest";
import fc from "fast-check";
import { safeBigInt } from "./format.js";

const SEED = 0xf0a7;
const FC_SETTINGS = { seed: SEED, numRuns: 200 } as const;

describe("safeBigInt properties", () => {
  it("never throws on arbitrary string input", () => {
    fc.assert(
      fc.property(fc.string(), (s) => typeof safeBigInt(s) === "bigint"),
      FC_SETTINGS,
    );
  });

  it("round-trips any bigint through its decimal string", () => {
    fc.assert(
      fc.property(fc.bigInt(), (n) => safeBigInt(n.toString()) === n),
      FC_SETTINGS,
    );
  });

  it("falls back to 0n for fractional strings (the crash class)", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n }),
        fc.integer({ min: 1, max: 9 }),
        (whole, frac) => safeBigInt(`${whole}.${frac}`) === 0n,
      ),
      FC_SETTINGS,
    );
  });
});
