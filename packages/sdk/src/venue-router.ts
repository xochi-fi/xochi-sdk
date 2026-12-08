/**
 * VenueRouter -- XIP-2 venue assignment for the legs of a split trade.
 *
 * Pure function: each leg gets the listed venue the trust score qualifies for
 * that hides the most of its value transfer (shielded: amount and recipient;
 * stealth: the recipient's identity; public: nothing), largest legs first,
 * within the venue gas budget. No venue hides a leg's existence, count, timing
 * or proof type: its Oracle and registry calls are L1 transactions from the
 * subject (XIP-2 "Privacy Model"). A feasibility reserve keeps the cheapest
 * qualifying venue affordable for every leg still to place, so it throws if
 * and only if no assignment fits (XIP-2 "VenueRouter").
 */

import type { SubTrade } from "./split.js";
import type { OverheadGas } from "./settlement-gas.js";
import { getPrivacyLevel, SHIELDED_MIN_SCORE } from "./tiers.js";

export type VenueId = "public" | "stealth" | "shielded";

export interface VenueAssignment {
  index: number;
  venue: VenueId;
  /** Venue settlement gas, in gas units. */
  estimatedGas: bigint;
}

export interface VenueConstraints {
  /** Caller-supplied and bound to nothing; the settlement server enforces its own. */
  trustScore: number;
  /** Venue settlement gas per leg, in gas units. */
  gasEstimates: Record<VenueId, bigint>;
  /** Oracle and registry gas `planExecution` adds to the venue gas; default `DEFAULT_OVERHEAD_GAS`. */
  overheadGas?: OverheadGas;
}

export const DEFAULT_GAS_ESTIMATES: Record<VenueId, bigint> = {
  public: 65_000n,
  stealth: 150_000n,
  shielded: 400_000n,
};

/**
 * Minimum trust score per venue.
 *
 * DERIVED from the privacy levels rather than restated, because it was restated
 * and it did drift: this table kept `stealth: 25` after the stealth gate was
 * removed, and nothing tested that the two agreed. A venue and a privacy level
 * are the same gate seen from two sides, so they get one source.
 */
export const VENUE_MIN_SCORES: Record<VenueId, number> = {
  public: getPrivacyLevel("public").minTrustScore,
  stealth: getPrivacyLevel("stealth").minTrustScore,
  shielded: SHIELDED_MIN_SCORE,
};

/** Hides the most of a leg's value transfer first. `venuePreference` order is ignored. */
const PRIVACY_ORDER: readonly VenueId[] = ["shielded", "stealth", "public"];

function validateConstraints(constraints: VenueConstraints): void {
  // No upper bound: Institutional is 100+ (attestation scores reach ~120).
  // NaN fails every `<` comparison, so it must be rejected explicitly or it
  // would clear every venue gate, shielded included.
  if (!Number.isFinite(constraints.trustScore) || constraints.trustScore < 0) {
    throw new Error(
      `trustScore must be a finite number >= 0, got ${String(constraints.trustScore)}`,
    );
  }
  // A transaction costs at least 21,000 gas. Positive estimates keep the budget
  // sum meaningful and make a venue budget of 0 infeasible, not "unlimited".
  for (const venue of PRIVACY_ORDER) {
    const gas = constraints.gasEstimates[venue];
    if (typeof gas !== "bigint" || gas <= 0n) {
      throw new Error(`gasEstimates.${venue} must be a bigint > 0, got ${String(gas)}`);
    }
  }
}

function validatePreference(venuePreference: VenueId[]): void {
  if (venuePreference.length === 0) {
    throw new Error("venuePreference must not be empty");
  }
  for (const v of venuePreference) {
    if (v !== "public" && v !== "stealth" && v !== "shielded") {
      throw new Error(`Unknown venue: ${v}`);
    }
  }
}

/**
 * Assign a venue to every leg.
 *
 * @param venueBudget venue settlement gas for the whole trade, in gas units;
 *   `0n` = unlimited. `planExecution` passes `maxGasUnits` minus the trade's
 *   Oracle and registry overhead; a re-plan passes what is left of it.
 * @returns one assignment per leg, sorted by index
 * @throws when no listed venue qualifies for the trust score, or when
 *   `venueBudget > 0` and `legs * cheapestQualified > venueBudget`; never
 *   assigns a venue outside `venuePreference`
 */
export function assignVenues(
  subTrades: SubTrade[],
  venuePreference: VenueId[],
  constraints: VenueConstraints,
  venueBudget: bigint,
): VenueAssignment[] {
  validateConstraints(constraints);
  validatePreference(venuePreference);
  if (venueBudget < 0n) {
    throw new Error(`venueBudget must be >= 0, got ${String(venueBudget)}`);
  }

  if (subTrades.length === 0) {
    return [];
  }

  const listed = new Set(venuePreference);
  const qualified = PRIVACY_ORDER.filter(
    (v) => listed.has(v) && constraints.trustScore >= VENUE_MIN_SCORES[v],
  );
  if (qualified.length === 0) {
    throw new Error(
      `No venue in venuePreference [${venuePreference.join(", ")}] qualifies for trust score ` +
        `${String(constraints.trustScore)}`,
    );
  }

  // Largest legs first; Array.prototype.sort is stable, so ties keep index order.
  const sorted = [...subTrades].sort((a, b) => {
    if (b.amount > a.amount) return 1;
    if (b.amount < a.amount) return -1;
    return 0;
  });

  const assignments: VenueAssignment[] = [];
  const gas = constraints.gasEstimates;

  if (venueBudget === 0n) {
    const venue = qualified[0];
    for (const subTrade of sorted) {
      assignments.push({ index: subTrade.index, venue, estimatedGas: gas[venue] });
    }
  } else {
    const cheapest = qualified.reduce((min, v) => (gas[v] < min ? gas[v] : min), gas[qualified[0]]);
    const legs = BigInt(sorted.length);
    if (legs * cheapest > venueBudget) {
      throw new Error(
        `Venue gas budget ${String(venueBudget)} is below ${String(legs)} x ${String(cheapest)} = ` +
          `${String(legs * cheapest)} gas (every leg at the cheapest qualified venue)`,
      );
    }

    // Invariant: remaining >= (legs still to place) * cheapest, so the cheapest
    // qualified venue always passes the check below and every leg is placed.
    let remaining = venueBudget;
    let toPlace = legs;
    for (const subTrade of sorted) {
      toPlace -= 1n;
      const reserve = toPlace * cheapest;
      const venue = qualified.find((v) => gas[v] + reserve <= remaining) as VenueId;
      remaining -= gas[venue];
      assignments.push({ index: subTrade.index, venue, estimatedGas: gas[venue] });
    }
  }

  assignments.sort((a, b) => a.index - b.index);
  return assignments;
}
