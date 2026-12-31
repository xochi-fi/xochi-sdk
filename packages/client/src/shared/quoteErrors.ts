/** What a quote refusal reads when it gives no reason this client knows. */
export const UNEXPLAINED_REFUSAL = "This trade could not be quoted.";
/** What a quote reads when only a connected wallet can ask for it. */
export const NEEDS_WALLET = "Connect a wallet to quote this route";
const BUSY = "The quote service is busy. Try again shortly.";
const AUTH = "Authentication required to quote this route.";
const NO_LIQUIDITY = "Not enough liquidity for this route.";
export const ROUTE_UNAVAILABLE = "This route is not available right now.";

/** The public category vocabulary and its client-owned copy. */
const MESSAGES: ReadonlyMap<string, string> = new Map([
  ["amount_too_small", "Amount too small for this route."],
  ["amount_below_floor", "Amount too small for this route."],
  ["amount_too_large", "Amount too large for this route. Try a smaller amount."],
  ["amount_above_cap", "Amount too large for this route. Try a smaller amount."],
  ["auth", AUTH],
  ["auth_expired", AUTH],
  ["auth_invalid", AUTH],
  ["wallet_auth_required", AUTH],
  ["wallet_mismatch", AUTH],
  ["high_fee_review_expired", "High-fee review expired. Get a new quote."],
  ["high_fee_review_invalid", "High-fee review is no longer valid. Get a new quote."],
  ["conversion_unavailable", "A current price could not be verified. Try again shortly."],
  ["gas_floor_unpriced", BUSY],
  ["inventory_unverified", BUSY],
  ["quote_holds_exhausted", BUSY],
  ["idempotency_key_in_flight", BUSY],
  ["idempotency_unavailable", BUSY],
  ["pre_positioning", "Liquidity is being replenished for this route."],
  ["insufficient_liquidity", NO_LIQUIDITY],
  ["no_liquidity", NO_LIQUIDITY],
  ["insufficient_funds", "Your balance is too low for this amount."],
  ["invalid_request", "The quote request was rejected."],
  ["quote_expired", "This quote expired. Get a new quote."],
  ["solver_timeout", "The quote timed out. Try again."],
  ["route_unsupported", ROUTE_UNAVAILABLE],
  ["pair_unsupported", "That pair is not supported. Pick a different pair."],
  ["settlement_type_unavailable", "This settlement mode is unavailable."],
  ["origin_pull_amount_mismatch", UNEXPLAINED_REFUSAL],
  ["served_payout_mismatch", UNEXPLAINED_REFUSAL],
  ["stealth_factory_untrusted", ROUTE_UNAVAILABLE],
  ["refund_address_invalid", "Enter a valid refund address."],
  ["tag_unresolved", "This zk.money tag could not be found."],
  ["tag_resolution_unavailable", "The zk.money tag could not be looked up. Try again shortly."],
  ["tag_destination_unsupported", ROUTE_UNAVAILABLE],
  ["recipient_not_preapproved", ROUTE_UNAVAILABLE],
  ["recipient_is_solver", ROUTE_UNAVAILABLE],
  ["canton_solver_requires_escrow", ROUTE_UNAVAILABLE],
  ["canton_destination_not_live", ROUTE_UNAVAILABLE],
  ["escrow_refused", ROUTE_UNAVAILABLE],
  ["unknown", UNEXPLAINED_REFUSAL],
]);

/** Quote failures expose only recognized structured values and client-owned text. */
export function quoteErrorFields(
  record:
    | {
        error_category?: unknown;
        code?: unknown;
        detail?: unknown;
        high_fee_acknowledgement_token?: unknown;
      }
    | undefined,
  status?: number,
  hasRetryAfter = false,
): { errorCategory?: string; error: string } {
  const served = record?.error_category;
  let errorCategory =
    typeof served === "string" &&
    served !== record?.high_fee_acknowledgement_token &&
    MESSAGES.has(served)
      ? served
      : undefined;
  if (
    errorCategory === "insufficient_liquidity" ||
    (!errorCategory && status === 503 && record?.code === "insufficient_liquidity")
  ) {
    errorCategory = "no_liquidity";
  }
  if (
    status === 503 &&
    errorCategory === "no_liquidity" &&
    hasRetryAfter &&
    (record?.detail === "pre_positioning" ||
      (typeof record?.detail === "string" && record.detail.startsWith("pre_positioning:")))
  ) {
    errorCategory = "pre_positioning";
  }
  if (!errorCategory && status === 503 && record?.detail === "request timed out") {
    errorCategory = "solver_timeout";
  }
  const fallback =
    status === 429
      ? "Too many quote requests. Try again shortly."
      : status === 401
        ? AUTH
        : status === 503
          ? BUSY
          : UNEXPLAINED_REFUSAL;
  return { errorCategory, error: (errorCategory && MESSAGES.get(errorCategory)) || fallback };
}
