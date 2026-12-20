/**
 * Stealth claim refusals a host branches on (`CallResult.errorCategory` from
 * `prepareStealthClaim` / `submitStealthClaim`), for the full-balance claim and the full
 * sweep (Riddler item 535). The category is the contract; the prose is not.
 */

import type { CallResult } from "./transport/client.js";

export type ClaimErrorCategory =
  | "payout_balance_short"
  | "sweep_requires_claim"
  | "sweep_below_minimum"
  | "sweep_nothing_to_move"
  | "sweep_balances_unavailable";

export interface ClaimErrorInfo {
  category: ClaimErrorCategory;
  /** The HTTP status Riddler answers it with. */
  status: number;
  /** Asking again unchanged can succeed. */
  retryable: boolean;
}

// A Map, not a Record: the key is served, and "constructor" must not read as a member.
const CLAIM_ERRORS: ReadonlyMap<string, ClaimErrorInfo> = new Map(
  (
    [
      // fullBalance: the account holds less than the announced amount.
      ["payout_balance_short", 422, false],
      // A sweep is only for an account whose payout was already claimed.
      ["sweep_requires_claim", 409, false],
      // The balances are worth less than the sponsored sweep costs.
      ["sweep_below_minimum", 422, false],
      // Every balance is zero.
      ["sweep_nothing_to_move", 422, false],
      // The server could not read the balances; transient.
      ["sweep_balances_unavailable", 503, true],
    ] as const
  ).map(([category, status, retryable]) => [category, { category, status, retryable }]),
);

/** Every category {@link classifyClaimError} recognises. */
export const CLAIM_ERROR_CATEGORIES: readonly ClaimErrorCategory[] = [
  ...CLAIM_ERRORS.keys(),
] as ClaimErrorCategory[];

/**
 * The known claim refusal a failed call carries, or null for a success, an unknown category
 * or none. An unknown category is not retryable by default; the caller decides.
 */
export function classifyClaimError(result: CallResult<unknown>): ClaimErrorInfo | null {
  if (result.ok || typeof result.errorCategory !== "string") return null;
  return CLAIM_ERRORS.get(result.errorCategory) ?? null;
}
