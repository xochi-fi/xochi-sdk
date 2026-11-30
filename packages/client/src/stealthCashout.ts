/**
 * Stealth cash-out through Peer (`settlement_type: "peer_offramp"`): the wire contract of
 * `POST /api/stealth/cashout/{prepare,submit,status,cancel}` (Riddler cash-out API v1 and its
 * Worker clarifications), the status vocabulary, and the order lifecycle as a pure state
 * machine, `cashoutUpdate(model, msg)`.
 *
 * Riddler is the Peer maker. The source is the announced stealth account; the connected wallet
 * is never the source, never signs, and never appears in a request. Unsold funds return to a
 * fresh stealth address of the user's own meta-address, which the quote commits to
 * (`refundMetaAddressHash`) and `@xochi/signer`'s `verifyPreparedCashout` holds to the one the
 * client sent.
 *
 * Status comes from Riddler (`status`), never from wallet receipts. Idempotency keys are
 * random lowercase bytes32, one per phase (approve, execute, cancel), held in the model so an
 * exact retry reuses its key.
 */

import { z } from "zod";
import type {
  CashoutTypedData,
  PrepareCashoutProof,
  PreparedCashout,
  SignedCashoutApprove,
  VerifiedCashout,
} from "@xochi/signer";

export const CASHOUT_PATHS = {
  prepare: "/api/stealth/cashout/prepare",
  submit: "/api/stealth/cashout/submit",
  status: "/api/stealth/cashout/status",
  cancel: "/api/stealth/cashout/cancel",
  /** GET: advisory discovery; prepare revalidates. */
  rails: "/api/stealth/cashout/rails",
} as const;

/** Peer runs on Base; a cash-out spends Ethereum or Base USDC. */
export const CASHOUT_ORIGIN_CHAIN_IDS: readonly number[] = [1, 8453];

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** What the user chose. No wallet field: the connected wallet is never part of a cash-out. */
export interface CashoutPrepareInput {
  originChainId: number;
  /** The announced funded account (P' for eip7702, the counterfactual for legacy). */
  stealthAddress: string;
  originToken: string;
  originAmount: bigint | string;
  rail: string;
  currency: string;
  /** Fiat major units per USDC x 10^8. */
  minRate: bigint | string;
  /** The user's own 66-byte meta-address. */
  refundMetaAddress: string;
  payeeAccount: string;
}

export interface CashoutPrepareBody {
  origin_chain_id: string;
  stealth_address: string;
  origin_token: string;
  origin_amount: string;
  rail: string;
  currency: string;
  min_rate: string;
  refund_meta_address: string;
  payee_setup: { account: string };
  prepare_proof: PrepareCashoutProof;
}

/** The prepare body, exactly the contract's fields. */
export function buildCashoutPrepareBody(
  input: CashoutPrepareInput,
  proof: PrepareCashoutProof,
): CashoutPrepareBody {
  return {
    origin_chain_id: String(input.originChainId),
    stealth_address: input.stealthAddress.toLowerCase(),
    origin_token: input.originToken.toLowerCase(),
    origin_amount: String(input.originAmount),
    rail: input.rail,
    currency: input.currency,
    min_rate: String(input.minRate),
    refund_meta_address: input.refundMetaAddress.toLowerCase(),
    payee_setup: { account: input.payeeAccount },
    prepare_proof: proof,
  };
}

export type CashoutSubmitBody =
  | {
      phase: "approve";
      order_id: string;
      quote_id: string;
      idempotency_key: string;
      execute_signature: string;
      approve: SignedCashoutApprove;
    }
  | {
      phase: "execute";
      order_id: string;
      quote_id: string;
      idempotency_key: string;
      execute_signature: string;
      permit2_signature: string;
    };

export interface CashoutStatusBody {
  order_id: string;
  status_token: string;
}

export interface CashoutCancelBody {
  order_id: string;
  idempotency_key: string;
  cancel_signature: string;
}

const IDEMPOTENCY_KEY = /^0x[0-9a-f]{64}$/;

/** A random lowercase bytes32 idempotency key. */
export function newCashoutIdempotencyKey(
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (b) => crypto.getRandomValues(b),
): string {
  const bytes = random(new Uint8Array(32));
  if (bytes.length !== 32) throw new Error("an idempotency key is 32 random bytes");
  return "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export const CASHOUT_STATUSES = [
  "awaiting_approval",
  "funding",
  "listing_delayed",
  "awaiting_buyer",
  "matched",
  "on_hold",
  "return_pending",
  "delivered",
  "returned",
  "partially_delivered",
  "cancelled",
  "expired",
] as const;
export type CashoutStatus = (typeof CASHOUT_STATUSES)[number];

/** No further change: the order is closed. */
export const TERMINAL_CASHOUT_STATUSES: ReadonlySet<CashoutStatus> = new Set([
  "delivered",
  "returned",
  "partially_delivered",
  "cancelled",
  "expired",
]);

/** The stable error codes (`error`) in the `{error, message, details?}` envelope. */
export const CASHOUT_ERRORS = [
  "unauthorized",
  "invalid_authorization",
  "not_found",
  "idempotency_conflict",
  "approval_pending",
  "approval_failed",
  "cancel_unavailable",
  "quote_expired",
  "validation_failed",
  "rail_unavailable",
  "amount_out_of_range",
  "rate_limit_exceeded",
  "feature_disabled",
  "service_unavailable",
] as const;
export type CashoutError = (typeof CASHOUT_ERRORS)[number];

const uintString = z.string().regex(/^(0|[1-9][0-9]*)$/);
const typedData = z
  .object({
    domain: z.record(z.string(), z.unknown()),
    types: z.record(z.string(), z.unknown()),
    primaryType: z.string(),
    message: z.record(z.string(), z.unknown()),
  })
  .transform((v) => v as CashoutTypedData);

const statusWire = z.object({
  order_id: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  status: z.string(),
  approval_state: z.string(),
  execution_ready: z.boolean(),
  updated_at: z.union([z.string(), z.number()]),
  cancel_available: z.boolean(),
  funded_usdc: uintString.optional(),
  filled_usdc: uintString.optional(),
  returned_usdc: uintString.optional(),
  open_usdc: uintString.optional(),
  refund_receipts: z
    .array(
      z.object({
        chain_id: z.union([z.string(), z.number()]),
        token: z.string(),
        amount: uintString,
        transaction_hash: z.string(),
      }),
    )
    .optional(),
  cancel_challenge: typedData.optional(),
  status_token: z.string().min(1).optional(),
});

export const CASHOUT_APPROVAL_STATES = [
  "not_required",
  "awaiting_signature",
  "pending",
  "confirmed",
  "failed",
  "expired",
  "closed",
] as const;
export type CashoutApprovalState = (typeof CASHOUT_APPROVAL_STATES)[number];

/** Approval for this quote is over and did not succeed: no execute can follow. */
export const TERMINAL_APPROVAL_STATES: ReadonlySet<CashoutApprovalState> = new Set([
  "failed",
  "expired",
  "closed",
]);

export interface CashoutRefundReceipt {
  chainId: number;
  token: string;
  amount: bigint;
  transactionHash: string;
}

/** A parsed status reply (submit, status or cancel). */
export interface CashoutStatusView {
  orderId: string;
  /** `unknown` for a status this build does not model: keep polling. */
  status: CashoutStatus | "unknown";
  wireStatus: string;
  /** `unknown` for a state this build does not model: keep polling, never execute on it. */
  approvalState: CashoutApprovalState | "unknown";
  /**
   * The signal to submit execute (`awaiting_approval` can span both phases, so the coarse
   * status is not).
   */
  executionReady: boolean;
  updatedAt: string;
  cancelAvailable: boolean;
  /** Base accounting, confirmation-backed; null until Base funding is accounted for. */
  fundedUsdc: bigint | null;
  filledUsdc: bigint | null;
  returnedUsdc: bigint | null;
  openUsdc: bigint | null;
  /** Confirmed source-chain returns; never counted in `returnedUsdc`. */
  refundReceipts: CashoutRefundReceipt[];
  /** A renewed challenge; verify it (`verifyCashoutChallenge`) before signing. */
  cancelChallenge: CashoutTypedData | null;
  /** Submit replies only. */
  statusToken: string | null;
  terminal: boolean;
}

const big = (v: string | undefined) => (v === undefined ? null : BigInt(v));

/** Parses a status-shaped reply. Throws on a malformed one. */
export function parseCashoutStatus(body: unknown): CashoutStatusView {
  const w = statusWire.parse(body);
  const status = (CASHOUT_STATUSES as readonly string[]).includes(w.status)
    ? (w.status as CashoutStatus)
    : "unknown";
  return {
    orderId: w.order_id.toLowerCase(),
    status,
    wireStatus: w.status,
    approvalState: (CASHOUT_APPROVAL_STATES as readonly string[]).includes(w.approval_state)
      ? (w.approval_state as CashoutApprovalState)
      : "unknown",
    executionReady: w.execution_ready,
    updatedAt: String(w.updated_at),
    cancelAvailable: w.cancel_available,
    fundedUsdc: big(w.funded_usdc),
    filledUsdc: big(w.filled_usdc),
    returnedUsdc: big(w.returned_usdc),
    openUsdc: big(w.open_usdc),
    refundReceipts: (w.refund_receipts ?? []).map((r) => ({
      chainId: Number(r.chain_id),
      token: r.token,
      amount: BigInt(r.amount),
      transactionHash: r.transaction_hash,
    })),
    cancelChallenge: w.cancel_available ? (w.cancel_challenge ?? null) : null,
    statusToken: w.status_token ?? null,
    terminal: status !== "unknown" && TERMINAL_CASHOUT_STATUSES.has(status),
  };
}

// ---------------------------------------------------------------------------
// Discovery (GET /rails)
// ---------------------------------------------------------------------------

/** One eligible corridor. Base USDC atomic amounts; advisory only. */
export interface CashoutRail {
  rail: string;
  currency: string;
  minBucketAmount: bigint;
  maxBucketAmount: bigint;
  /** Ascending, within the bounds. */
  buckets: bigint[];
  /** Fiat per USDC x 10^8, or null when none is observed. */
  indicativeRate: bigint | null;
  /** Unix seconds. */
  observedAt: number;
}

const railWire = z.object({
  rail: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/),
  min_bucket_amount: uintString,
  max_bucket_amount: uintString,
  buckets: z.array(uintString),
  indicative_rate: uintString.nullable(),
  observed_at: uintString,
});

/**
 * Parses `GET /api/stealth/cashout/rails`. A malformed entry (bounds out of order, buckets
 * unsorted or out of bounds) is dropped rather than shown; a malformed body throws.
 */
export function parseCashoutRails(body: unknown): CashoutRail[] {
  const { rails } = z.object({ rails: z.array(z.unknown()) }).parse(body);
  return rails.flatMap((entry) => {
    const parsed = railWire.safeParse(entry);
    if (!parsed.success) return [];
    const w = parsed.data;
    const min = BigInt(w.min_bucket_amount);
    const max = BigInt(w.max_bucket_amount);
    const buckets = w.buckets.map(BigInt);
    const ordered = buckets.every(
      (b, i) => b >= min && b <= max && (i === 0 || b >= buckets[i - 1]!),
    );
    if (min === 0n || min > max || !ordered) return [];
    return [
      {
        rail: w.rail,
        currency: w.currency,
        minBucketAmount: min,
        maxBucketAmount: max,
        buckets,
        indicativeRate: w.indicative_rate === null ? null : BigInt(w.indicative_rate),
        observedAt: Number(w.observed_at),
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

export type CashoutPhase =
  | "idle"
  | "preparing"
  | "review"
  | "approving"
  | "executing"
  | "tracking"
  | "cancelling"
  | "closed"
  | "refused"
  | "failed";

export interface CashoutModel {
  phase: CashoutPhase;
  prepared: PreparedCashout | null;
  verified: VerifiedCashout | null;
  /** This order's id, lowercase: from the prepare, or from a resumed record. */
  orderId: string | null;
  /** Secret: scoped to one order, safe to persist. */
  statusToken: string | null;
  status: CashoutStatusView | null;
  /** One key per phase, kept for exact retries. */
  keys: { approve: string | null; execute: string | null; cancel: string | null };
  /** Why the client refused to sign (a failed check). Server codes go in `error`. */
  refusal: string | null;
  error: CashoutError | "unknown_error" | null;
}

export const initialCashoutModel: CashoutModel = {
  phase: "idle",
  prepared: null,
  verified: null,
  orderId: null,
  statusToken: null,
  status: null,
  keys: { approve: null, execute: null, cancel: null },
  refusal: null,
  error: null,
};

/** `give_up`: the host stopped retrying or polling (attempts or the quote ran out). */
export type CashoutMsg =
  | { type: "prepare" }
  | { type: "prepared"; prepared: PreparedCashout; verified: VerifiedCashout }
  | { type: "refused"; reason: string }
  /** The user confirmed the review; keys are minted here, before any submit. */
  | { type: "confirm"; keys: { approve: string; execute: string } }
  | { type: "approved"; reply: CashoutStatusView }
  | { type: "executed"; reply: CashoutStatusView }
  | { type: "status"; reply: CashoutStatusView }
  | { type: "cancel"; key: string }
  | { type: "cancelled"; reply: CashoutStatusView }
  | { type: "server_error"; code: string }
  | { type: "give_up" }
  | { type: "reset" }
  /**
   * Resume tracking an order after a reload from a persisted record: its id and status
   * token. Signing state is gone, so it resumes in `tracking` only.
   */
  | { type: "resume"; orderId: string; statusToken: string };

const asError = (code: string): CashoutModel["error"] =>
  (CASHOUT_ERRORS as readonly string[]).includes(code) ? (code as CashoutError) : "unknown_error";

/** Errors that leave the phase as it was: retry the same body (same key) later. */
/**
 * Codes that leave the phase as it was: resend the same body (same key) later. The one list;
 * hosts import it. A transport failure (timeout, 502/504) is `service_unavailable`: the request
 * may have landed, so it is retried, never read as a refusal.
 */
export const RETRYABLE_CASHOUT_ERRORS: ReadonlySet<string> = new Set([
  "approval_pending",
  "rate_limit_exceeded",
  "service_unavailable",
]);
const RETRYABLE = RETRYABLE_CASHOUT_ERRORS;

const wrongOrder = (model: CashoutModel, reply: CashoutStatusView) =>
  model.orderId !== null && reply.orderId !== model.orderId;

/**
 * While approving: execute only on `execution_ready`; a terminal approval state ends the
 * order for this quote (`expired` as `quote_expired`, the rest as `approval_failed`); anything
 * else keeps waiting (the host polls status with the token).
 */
function awaitApproval(model: CashoutModel, reply: CashoutStatusView): CashoutModel {
  // A reply for another order says nothing about this one: stop rather than wait forever.
  if (wrongOrder(model, reply)) return { ...model, phase: "failed", error: "unknown_error" };
  const next = track(model, reply);
  if (reply.terminal) return { ...next, phase: "closed" };
  if (reply.approvalState !== "unknown" && TERMINAL_APPROVAL_STATES.has(reply.approvalState)) {
    return {
      ...next,
      phase: "failed",
      error: reply.approvalState === "expired" ? "quote_expired" : "approval_failed",
    };
  }
  return { ...next, phase: reply.executionReady ? "executing" : "approving" };
}

/**
 * The stable code from a failed call. The contract envelope is `{error: <code>, message}`, so
 * a bare-code `error` wins; a `cashout_`-prefixed `error_category` is the fallback for an older
 * Worker. With neither, a missing HTTP status or a 502/504 is a transport failure
 * (`service_unavailable`, retryable); anything else is `unknown_error`.
 */
export function cashoutErrorCode(
  error: string,
  errorCategory?: string,
  httpStatus?: number,
): string {
  if (/^[a-z_]{1,64}$/.test(error)) return error.replace(/^cashout_/, "");
  if (errorCategory?.startsWith("cashout_")) return errorCategory.slice("cashout_".length);
  if (httpStatus === undefined || httpStatus === 502 || httpStatus === 504) {
    return "service_unavailable";
  }
  return "unknown_error";
}

function track(model: CashoutModel, reply: CashoutStatusView): CashoutModel {
  if (wrongOrder(model, reply)) {
    // A reply for another order is not this order's status.
    return { ...model, error: "unknown_error" };
  }
  return {
    ...model,
    status: reply,
    statusToken: reply.statusToken ?? model.statusToken,
    phase: reply.terminal ? "closed" : model.phase === "cancelling" ? "cancelling" : "tracking",
    error: null,
  };
}

/** The cash-out lifecycle. Pure; the host performs the calls each phase names. */
export function cashoutUpdate(model: CashoutModel, msg: CashoutMsg): CashoutModel {
  switch (msg.type) {
    case "reset":
      return initialCashoutModel;
    case "prepare":
      if (model.phase !== "idle" && model.phase !== "refused" && model.phase !== "failed") {
        return model;
      }
      return { ...initialCashoutModel, phase: "preparing" };
    case "prepared":
      if (model.phase !== "preparing") return model;
      return {
        ...model,
        phase: "review",
        prepared: msg.prepared,
        verified: msg.verified,
        orderId: msg.prepared.order_id.toLowerCase(),
      };
    case "resume":
      if (model.phase !== "idle") return model;
      if (!/^0x[0-9a-f]{64}$/.test(msg.orderId) || msg.statusToken.length === 0) return model;
      return {
        ...initialCashoutModel,
        phase: "tracking",
        orderId: msg.orderId,
        statusToken: msg.statusToken,
      };
    case "refused":
      if (model.phase !== "preparing") return model;
      return { ...model, phase: "refused", refusal: msg.reason };
    case "confirm": {
      if (model.phase !== "review" || !model.verified) return model;
      const { approve, execute } = msg.keys;
      if (!IDEMPOTENCY_KEY.test(approve) || !IDEMPOTENCY_KEY.test(execute) || approve === execute) {
        return model;
      }
      return {
        ...model,
        phase: model.verified.approve ? "approving" : "executing",
        keys: { ...model.keys, approve: model.verified.approve ? approve : null, execute },
      };
    }
    case "approved":
      if (model.phase !== "approving") return model;
      return awaitApproval(model, msg.reply);
    case "executed":
      if (model.phase !== "executing") return model;
      return track(model, msg.reply);
    case "status":
      if (model.phase === "approving") return awaitApproval(model, msg.reply);
      if (model.phase !== "tracking" && model.phase !== "cancelling") return model;
      return track(model, msg.reply);
    case "cancel":
      if (model.phase !== "tracking" || !model.status?.cancelAvailable) return model;
      if (!IDEMPOTENCY_KEY.test(msg.key)) return model;
      return {
        ...model,
        phase: "cancelling",
        // The host picks the key: the same one only to resend the same signed cancel; a
        // renewed challenge is new content and needs a new key (else 409 idempotency_conflict).
        keys: { ...model.keys, cancel: msg.key },
      };
    case "cancelled":
      if (model.phase !== "cancelling") return model;
      return { ...track(model, msg.reply), phase: msg.reply.terminal ? "closed" : "tracking" };
    case "give_up":
      if (model.phase !== "approving" && model.phase !== "executing") return model;
      // Unknown outcome: keep the token for status, but end the signing flow.
      return { ...model, phase: model.statusToken ? "tracking" : "failed", error: "unknown_error" };
    case "server_error": {
      const error = asError(msg.code);
      // A cancel that did not land, retryable or not, leaves the order as it was: back to
      // tracking, where the user can cancel again.
      if (model.phase === "cancelling") return { ...model, phase: "tracking", error };
      if (RETRYABLE.has(msg.code)) return { ...model, error };
      if (model.phase === "tracking") return { ...model, error };
      return { ...model, phase: "failed", error };
    }
  }
}

/** The submit body for the current phase, from the model and the stealth-key signatures. */
export function cashoutSubmitBody(
  model: CashoutModel,
  signed: {
    executeSignature: string;
    permit2Signature: string;
    approve: SignedCashoutApprove | null;
  },
): CashoutSubmitBody | null {
  const p = model.prepared;
  if (!p) return null;
  const ids = { order_id: p.order_id.toLowerCase(), quote_id: p.quote_id.toLowerCase() };
  if (model.phase === "approving" && model.keys.approve && signed.approve) {
    return {
      phase: "approve",
      ...ids,
      idempotency_key: model.keys.approve,
      execute_signature: signed.executeSignature,
      approve: signed.approve,
    };
  }
  if (model.phase === "executing" && model.keys.execute) {
    return {
      phase: "execute",
      ...ids,
      idempotency_key: model.keys.execute,
      execute_signature: signed.executeSignature,
      permit2_signature: signed.permit2Signature,
    };
  }
  return null;
}
