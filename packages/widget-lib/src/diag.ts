/**
 * `diag:failure`: a coded report of where a user flow failed or stalled, for a
 * host that asked for it (`createXochiWidget({ failureEvents: true })`).
 *
 * Every field is drawn from a closed vocabulary below and rebuilt from those
 * lists on both ends of the bridge, so the event can carry no identifier,
 * address, hash, reference, exact amount or free text: an unknown value is not
 * truncated or passed through, the whole event is refused. A failure whose
 * cause has no code here is reported as `other`.
 *
 * - `kind`: `failure` (an attempt failed) or `stuck` (a dead-end or blocked
 *   view was shown).
 * - `flow` / `stage`: where (`DIAG_STAGES[flow]` lists the stages of a flow).
 * - `code`: what, from `DIAG_CODES`.
 * - `chainId`: optional, only a chain in `DIAG_CHAIN_IDS`.
 * - `amountBucket`: optional, swap and deposit only: the index into
 *   `DIAG_AMOUNT_BUCKETS` of the order's USD value at live prices, never the
 *   amount itself. Omitted when no live price is known.
 * - Neither `chainId` nor `amountBucket` on a code in `DIAG_ONCHAIN_CODES`.
 */

import { isRecord } from "./internal.js";

export const DIAG_KINDS = ["failure", "stuck"] as const;
export type DiagKind = (typeof DIAG_KINDS)[number];

export const DIAG_STAGES = {
  swap: ["quote", "sign", "execute", "settle"],
  deposit: ["route"],
  buy: ["rails", "review", "pay", "resume"],
  cashout: ["rails", "review", "pay", "resume"],
  send: ["review", "switch", "approve", "confirm"],
  claim: ["scan", "prepare", "submit"],
  canton: ["connect"],
  wallet: ["connect", "switch_chain"],
  report: ["submit"],
} as const satisfies Record<string, readonly string[]>;
export type DiagFlow = keyof typeof DIAG_STAGES;
export type DiagStage<F extends DiagFlow = DiagFlow> = (typeof DIAG_STAGES)[F][number];
export const DIAG_FLOWS = Object.keys(DIAG_STAGES) as DiagFlow[];

/**
 * Every code a widget event may carry. Swap codes are `@xochi/client`
 * `FailureKind`s; ramp codes are ramp/1 availability states and recovery
 * codes; the rest name widget states. Grouped for reading only: any flow may
 * use any code.
 */
export const DIAG_CODES = [
  // Swap and deposit (`FailureKind`, plus endings the machine words itself).
  "auth",
  "in_doubt",
  "no_liquidity",
  "wallet_rejected",
  "insufficient_funds",
  "network",
  "busy",
  "pricing_unavailable",
  "solver_timeout",
  "request_rejected",
  "quote_expired",
  "token_unresolved",
  "pair_unsupported",
  "route_unsupported",
  "settlement_unavailable",
  "amount_too_large",
  "amount_too_small",
  "slippage",
  "rate_limited",
  "verification_unavailable",
  "http",
  "declined",
  "unrecognized",
  "may_have_moved",
  "approval_required",
  "payout_mismatch",
  "pull_unpinned",
  "expired",
  "refunded",
  // Ramp rail availability.
  "setup_required",
  "temporarily_unavailable",
  "not_supported",
  "availability_unknown",
  "results_expired",
  "no_offer",
  "lookup_failed",
  // Ramp/1 recovery codes (`RAMP_RECOVERY_CODES`).
  "invalid_request",
  "capabilities_unavailable",
  "capability_unavailable",
  "quote_changed",
  "approval_rejected",
  "provider_declined",
  "provider_timeout",
  "proof_failed",
  "peer_in_doubt",
  "xochi_in_doubt",
  "route_failed",
  "session_conflict",
  "unsupported_version",
  "internal",
  // Ramp widget states.
  "estimate_expired",
  "estimate_changed",
  "wrong_wallet",
  "wrong_chain",
  "funds_unconfirmed",
  "provider_error",
  "not_submitted",
  "other_wallet",
  "resume_failed",
  "blocked_by_pending",
  "host_pending",
  "host_legacy",
  // Send.
  "reverted",
  "scan_failed",
  // Canton wallet session.
  "unreachable",
  "wrong_network",
  "no_primary",
  "changed",
  "disconnected",
  // Stealth claim (the Worker's claim `error_category` values, and the client's own).
  "no_claimable_settlement",
  "not_claimable",
  "already_claimed",
  "claim_not_prepared",
  "claim_expired",
  "claim_rate_limited",
  "claim_service_unavailable",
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
  "claim_op_unverified",
  "claim_authority_revoked",
  "claim_keys_mismatch",
  "claim_key_derivation_failed",
  "claim_chain_mismatch",
  "signature_invalid",
  "served_payload_mismatch",
  "wallet_missing",
  "embed_isolated",
  "other",
] as const;
export type DiagCode = (typeof DIAG_CODES)[number];

/**
 * Chains a `chainId` may name: the SDK's supported EVM chains and Tron. The
 * widget's tests pin this list to `@xochi/client`.
 */
export const DIAG_CHAIN_IDS = [1, 10, 100, 137, 4663, 5042, 8453, 42161, 728_126_428] as const;
export type DiagChainId = (typeof DIAG_CHAIN_IDS)[number];

/** USD ranges, by index: [0, 10), [10, 100), [100, 1k), [1k, 10k), [10k, inf). */
export const DIAG_AMOUNT_BUCKETS = ["lt10", "10_100", "100_1k", "1k_10k", "gt10k"] as const;
export type DiagAmountBucket = 0 | 1 | 2 | 3 | 4;
const BUCKET_FLOORS = [10, 100, 1_000, 10_000] as const;

/**
 * Codes whose outcome is public on-chain (a reverted or refunded transaction,
 * a transfer whose result is unknown). An event with one of these carries no
 * `chainId` and no `amountBucket`: with a timestamp, either could match the
 * visit to that transaction.
 */
export const DIAG_ONCHAIN_CODES = [
  "reverted",
  "refunded",
  "in_doubt",
  "may_have_moved",
  "peer_in_doubt",
  "xochi_in_doubt",
  "funds_unconfirmed",
  "route_failed",
] as const satisfies readonly DiagCode[];

/** Whether a code's outcome is public on-chain (see DIAG_ONCHAIN_CODES). */
export function diagCodeIsOnchain(code: string): boolean {
  return (DIAG_ONCHAIN_CODES as readonly string[]).includes(code);
}

/** Flows whose events may carry `amountBucket`. */
export const DIAG_AMOUNT_FLOWS: readonly DiagFlow[] = ["swap", "deposit"];

/** The bucket of a USD value, or undefined for one that is not a finite, non-negative number. */
export function diagAmountBucket(usd: number | null | undefined): DiagAmountBucket | undefined {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return undefined;
  const index = BUCKET_FLOORS.findIndex((floor) => usd < floor);
  return (index === -1 ? 4 : index) as DiagAmountBucket;
}

export type DiagFailureEvent = {
  [F in DiagFlow]: {
    readonly name: "diag:failure";
    readonly kind: DiagKind;
    readonly flow: F;
    readonly stage: DiagStage<F>;
    readonly code: DiagCode;
    readonly chainId?: DiagChainId;
    readonly amountBucket?: DiagAmountBucket;
  };
}[DiagFlow];

const KEYS = new Set(["name", "kind", "flow", "stage", "code", "chainId", "amountBucket"]);

function pick<T>(list: readonly T[], value: unknown): T | undefined {
  return list.find((entry) => entry === value);
}

/**
 * The event rebuilt from its checked fields, or null when any field (or an
 * extra one) is outside the vocabulary. Used by the frame before posting and
 * by the host on receipt.
 */
export function toDiagFailureEvent(value: unknown): DiagFailureEvent | null {
  if (!isRecord(value) || value.name !== "diag:failure") return null;
  if (Object.keys(value).some((key) => !KEYS.has(key))) return null;
  const kind = pick(DIAG_KINDS, value.kind);
  const flow = pick(DIAG_FLOWS, value.flow);
  const code = pick(DIAG_CODES, value.code);
  if (kind === undefined || flow === undefined || code === undefined) return null;
  const stage = pick<string>(DIAG_STAGES[flow], value.stage);
  if (stage === undefined) return null;
  if (diagCodeIsOnchain(code) && (value.chainId !== undefined || value.amountBucket !== undefined))
    return null;
  let chainId: DiagChainId | undefined;
  if (value.chainId !== undefined) {
    chainId = pick(DIAG_CHAIN_IDS, value.chainId);
    if (chainId === undefined) return null;
  }
  let amountBucket: DiagAmountBucket | undefined;
  if (value.amountBucket !== undefined) {
    if (!DIAG_AMOUNT_FLOWS.includes(flow)) return null;
    amountBucket = pick([0, 1, 2, 3, 4] as const, value.amountBucket);
    if (amountBucket === undefined) return null;
  }
  return {
    name: "diag:failure",
    kind,
    flow,
    stage,
    code,
    ...(chainId === undefined ? {} : { chainId }),
    ...(amountBucket === undefined ? {} : { amountBucket }),
  } as DiagFailureEvent;
}
