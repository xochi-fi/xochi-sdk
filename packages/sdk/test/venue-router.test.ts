/**
 * VenueRouter unit tests -- pure function, no network.
 */

import { afterEach, describe, it, expect, vi } from "vitest";
import { assignVenues, DEFAULT_GAS_ESTIMATES, VENUE_MIN_SCORES } from "../src/venue-router.js";
import type { SubTrade } from "../src/split.js";
import type { VenueConstraints, VenueId } from "../src/venue-router.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function makeTrades(n: number, amount = 100n): SubTrade[] {
  return Array.from({ length: n }, (_, i) => ({ index: i, amount }));
}

const highTrust: VenueConstraints = {
  trustScore: 60,
  gasEstimates: DEFAULT_GAS_ESTIMATES,
};

const lowTrust: VenueConstraints = {
  trustScore: 20,
  gasEstimates: DEFAULT_GAS_ESTIMATES,
};

describe("assignVenues", () => {
  // -- XIP-2 R1 --
  it("assigns all to shielded when qualified and no gas constraint", () => {
    const result = assignVenues(makeTrades(5), ["shielded", "stealth", "public"], highTrust, 0n);

    expect(result).toHaveLength(5);
    for (const a of result) {
      expect(a.venue).toBe("shielded");
    }
  });

  // -- XIP-2 R2 --
  // L1 stealth is open to all, so a low-trust wallet is NOT pushed to public: it lands on
  // the best venue it qualifies for, which is stealth. Shielded (Aztec) is the one that
  // stays gated.
  it("gives a low-trust wallet stealth, not public", () => {
    const result = assignVenues(makeTrades(5), ["shielded", "stealth", "public"], lowTrust, 0n);

    expect(result).toHaveLength(5);
    for (const a of result) {
      expect(a.venue).toBe("stealth");
    }
  });

  it("falls back to public when only shielded is on offer", () => {
    const result = assignVenues(makeTrades(5), ["shielded", "public"], lowTrust, 0n);

    for (const a of result) {
      expect(a.venue).toBe("public");
    }
  });

  it("mixes venues when gas budget constrains", () => {
    const result = assignVenues(makeTrades(5, 100n), ["shielded", "public"], highTrust, 1_000_000n);

    const shielded = result.filter((a) => a.venue === "shielded");
    const pub = result.filter((a) => a.venue === "public");

    // 2 shielded (800k) + 3 public (195k) = 995k <= 1M
    expect(shielded).toHaveLength(2);
    expect(pub).toHaveLength(3);

    const totalGas = result.reduce((sum, a) => sum + a.estimatedGas, 0n);
    expect(totalGas).toBeLessThanOrEqual(1_000_000n);
  });

  it("throws when gas budget insufficient for any venue", () => {
    expect(() => assignVenues(makeTrades(5), ["shielded", "public"], highTrust, 100_000n)).toThrow(
      "Venue gas budget 100000 is below 5 x 65000 = 325000 gas",
    );
  });

  it("preserves original index ordering in output", () => {
    const result = assignVenues(makeTrades(5), ["public"], lowTrust, 0n);

    for (let i = 0; i < result.length; i++) {
      expect(result[i].index).toBe(i);
    }
  });

  // Stealth is ungated: every score reaches it, including 0.
  it("keeps stealth at score 24, and at score 0", () => {
    for (const trustScore of [24, 0]) {
      const result = assignVenues(
        makeTrades(3),
        ["stealth", "public"],
        { trustScore, gasEstimates: DEFAULT_GAS_ESTIMATES },
        0n,
      );
      for (const a of result) {
        expect(a.venue, `score ${trustScore}`).toBe("stealth");
      }
    }
  });

  // The gate table is derived from the privacy levels rather than restated; this pins the wiring.
  it("derives its gates from the privacy levels", () => {
    expect(VENUE_MIN_SCORES).toEqual({ public: 0, stealth: 0, shielded: 50 });
  });

  it("returns empty for empty input", () => {
    const result = assignVenues([], ["public"], lowTrust, 0n);
    expect(result).toHaveLength(0);
  });

  // -- Validation --

  it("throws on empty venuePreference", () => {
    expect(() => assignVenues(makeTrades(1), [], lowTrust, 0n)).toThrow(
      "venuePreference must not be empty",
    );
  });

  it("throws on unknown venue", () => {
    expect(() => assignVenues(makeTrades(1), ["quantum" as any], lowTrust, 0n)).toThrow(
      "Unknown venue",
    );
  });

  it.each([NaN, Infinity, -1])("throws on invalid trustScore %s", (trustScore) => {
    expect(() =>
      assignVenues(
        makeTrades(1),
        ["shielded", "public"],
        { trustScore, gasEstimates: DEFAULT_GAS_ESTIMATES },
        0n,
      ),
    ).toThrow("trustScore must be a finite number >= 0");
  });

  // Institutional is 100+; attestation scoring reaches ~120.
  it("accepts Institutional scores above 100", () => {
    const result = assignVenues(
      makeTrades(2),
      ["shielded", "public"],
      { trustScore: 110, gasEstimates: DEFAULT_GAS_ESTIMATES },
      0n,
    );
    expect(result.map((a) => a.venue)).toEqual(["shielded", "shielded"]);
  });

  // -- XIP-2 R3: no silent downgrade --
  // The router never falls back to a venue the caller did not list, whether the
  // score or the budget rules the listed venue out.
  it("throws rather than assign an unlisted venue (R3: score below the shielded gate)", () => {
    expect(() => assignVenues(makeTrades(5), ["shielded"], lowTrust, 0n)).toThrow(
      "No venue in venuePreference [shielded] qualifies for trust score 20",
    );
  });

  it("throws rather than assign an unlisted venue when the budget rules shielded out", () => {
    // 5 * 400,000 = 2,000,000; public (65,000) would fit but is not listed.
    expect(() => assignVenues(makeTrades(5), ["shielded"], highTrust, 1_999_999n)).toThrow(
      "Venue gas budget 1999999 is below 5 x 400000 = 2000000 gas",
    );
    expect(
      assignVenues(makeTrades(5), ["shielded"], highTrust, 2_000_000n).map((a) => a.venue),
    ).toEqual(Array(5).fill("shielded"));
  });

  // -- XIP-2 R4: the reserve places a budget the greedy router threw on --
  it("R4: 5 legs at 900,000 venue gas -> largest leg shielded, the rest public", () => {
    const E18 = 10n ** 18n;
    const legs: SubTrade[] = [
      { index: 0, amount: 90n * E18 },
      { index: 1, amount: 90n * E18 },
      { index: 2, amount: 90n * E18 },
      { index: 3, amount: 90n * E18 },
      { index: 4, amount: 90n * E18 + 3n },
    ];
    const result = assignVenues(legs, ["shielded", "public"], highTrust, 900_000n);
    expect(result.map((a) => a.venue)).toEqual([
      "public",
      "public",
      "public",
      "public",
      "shielded",
    ]);
    expect(result.reduce((sum, a) => sum + a.estimatedGas, 0n)).toBe(660_000n);
  });

  it("ties keep index order: the earliest equal leg gets the private venue", () => {
    const result = assignVenues(makeTrades(3), ["shielded", "public"], highTrust, 530_000n);
    expect(result.map((a) => a.venue)).toEqual(["shielded", "public", "public"]);
  });

  // Constraint 5: throw if and only if no assignment satisfies the score, the
  // listed venues and the budget. Checked exhaustively on small gas numbers,
  // with unequal leg amounts: the cheapest possible assignment puts every leg
  // on the cheapest qualified venue. Wherever the reserve-free greedy router it
  // replaced succeeded, the assignment is the same (XIP-2 Backwards Compatibility).
  it("throws iff no assignment fits, and keeps every assignment the greedy router found", () => {
    const gasEstimates: Record<VenueId, bigint> = { public: 3n, stealth: 5n, shielded: 11n };
    const allVenues: VenueId[] = ["shielded", "stealth", "public"];
    const preferences = [1, 2, 3, 4, 5, 6, 7].map((mask) =>
      allVenues.filter((_, bit) => mask & (1 << bit)),
    );
    const amounts = [16n, 20n, 11n, 19n];

    for (const trustScore of [0, 60]) {
      for (const pref of preferences) {
        // allVenues is in privacy order, so qualified is too.
        const qualified = allVenues.filter(
          (v) => pref.includes(v) && trustScore >= VENUE_MIN_SCORES[v],
        );
        const cheapest = qualified
          .map((v) => gasEstimates[v])
          .reduce<bigint | undefined>((m, g) => (m === undefined || g < m ? g : m), undefined);
        for (let n = 1; n <= 4; n++) {
          const legs = amounts.slice(0, n).map((amount, index) => ({ index, amount }));
          const byAmount = [...legs].sort((a, b) => Number(b.amount - a.amount));
          for (let budget = 1n; budget <= 50n; budget++) {
            const feasible = cheapest !== undefined && BigInt(n) * cheapest <= budget;
            const run = () => assignVenues(legs, pref, { trustScore, gasEstimates }, budget);
            const label = `score ${trustScore}, [${pref.join(",")}], n ${n}, budget ${budget}`;
            if (!feasible) {
              expect(run, label).toThrow();
              continue;
            }
            const result = run();
            expect(
              result.map((a) => a.index),
              label,
            ).toEqual(legs.map((l) => l.index));
            expect(
              result.reduce((s, a) => s + a.estimatedGas, 0n),
              label,
            ).toBeLessThanOrEqual(budget);
            for (const a of result) expect(qualified, label).toContain(a.venue);

            // The shipped 0.10 router: first qualified venue that fits what is left.
            let remaining = budget;
            const greedy: (VenueId | undefined)[] = Array(n);
            for (const leg of byAmount) {
              const venue = qualified.find((v) => gasEstimates[v] <= remaining);
              greedy[leg.index] = venue;
              if (venue !== undefined) remaining -= gasEstimates[venue];
            }
            if (!greedy.includes(undefined)) {
              expect(
                result.map((a) => a.venue),
                label,
              ).toEqual(greedy);
            }
          }
        }
      }
    }
  });

  it("rejects a gas estimate that is not a positive bigint", () => {
    for (const bad of [0n, -1n, 65_000 as unknown as bigint]) {
      expect(() =>
        assignVenues(
          makeTrades(2),
          ["public"],
          { trustScore: 60, gasEstimates: { ...DEFAULT_GAS_ESTIMATES, public: bad } },
          0n,
        ),
      ).toThrow("gasEstimates.public must be a bigint > 0");
    }
  });

  it("rejects a negative venue budget", () => {
    expect(() => assignVenues(makeTrades(2), ["public"], highTrust, -1n)).toThrow(
      "venueBudget must be >= 0",
    );
  });

  // Constraint 6: a pure function of its inputs. Same inputs, same output; the
  // inputs are left untouched; no randomness, clock or network.
  it("is pure: deterministic, non-mutating, no randomness, clock or network", () => {
    const random = vi.spyOn(Math, "random");
    const csprng = vi.spyOn(globalThis.crypto, "getRandomValues");
    const now = vi.spyOn(Date, "now");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const legs: SubTrade[] = [
      { index: 0, amount: 5n },
      { index: 1, amount: 9n },
      { index: 2, amount: 7n },
    ];
    const pref: VenueId[] = ["public", "shielded", "stealth"];
    const constraints: VenueConstraints = {
      trustScore: 60,
      gasEstimates: { ...DEFAULT_GAS_ESTIMATES },
    };
    const before = structuredClone({ legs, pref, constraints });

    const first = assignVenues(legs, pref, constraints, 900_000n);
    const second = assignVenues(legs, pref, constraints, 900_000n);

    expect(second).toEqual(first);
    expect({ legs, pref, constraints }).toEqual(before);
    expect(random).not.toHaveBeenCalled();
    expect(csprng).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
