/**
 * The full-balance claim and full sweep refusals (Riddler item 535) as the client sees them:
 * from the Xochi Worker, never from Riddler. The Worker rewraps Riddler's codes into its
 * `error_category` vocabulary (`CLAIM_ERROR_CATEGORIES`, `shared/claimErrors.ts`) and passes
 * the display `details` through:
 *
 * | Worker `error_category`        | status | Riddler                                            | `details`              |
 * |--------------------------------|--------|----------------------------------------------------|------------------------|
 * | `claim_payout_balance_short`   | 422    | `payout_balance_short`                             | `balance`, `to_amount` |
 * | `claim_sweep_requires_claim`   | 409    | `sweep_requires_claim`                             | none                   |
 * | `claim_sweep_below_minimum`    | 422    | `sweep_below_minimum`                              | `value_usd`, `min_usd` |
 * | `claim_sweep_nothing_to_move`  | 422    | `sweep_nothing_to_move`                            | none                   |
 * | `claim_sweep_unavailable`      | 503    | `service_unavailable` with `details.reason` one of `payout_balance_unavailable`, `sweep_balances_unavailable`, `sweep_gas_unpriced` | none (`Retry-After`) |
 *
 * The category is the contract; the prose is not.
 */

import type { CallResult } from "./transport/client.js";
import {
  ClaimRefusalDetailsSchema,
  type ClaimErrorCategory,
  type ClaimRefusalDetails,
} from "./shared/claimErrors.js";

/** The item 535 subset of {@link ClaimErrorCategory}. */
export type SweepClaimErrorCategory = Extract<
  ClaimErrorCategory,
  | "claim_payout_balance_short"
  | "claim_sweep_requires_claim"
  | "claim_sweep_below_minimum"
  | "claim_sweep_nothing_to_move"
  | "claim_sweep_unavailable"
>;

export interface SweepClaimError {
  category: SweepClaimErrorCategory;
  /** Asking again unchanged can succeed: only `claim_sweep_unavailable`. */
  retryable: boolean;
  /**
   * The Worker's pass-through `details` when it carries the shape this category names, else
   * null. Display only.
   */
  details: ClaimRefusalDetails | null;
}

// A Map, not a Record: the key is served, and "constructor" must not read as a member.
const SWEEP_CLAIM_ERRORS: ReadonlyMap<string, { retryable: boolean; details: string | null }> =
  new Map([
    ["claim_payout_balance_short", { retryable: false, details: "balance" }],
    ["claim_sweep_requires_claim", { retryable: false, details: null }],
    ["claim_sweep_below_minimum", { retryable: false, details: "value_usd" }],
    ["claim_sweep_nothing_to_move", { retryable: false, details: null }],
    ["claim_sweep_unavailable", { retryable: true, details: null }],
  ]);

/**
 * The item 535 refusal a failed `prepareStealthClaim` / `submitStealthClaim` carries, read
 * from the Worker's `error_category` (`CallResult.errorCategory`) and its body's `details`;
 * null for a success or any other category (the rest of `CLAIM_ERROR_CATEGORIES` keeps its
 * existing handling).
 */
export function classifyClaimError(result: CallResult<unknown>): SweepClaimError | null {
  if (result.ok || typeof result.errorCategory !== "string") return null;
  const known = SWEEP_CLAIM_ERRORS.get(result.errorCategory);
  if (!known) return null;
  let details: ClaimRefusalDetails | null = null;
  if (known.details !== null) {
    const body = result.body;
    const raw =
      typeof body === "object" && body !== null ? (body as Record<string, unknown>).details : null;
    const parsed = ClaimRefusalDetailsSchema.safeParse(raw);
    if (parsed.success && known.details in parsed.data) details = parsed.data;
  }
  return {
    category: result.errorCategory as SweepClaimErrorCategory,
    retryable: known.retryable,
    details,
  };
}
