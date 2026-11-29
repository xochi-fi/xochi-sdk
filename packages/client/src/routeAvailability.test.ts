// Copyright (c) 2025-2026 Xochi Contributors
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { parseCapabilities, type SolverCapabilities } from "@xochi/signer";
import {
  effectiveCheckState,
  effectiveRouteAvailability,
  routeAvailabilityIndex,
  type RouteCheckWire,
} from "./routeAvailability.js";
import { resolveRouteModel, ROUTE_READINESS_UNAVAILABLE, type RouteToken } from "./routeModel.js";
import { TOKENS } from "./shared/tokens.js";
import type { SelectableChainId } from "./shared/chains.js";

// Riddler#1537's shape: DateTime.to_iso8601 with microseconds, `Z` offset.
const OBSERVED = "2026-11-29T16:00:00.000000Z";
const VALID_UNTIL = "2026-11-29T16:01:00.000000Z";
const VALID_UNTIL_MS = Date.parse(VALID_UNTIL);
const BEFORE = VALID_UNTIL_MS - 1;
const AFTER = VALID_UNTIL_MS + 1;

const active = (): RouteCheckWire => ({
  status: "active",
  reason: "price_observed",
  observed_at: OBSERVED,
  valid_until: VALID_UNTIL,
});
const notEvaluated = (): RouteCheckWire => ({ status: "unknown", reason: "not_evaluated" });
const depleted = (): RouteCheckWire => ({
  status: "unavailable",
  reason: "balance_depleted",
  observed_at: OBSERVED,
  valid_until: VALID_UNTIL,
});

function row(
  balance: RouteCheckWire,
  overrides: { from?: [number, string]; to?: [number, string]; checks?: object } = {},
) {
  const [fromChain, fromToken] = overrides.from ?? [8453, "USDC"];
  const [toChain, toToken] = overrides.to ?? [42161, "USDC"];
  return {
    origin: { chain_id: fromChain, token: fromToken },
    destination: { kind: "chain", chain_id: toChain, token: toToken },
    mode: "public",
    checks: {
      origin_price: active(),
      destination_price: active(),
      gas: notEvaluated(),
      venue: notEvaluated(),
      spendable_balance: balance,
      ...overrides.checks,
    },
  };
}

const BASE_USDC = { chainId: 8453, token: "USDC" };
const ARB_USDC = { chainId: 42161, token: "USDC" };

describe("effectiveCheckState", () => {
  it("expires a check strictly after valid_until", () => {
    expect(effectiveCheckState(depleted(), BEFORE)).toBe("unavailable");
    expect(effectiveCheckState(depleted(), VALID_UNTIL_MS)).toBe("unavailable");
    expect(effectiveCheckState(depleted(), AFTER)).toBe("unknown");
    expect(effectiveCheckState(active(), AFTER)).toBe("unknown");
  });

  it("reads stale and unknown checks as unknown", () => {
    expect(effectiveCheckState({ ...depleted(), status: "stale" }, BEFORE)).toBe("unknown");
    expect(effectiveCheckState(notEvaluated(), BEFORE)).toBe("unknown");
  });

  it("needs a valid_until before unavailable may grey a route", () => {
    const { valid_until: _dropped, ...unstamped } = depleted();
    expect(effectiveCheckState(unstamped, BEFORE)).toBe("unknown");
  });

  it("reads a check observed after its own valid_until as unknown", () => {
    expect(
      effectiveCheckState({ ...depleted(), observed_at: "2026-11-29T16:02:00Z" }, BEFORE),
    ).toBe("unknown");
  });
});

describe("effectiveRouteAvailability", () => {
  it("is unavailable on a fresh balance_depleted row, unknown once it expires", () => {
    expect(effectiveRouteAvailability(row(depleted()), { source: "live", now: BEFORE })).toEqual({
      state: "unavailable",
      reason: "balance_depleted",
      check: "spendable_balance",
    });
    expect(effectiveRouteAvailability(row(depleted()), { source: "live", now: AFTER }).state).toBe(
      "unknown",
    );
  });

  it("reads every row unknown on a stale or fallback matrix", () => {
    for (const source of ["stale", "fallback", "failed"] as const) {
      expect(effectiveRouteAvailability(row(depleted()), { source, now: BEFORE })).toEqual({
        state: "unknown",
        reason: "matrix_not_live",
      });
    }
  });

  it("is unknown for a missing or invalid row", () => {
    const context = { source: "live" as const, now: BEFORE };
    expect(effectiveRouteAvailability(undefined, context).reason).toBe("row_missing");
    const badStatus = row({ ...depleted(), status: "depleted" as never });
    expect(effectiveRouteAvailability(badStatus, context).reason).toBe("row_invalid");
    const badTime = row({ ...depleted(), valid_until: "tomorrow" });
    expect(effectiveRouteAvailability(badTime, context).reason).toBe("row_invalid");
    const noBalance = row(depleted(), { checks: { spendable_balance: undefined } });
    expect(effectiveRouteAvailability(noBalance, context).reason).toBe("row_invalid");
    expect(effectiveRouteAvailability({ ...row(depleted()), mode: "stealth" }, context).state).toBe(
      "unknown",
    );
  });

  it("is active only when every check is", () => {
    const allActive = row(active(), { checks: { gas: active(), venue: active() } });
    expect(effectiveRouteAvailability(allActive, { source: "live", now: BEFORE }).state).toBe(
      "active",
    );
    expect(effectiveRouteAvailability(row(active()), { source: "live", now: BEFORE }).state).toBe(
      "unknown",
    );
  });
});

describe("routeAvailabilityIndex", () => {
  it("keys rows exactly and case-sensitively", () => {
    const index = routeAvailabilityIndex([row(depleted())], { source: "live", now: () => BEFORE });
    expect(index.lookup(BASE_USDC, ARB_USDC).state).toBe("unavailable");
    expect(index.lookup({ chainId: 8453, token: "usdc" }, ARB_USDC).reason).toBe("row_missing");
    expect(index.lookup(ARB_USDC, BASE_USDC).reason).toBe("row_missing");
  });

  it("reads the clock per lookup, so a held index still expires rows", () => {
    let now = BEFORE;
    const index = routeAvailabilityIndex([row(depleted())], { source: "live", now: () => now });
    expect(index.lookup(BASE_USDC, ARB_USDC).state).toBe("unavailable");
    now = AFTER;
    expect(index.lookup(BASE_USDC, ARB_USDC).state).toBe("unknown");
  });

  it("voids duplicated keys, even when the twin is invalid", () => {
    const twin = { ...row(depleted()), checks: "garbage" };
    const index = routeAvailabilityIndex([row(depleted()), twin], {
      source: "live",
      now: () => BEFORE,
    });
    expect(index.lookup(BASE_USDC, ARB_USDC)).toEqual({
      state: "unknown",
      reason: "row_duplicated",
    });
  });

  it("reports the earliest future valid_until of an unavailable check", () => {
    const later = { ...depleted(), valid_until: "2026-11-29T16:05:00Z" };
    const index = routeAvailabilityIndex(
      [row(later), row(depleted(), { to: [10, "USDC"] }), row(active(), { to: [1, "USDC"] })],
      { source: "live", now: () => BEFORE },
    );
    expect(index.nextExpiry()).toBe(VALID_UNTIL_MS);
    expect(routeAvailabilityIndex([row(active())], { source: "live" }).nextExpiry()).toBeNull();
    expect(
      routeAvailabilityIndex([row(depleted())], {
        source: "stale",
        now: () => BEFORE,
      }).nextExpiry(),
    ).toBeNull();
  });

  it("ignores a stale matrix and a non-list field", () => {
    expect(
      routeAvailabilityIndex([row(depleted())], { source: "stale", now: () => BEFORE }).lookup(
        BASE_USDC,
        ARB_USDC,
      ).state,
    ).toBe("unknown");
    expect(
      routeAvailabilityIndex({ rows: [] }, { source: "live" }).lookup(BASE_USDC, ARB_USDC).state,
    ).toBe("unknown");
  });
});

describe("resolveRouteModel with route_availability", () => {
  const chains = [8453, 42161] as const;
  const tokens: Partial<Record<SelectableChainId, readonly RouteToken[]>> = Object.fromEntries(
    chains.map((chainId) => [
      chainId,
      (TOKENS[chainId] ?? [])
        .filter((token) => token.symbol === "USDC")
        .map((token) => ({ ...token, chainId })),
    ]),
  );
  const usdc = (chainId: (typeof chains)[number]) => {
    const token = tokens[chainId]?.[0];
    if (!token) throw new Error(`fixture lacks USDC on ${chainId}`);
    return token;
  };

  function caps(availability: unknown, privacyModes: readonly string[] = ["public"]) {
    const parsed = parseCapabilities({
      chains: chains.map((chainId) => ({
        chain_id: chainId,
        chain_name: String(chainId),
        vm_type: "evm",
      })),
      tokens: [
        {
          symbol: "USDC",
          decimals: 6,
          roles: ["origin", "destination"],
          addresses: Object.fromEntries(chains.map((chainId) => [chainId, usdc(chainId).address])),
        },
      ],
      routes: [
        {
          origin: { chain_id: 8453, token: "USDC" },
          destination: { kind: "chain", chain_id: 42161, token: "USDC" },
          privacy_modes: privacyModes,
        },
      ],
      stealth_chains: [],
      ...(availability === undefined ? {} : { route_availability: availability }),
    });
    if (parsed === null) throw new Error("fixture did not parse");
    return parsed;
  }

  function resolve(capabilities: SolverCapabilities, state: "live" | "stale", now: number) {
    return resolveRouteModel(capabilities, state, {
      chainEnabledForRole: () => true,
      presentationTokens: tokens,
      now: () => now,
    }).resolve(
      { chainId: 8453, token: usdc(8453) },
      { kind: "chain", chainId: 42161, token: usdc(42161) },
    );
  }

  it("hints a fresh depleted row but keeps the route quotable", () => {
    expect(resolve(caps([row(depleted())]), "live", BEFORE)).toEqual({
      status: "available",
      privacyModes: ["public"],
      readinessHint: { reason: ROUTE_READINESS_UNAVAILABLE },
    });
  });

  it("drops the hint once the row expires, is missing, or the matrix is stale", () => {
    const available = { status: "available", privacyModes: ["public"] };
    expect(resolve(caps([row(depleted())]), "live", AFTER)).toEqual(available);
    expect(resolve(caps(undefined), "live", BEFORE)).toEqual(available);
    expect(resolve(caps([row(depleted())]), "stale", BEFORE).status).toBe("unknown");
  });

  it("never removes a mode", () => {
    expect(resolve(caps([row(depleted())], ["public", "shielded"]), "live", BEFORE)).toEqual({
      status: "available",
      privacyModes: ["public", "shielded"],
      readinessHint: { reason: ROUTE_READINESS_UNAVAILABLE },
    });
  });

  it("names the next instant a hint can lapse", () => {
    let now = BEFORE;
    const model = resolveRouteModel(caps([row(depleted())]), "live", {
      chainEnabledForRole: () => true,
      presentationTokens: tokens,
      now: () => now,
    });
    expect(model.nextReadinessChange()).toBe(VALID_UNTIL_MS);
    now = AFTER;
    expect(model.nextReadinessChange()).toBeNull();
  });
});
