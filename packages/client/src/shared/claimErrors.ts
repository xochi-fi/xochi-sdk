// Extracted from MIT-licensed @xochi/shared (Xochi Contributors, 2025-2026).
// See the package LICENSE.

import { z } from "zod";

/**
 * The Worker's `error_category` values on /api/stealth/claim/{prepare,submit}:
 * `@xochi/shared` `CLAIM_ERROR_CATEGORIES`, in its order. The Worker's
 * `error_category` description (`WorkerErrorBodySchema`) says what each means.
 * Permanent for the payment: `no_claimable_settlement`, `not_claimable`,
 * `already_claimed`, `claim_unsupported`, `claim_record_invalid`,
 * `claim_chain_unsupported`. Retryable as is: `claim_rate_limited`,
 * `claim_service_unavailable`, `claim_pending` (poll the same op).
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
]);
export type ClaimErrorCategory = z.infer<typeof CLAIM_ERROR_CATEGORIES>;
