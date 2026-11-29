// Copyright (c) 2025-2026 Xochi Contributors
// SPDX-License-Identifier: MIT

/**
 * Public route readiness: the optional `route_availability[]` a solver serves
 * beside `routes[]` in its capability matrix (axol-io/Riddler#1537).
 *
 * Each row names one public chain-to-chain path, keyed exactly and
 * case-sensitively by origin `{chain_id, token}`, destination
 * `{kind: "chain", chain_id, token}` and `mode: "public"`, and carries five
 * checks (`origin_price`, `destination_price`, `gas`, `venue`,
 * `spendable_balance`), each `{status, reason, observed_at?, valid_until?}`.
 * No quantities, no Canton, shielded, zk.money or stealth paths. `routes[]`
 * stays the UI's action list; a depleted path may be absent from it.
 *
 * Reading rules, all of which only ever widen `unknown`:
 *
 * - A missing, invalid or duplicated row is `unknown`.
 * - A check that is `stale`, `unknown`, past its `valid_until`, or observed
 *   after its own `valid_until` is `unknown`.
 * - A matrix that is not live (the Worker's `stale` or `fallback` copy, or a
 *   failed read) is `unknown` throughout, whatever its rows say.
 * - `unavailable` counts only with a `valid_until` still in the future: it is
 *   the one state that may grey a route, so it needs fresh evidence.
 * - A row is `unavailable` when any check is, `active` when every check is,
 *   and `unknown` otherwise. `unknown` stays selectable, and `active` is not a
 *   promise: the quote still decides.
 */

import { z } from "zod";
import type { CapabilityState } from "./routeModel.js";

export const ROUTE_CHECK_NAMES = [
  "spendable_balance",
  "origin_price",
  "destination_price",
  "gas",
  "venue",
] as const;
export type RouteCheckName = (typeof ROUTE_CHECK_NAMES)[number];

const rfc3339 = z.iso.datetime({ offset: true });

export const RouteCheckSchema = z.object({
  status: z.enum(["active", "unavailable", "stale", "unknown"]),
  reason: z.string(),
  observed_at: rfc3339.optional(),
  valid_until: rfc3339.optional(),
});

const routeToken = z.string().min(1);
const routeChainId = z.number().int().positive();

export const RouteAvailabilityRowSchema = z.object({
  origin: z.object({ chain_id: routeChainId, token: routeToken }),
  destination: z.object({ kind: z.literal("chain"), chain_id: routeChainId, token: routeToken }),
  mode: z.literal("public"),
  checks: z.object({
    origin_price: RouteCheckSchema,
    destination_price: RouteCheckSchema,
    gas: RouteCheckSchema,
    venue: RouteCheckSchema,
    spendable_balance: RouteCheckSchema,
  }),
});

export type RouteCheckWire = z.infer<typeof RouteCheckSchema>;
export type RouteAvailabilityRowWire = z.infer<typeof RouteAvailabilityRowSchema>;

export type EffectiveCheckState = "active" | "unavailable" | "unknown";

export interface RouteReadiness {
  state: EffectiveCheckState;
  /** The served reason of the deciding check, or this module's own reason. */
  reason: string;
  /** The check that made the row `unavailable`. */
  check?: RouteCheckName;
}

/** The matrix's `source` as the readiness rules read it. */
export type RouteAvailabilitySource = CapabilityState;

function timeMs(value: string | undefined): number | null {
  if (value === undefined) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** One check's state at `nowMs` (rules: module header). */
export function effectiveCheckState(check: RouteCheckWire, nowMs: number): EffectiveCheckState {
  if (check.status === "stale" || check.status === "unknown") return "unknown";
  const validUntil = timeMs(check.valid_until);
  const observedAt = timeMs(check.observed_at);
  if (validUntil !== null && nowMs > validUntil) return "unknown";
  if (validUntil !== null && observedAt !== null && observedAt > validUntil) return "unknown";
  if (check.status === "unavailable") return validUntil === null ? "unknown" : "unavailable";
  return "active";
}

export interface RouteAvailabilityContext {
  /** The matrix's source: anything but `live` reads every row `unknown`. */
  source: RouteAvailabilitySource;
  /** Current time in ms since the epoch. Default `Date.now()`. */
  now?: number;
}

/**
 * A row's effective readiness (rules: module header). `row` is the raw served
 * value; anything that does not parse is `unknown`.
 */
export function effectiveRouteAvailability(
  row: unknown,
  context: RouteAvailabilityContext,
): RouteReadiness {
  if (context.source !== "live") return { state: "unknown", reason: "matrix_not_live" };
  if (row === undefined) return { state: "unknown", reason: "row_missing" };
  const parsed = RouteAvailabilityRowSchema.safeParse(row);
  if (!parsed.success) return { state: "unknown", reason: "row_invalid" };
  const nowMs = context.now ?? Date.now();
  let allActive = true;
  let firstUnknown: string | null = null;
  for (const name of ROUTE_CHECK_NAMES) {
    const check = parsed.data.checks[name];
    const state = effectiveCheckState(check, nowMs);
    if (state === "unavailable") return { state, reason: check.reason, check: name };
    if (state === "unknown") {
      allActive = false;
      firstUnknown ??= check.reason;
    }
  }
  return allActive
    ? { state: "active", reason: "all_checks_active" }
    : { state: "unknown", reason: firstUnknown ?? "unknown" };
}

export interface RouteAvailabilityEndpoint {
  chainId: number;
  /** The token symbol as `routes[]` and `route_availability[]` name it (case-sensitive). */
  token: string;
}

export interface RouteAvailabilityIndex {
  /** Readiness of the public path `origin` to chain `destination`. */
  lookup(origin: RouteAvailabilityEndpoint, destination: RouteAvailabilityEndpoint): RouteReadiness;
  /**
   * The earliest `valid_until` (ms) after now of any check that reads
   * `unavailable` now, or null when none does: the next instant a greyed
   * route can turn back. A UI re-evaluates then, so nothing stays grey past
   * its expiry.
   */
  nextExpiry(): number | null;
}

function endpointKey(chainId: unknown, token: unknown): string | null {
  return typeof chainId === "number" && typeof token === "string"
    ? `${chainId}:${token.length}:${token}`
    : null;
}

/** A row's key read loosely, so an invalid row still voids a valid twin. */
function looseRowKey(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return null;
  const { origin, destination, mode } = row as Record<string, unknown>;
  if (mode !== "public" || typeof origin !== "object" || origin === null) return null;
  if (typeof destination !== "object" || destination === null) return null;
  const o = origin as Record<string, unknown>;
  const d = destination as Record<string, unknown>;
  if (d.kind !== "chain") return null;
  const from = endpointKey(o.chain_id, o.token);
  const to = endpointKey(d.chain_id, d.token);
  return from === null || to === null ? null : `${from}>${to}`;
}

const AMBIGUOUS = Symbol("ambiguous");

/**
 * Index a served `route_availability` (the raw value, any shape). `now` is
 * read per lookup so a held index still expires rows on time.
 */
export function routeAvailabilityIndex(
  served: unknown,
  context: { source: RouteAvailabilitySource; now?: () => number },
): RouteAvailabilityIndex {
  const rows = new Map<string, unknown>();
  if (context.source === "live" && Array.isArray(served)) {
    for (const row of served) {
      const key = looseRowKey(row);
      if (key === null) continue;
      rows.set(key, rows.has(key) ? AMBIGUOUS : row);
    }
  }
  const now = context.now ?? Date.now;
  return {
    lookup(origin, destination) {
      const from = endpointKey(origin.chainId, origin.token);
      const to = endpointKey(destination.chainId, destination.token);
      const row = from === null || to === null ? undefined : rows.get(`${from}>${to}`);
      if (row === AMBIGUOUS) return { state: "unknown", reason: "row_duplicated" };
      return effectiveRouteAvailability(row, { source: context.source, now: now() });
    },
    nextExpiry() {
      const nowMs = now();
      let earliest: number | null = null;
      for (const row of rows.values()) {
        if (row === AMBIGUOUS) continue;
        const parsed = RouteAvailabilityRowSchema.safeParse(row);
        if (!parsed.success) continue;
        for (const name of ROUTE_CHECK_NAMES) {
          const check = parsed.data.checks[name];
          if (effectiveCheckState(check, nowMs) !== "unavailable") continue;
          const until = timeMs(check.valid_until);
          if (until !== null && until >= nowMs && (earliest === null || until < earliest)) {
            earliest = until;
          }
        }
      }
      return earliest;
    },
  };
}

/** The served `route_availability` of a parsed matrix (`SolverCapabilities.raw`). */
export function servedRouteAvailability(caps: { raw: Record<string, unknown> }): unknown {
  return caps.raw.route_availability;
}
