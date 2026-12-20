/**
 * Stealth claim refusals a host branches on, from `prepareStealthClaim` /
 * `submitStealthClaim`, for the full-balance claim and the full sweep (Riddler item 535).
 * The category is the contract; the prose is not.
 *
 * Riddler answers the permanent ones under their own code (`payout_balance_short`,
 * `sweep_below_minimum`, `sweep_nothing_to_move`: 422; `sweep_requires_claim`: 409) and the
 * transient ones as 503 `service_unavailable` with `details.reason` naming the read that
 * failed (`payout_balance_unavailable`, `sweep_balances_unavailable`, `sweep_gas_unpriced`).
 *
 * `sweep_requires_claim` also covers an account that is not deployed, or an `address(P')`
 * not yet delegated: claim the payment first. `sweep_below_minimum`: the sweep counts only
 * entries worth over $0.10 (at most 10), and its floor is the greatest of the deploy's minimum,
 * $1 and three times the sponsored gas in USD (100k gas per ERC-20 entry, 50k for native).
 */

import type { CallResult } from "./transport/client.js";

export type ClaimErrorCategory =
  | "payout_balance_short"
  | "sweep_requires_claim"
  | "sweep_below_minimum"
  | "sweep_nothing_to_move"
  | "payout_balance_unavailable"
  | "sweep_balances_unavailable"
  | "sweep_gas_unpriced";

export interface ClaimErrorInfo {
  category: ClaimErrorCategory;
  /** The HTTP status Riddler answers it with. */
  status: number;
  /** Asking again unchanged can succeed (the 503s, after `details.retry_after`). */
  retryable: boolean;
  /**
   * The served `details`, verbatim and unchecked, for display: `balance` and `to_amount`
   * (decimal base units) on `payout_balance_short`, `value_usd` and `min_usd` on
   * `sweep_below_minimum`, `reason` and `retry_after` on the 503s. Null when absent.
   */
  details: Record<string, unknown> | null;
}

type Entry = Omit<ClaimErrorInfo, "details">;
const entry = (category: ClaimErrorCategory, status: number, retryable: boolean): Entry => ({
  category,
  status,
  retryable,
});

// Maps, not Records: the keys are served, and "constructor" must not read as a member.
const BY_CODE: ReadonlyMap<string, Entry> = new Map([
  ["payout_balance_short", entry("payout_balance_short", 422, false)],
  ["sweep_below_minimum", entry("sweep_below_minimum", 422, false)],
  ["sweep_nothing_to_move", entry("sweep_nothing_to_move", 422, false)],
  ["sweep_requires_claim", entry("sweep_requires_claim", 409, false)],
]);
const BY_UNAVAILABLE_REASON: ReadonlyMap<string, Entry> = new Map([
  ["payout_balance_unavailable", entry("payout_balance_unavailable", 503, true)],
  ["sweep_balances_unavailable", entry("sweep_balances_unavailable", 503, true)],
  ["sweep_gas_unpriced", entry("sweep_gas_unpriced", 503, true)],
]);

/** Every category {@link classifyClaimError} recognises. */
export const CLAIM_ERROR_CATEGORIES: readonly ClaimErrorCategory[] = [
  ...BY_CODE.keys(),
  ...BY_UNAVAILABLE_REASON.keys(),
] as ClaimErrorCategory[];

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The known claim refusal a failed call carries, or null for a success or anything else. The
 * code is the call's `errorCategory`, else the body's `code`; a `service_unavailable` is
 * classified by its `details.reason`.
 */
export function classifyClaimError(result: CallResult<unknown>): ClaimErrorInfo | null {
  if (result.ok) return null;
  const body = record(result.body);
  const code =
    typeof result.errorCategory === "string"
      ? result.errorCategory
      : typeof body?.code === "string"
        ? body.code
        : undefined;
  if (code === undefined) return null;
  const details = record(body?.details);
  const known =
    code === "service_unavailable"
      ? typeof details?.reason === "string"
        ? BY_UNAVAILABLE_REASON.get(details.reason)
        : undefined
      : BY_CODE.get(code);
  return known ? { ...known, details } : null;
}
