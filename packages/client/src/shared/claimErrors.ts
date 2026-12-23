// Extracted from MIT-licensed @xochi/shared (Xochi Contributors, 2025-2026).
// See the package LICENSE.

import { z } from "zod";

/**
 * The Worker's `error_category` values on /api/stealth/claim/{prepare,submit}:
 * `@xochi/shared` `CLAIM_ERROR_CATEGORIES`, in its order. The Worker's
 * `error_category` description (`WorkerErrorBodySchema`) says what each means.
 * Permanent for the payment: `no_claimable_settlement`, `not_claimable`,
 * `already_claimed`, `claim_unsupported`, `claim_record_invalid`,
 * `claim_chain_unsupported`, and `claim_store_failed` (Riddler #1665: the prepare
 * could not be recorded; `@xochi/shared` adds it in lockstep). Retryable as is: `claim_rate_limited`,
 * `claim_service_unavailable`, `claim_pending` (poll the same op).
 *
 * Full-balance claim and full sweep (Riddler item 535; `@xochi/shared` must add them in
 * lockstep): `claim_payout_balance_short` (422; the account holds less than the announced
 * amount, rescan), `claim_sweep_requires_claim` (409; no recorded claim, or the account is
 * not deployed / `address(P')` not delegated: claim first), `claim_sweep_below_minimum`
 * (422), `claim_sweep_nothing_to_move` (422) are permanent for the account as it stands;
 * `claim_sweep_unavailable` (503; a balance or gas-price read failed) is retryable. The first
 * and third carry `details` ({@link ClaimRefusalDetailsSchema}); `classifyClaimError` reads
 * them.
 */
export const CLAIM_ERROR_CATEGORIES = z.enum([
  "no_claimable_settlement",
  "not_claimable",
  "already_claimed",
  "claim_not_prepared",
  "claim_expired",
  "claim_rate_limited",
  "claim_service_unavailable",
  "claim_pending",
  "claim_op_refused",
  "claim_unsupported",
  "claim_record_invalid",
  "claim_reverted",
  "claim_not_indexed",
  "claim_chain_unsupported",
  "claim_unavailable",
  "claim_payout_balance_short",
  "claim_sweep_requires_claim",
  "claim_sweep_below_minimum",
  "claim_sweep_nothing_to_move",
  "claim_sweep_unavailable",
  "claim_store_failed",
]);
export type ClaimErrorCategory = z.infer<typeof CLAIM_ERROR_CATEGORIES>;

const DECIMAL_UNITS = z.string().regex(/^(0|[1-9][0-9]*)$/);
const DECIMAL_USD = z.string().regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/);

/**
 * The `details` the Worker passes through verbatim from Riddler on two item 535 refusals:
 * `claim_payout_balance_short` carries `balance` and `to_amount` (decimal base units of the
 * payout token), `claim_sweep_below_minimum` carries `value_usd` and `min_usd` (decimal USD,
 * two places). Display only: none of them is a balance the client may act on.
 */
export const ClaimRefusalDetailsSchema = z.union([
  z.object({ balance: DECIMAL_UNITS, to_amount: DECIMAL_UNITS }).strict(),
  z.object({ value_usd: DECIMAL_USD, min_usd: DECIMAL_USD }).strict(),
]);
export type ClaimRefusalDetails = z.infer<typeof ClaimRefusalDetailsSchema>;
