import { assertFirmPayoutFloor } from "@xochi/signer";
/**
 * Wire shapes and decoders.
 *
 * The worker speaks the canonical snake_case contract (`QuoteResponseSchema` in
 * `@xochi/shared`, `public/openapi.yaml`); everything past this module is
 * camelCase. Decoding happens HERE, once, so the trade widget and `@xochi/sdk`
 * read a quote, an execute result and an intent status through the same code
 * rather than through two mappers that drift.
 */

import { z } from "zod";
import { LIQUIDITY_HINT_BUCKETS_USD } from "../shared/decline.js";
import { quoteErrorFields } from "../shared/quoteErrors.js";
import type {
  ChainId,
  SelectableChainId,
  SettlementType,
  DestinationType,
  FeeBreakdown,
  FeeDenomination,
  Eip712TypedData,
  SettlementOption,
  QuoteResponseWire,
  QuotePreviewResponseWire,
  ExecuteResponseWire,
  IntentStatus,
  REFERRAL_NEUTRAL_NOTE,
} from "../shared/index.js";
import {
  BASE_UNIT_PATTERN,
  ExecuteResponseSchema,
  type ExecutionOrderSchema,
  type MinSaleProceedsSchema,
  HIGH_FEE_ACKNOWLEDGEMENT_TOKEN_PATTERN,
  PROMO_NOT_APPLIED_NOTE,
  PROMO_TIER_BETTER_NOTE,
  QuoteExecutableResponseSchema,
  QuotePreviewResponseSchema,
  QuotePromoSchema,
  QuoteReferralSchema,
  REFERRAL_NOT_APPLIED_NOTE,
  SettlementOptionSchema,
  READ_TOKEN_PATTERN,
  isSettlementType,
  isIntentStatus,
} from "../shared/index.js";

// ============================================================
// Frontend-specific Types
// ============================================================

/** SPEC 0.18 §2.3 `execution_order`. */
export type ExecutionOrder = z.infer<typeof ExecutionOrderSchema>;
/** SPEC 0.18 §3.6 `min_sale_proceeds`, in the wire spelling. */
export type MinSaleProceedsWire = z.infer<typeof MinSaleProceedsSchema>;

/** Full destination specification */
export interface IntentDestination {
  type: DestinationType;
  chainId?: ChainId;
  shielded: boolean;
  /**
   * Recipient address on the destination chain, for a non-EVM settlement (Tron).
   * The user types it; EVM routes settle to the connected wallet and omit it.
   */
  recipientAddress?: string;
  /**
   * The zk.money tag the host entered, for display only. The recipient the
   * quote binds is `QuoteResponse.recipientAddress`.
   */
  recipientTag?: string;
}

// ============================================================
// Quote Request/Response Types
// ============================================================

/** The quote directions the Worker accepts (`/api/intent/quote` `swap_kind`). */
export type QuoteSwapKind = "exact_input" | "exact_output";

export interface QuoteRequest {
  wallet?: string;
  /** Ask for pricing only. Preview quotes cannot be signed or executed. */
  preview?: boolean;
  /** Local cache partition for negotiated quote consumers. */
  expandedQuote?: true;
  /** Idempotency key for one explicit Tron deposit-route allocation. */
  allocationKey?: string;
  /** Single-use token from a high-fee review for this wallet and trade. */
  highFeeAcknowledgementToken?: string;
  // Origin can be non-EVM (Tron deposit route); destination too.
  fromChainId: SelectableChainId;
  toChainId: SelectableChainId;
  fromToken: string;
  toToken: string;
  /**
   * Which amount the request names (item 404): `exact_input` (the default)
   * sends `fromAmount`; `exact_output` sends `outputAmount` and the solver
   * sizes the input, served back as `QuoteResponse.fromAmount`. Exactly one of
   * the two amounts is set, matched to the kind.
   */
  swapKind?: QuoteSwapKind;
  fromAmount?: string;
  outputAmount?: string;
  deadline: number;
  slippageBps: number;
  trustScore?: number;
  settlementPreference: SettlementType;
  /** Recipient on the destination chain (non-EVM routes); omit for EVM. */
  recipientAddress?: string;
  /**
   * zk.money tag (`<tag>.zk.money`), normalised (`normalizeTradeFields`):
   * lowercase `[a-z0-9-]{1,63}`, no `@`. Mutually exclusive with
   * `recipientAddress`; the Worker resolves it and binds the resolved L1
   * address as the intent recipient.
   */
  recipientTag?: string;
  /**
   * Refund destination on the ORIGIN chain, for a deposit-route origin (Tron).
   * Omit for EVM origins, where a refund goes back to the connected wallet.
   * See xochi#358: without it a refund pays the on-chain deposit sender, which
   * strands funds when the deposit came from an exchange.
   */
  refundAddress?: string;
  destination?: IntentDestination;
  /** Stealth meta-address for stealth settlements */
  stealthMetaAddress?: {
    spendingPubKey: string;
    viewingPubKey: string;
    chainId: ChainId;
  };
  /**
   * Referral code, trimmed and uppercase, at most 64 characters.
   * The Worker decides whether it applies; a code it does not apply, malformed
   * or unknown, still quotes, with `referralNote`.
   */
  ref?: string;
  /**
   * Promo code, trimmed and uppercase, at most 64 characters. The
   * Worker resolves it to a discount; a code it cannot use, malformed or
   * unknown, still quotes, at the undiscounted price, with `promoNote`.
   */
  promo?: string;
}

/** Stealth settlement claim info (factory + salt for counterfactual SimpleAccount) */
export interface ClaimInfo {
  factoryAddress: string;
  salt: number;
}

interface QuoteResponseFields {
  success: boolean;
  canSolve: boolean;
  /**
   * Origin base units the quote serves, as the Worker echoed it. On an
   * `exact_output` request this is the solver-sized input: the amount the
   * signed intent, any origin pull and any deposit carry. Absent from a
   * Worker that predates the echo.
   */
  fromAmount?: string;
  toAmount: string;
  minToAmount: string;
  quoteKind?: "firm" | "preview";
  guaranteedToAmount?: string;
  expectedToAmount?: string;
  delivery?: "exact" | "at_least";
  routeCostBps?: number;
  marketImpactBps?: number;
  xochiFee: string;
  xochiFeeRate: string;
  /**
   * All-in cost of this quote in basis points, measured server-side by the same
   * fixed-cost guard that refuses an uneconomical order. Distinct from
   * `xochiFeeRate`, which is the flat schedule rate: this one moves with route
   * and size. Absent when the guard could not run -- render nothing, not zero.
   */
  costBps?: number;
  /** Itemized layer split; absent until the worker/Riddler emit it. */
  feeBreakdown?: FeeBreakdown;
  /**
   * Which token `feeBreakdown`'s layer AMOUNTS are measured in: `"origin"` =
   * from-token base units, `"destination"` = to-token base units.
   *
   * On the wire so the renderer reads the denomination instead of inferring it
   * from which branch produced the breakdown. Formatting a fee with the wrong
   * token's decimals misstates it by the exchange rate (by 10^12 on an
   * 18-decimal origin), and every live route today is 6 decimals on both sides,
   * so the mistake is invisible until it is not.
   *
   * Absent means UNKNOWN, never a default. The worker emits it whenever it
   * forwards a served breakdown and omits it when there is no breakdown.
   */
  feeDenomination?: FeeDenomination;
  estimatedGasCost: string;
  /** Conservative fill-time bound served on the quoted route, in seconds. */
  expectedFillSeconds?: number;
  /**
   * Subscribe capability for this intent's live status + race stream, served
   * once with the quote. TREAT AS A BEARER TOKEN: possession is the entire
   * authorization and the relay replays its recent buffer to each new
   * subscriber. Never log it and never put it in a shared URL.
   *
   * Absent means no stream (an intent quoted before the field existed), which
   * the client must read as "poll only" rather than substituting the intentId.
   * That substitution is the bug this field exists to prevent: the id is public
   * by construction.
   */
  streamTopic?: string;
  expiry: string;
  gasless: boolean;
  gaslessFee?: string;
  paymentMethod?: PaymentMethod;
  eip712Data?: Eip712TypedData;
  /**
   * Origin-pull authorization served by the solver. The user signs this in
   * addition to eip712Data; the signature is sent as pullSignature on execute.
   * Present when the route requires origin collection (erc3009 / permit2).
   */
  pullAuthorization?: Eip712TypedData;
  /**
   * Firm `liquidate_then_pay` only (SPEC 0.18 §2.3): `atomic_sale` or
   * `solver_fronted`. Read by the long-tail checks, never trusted alone.
   */
  executionOrder?: ExecutionOrder;
  /**
   * Firm `liquidate_then_pay` only (SPEC 0.18 §3.6): the committed minimum
   * proceeds, VERBATIM in the wire spelling, for `@xochi/signer`'s
   * `assertLongTailFirmQuote`. Display only what that check returned (its
   * decimals are held to the registry's); take the symbol from the registry.
   */
  minSaleProceeds?: MinSaleProceedsWire;
  /**
   * Non-EVM origin (Tron): the per-intent address the user manually sends
   * TRC-20 to. Mutually exclusive with pullAuthorization. Only ever surfaced to
   * the UI after depositAttestation verifies against the pinned signer.
   */
  depositAddress?: string;
  /** Solver attestation over the deposit binding; verified fail-closed. */
  depositAttestation?: string;
  /** Deposit-acceptance deadline (unix seconds) for a deposit route. */
  depositDeadline?: number;
  /**
   * The RESOLVED settlement type the quote is served under, read from
   * `route.settlement_type`. Distinct from the value REQUESTED: the solver may
   * serve a different one, and the v2 deposit attestation signs the resolved
   * value. Undefined when the solver did not state it, which a deposit route
   * must treat as a refusal rather than assuming "public" -- guessing here would
   * silently diverge from the signed message on every quote.
   */
  settlementType?: SettlementType;
  /**
   * The served `escrow` envelope, verbatim, on a solvable firm quote.
   * Not modelled here: the `@xochi/signer` escrow binding reads it at ingest
   * (`checkSignableQuote` -> `assertEscrowQuoteMatchesRequest`), against the
   * caller's `MachineConfig.escrows` pin. A quote whose `escrow` is anything but
   * absent or `null` and does not bind is refused before it reaches the wallet.
   */
  escrow?: unknown;
  /**
   * Echo of the requested destination recipient (non-EVM/Tron routes). The
   * client asserts a solvable quote echoes exactly the address it asked for
   * (fail-closed on mismatch); absent for EVM routes. On a tag request it is
   * the L1 address the Worker bound as the intent recipient.
   */
  recipientAddress?: string;
  /**
   * Echo of the requested `recipientTag`, normalised. A tag request is
   * accepted only if this equals the tag sent AND `recipientAddress` is set.
   */
  recipientTag?: string;
  settlementOptions: SettlementOption[];
  claimInfo?: ClaimInfo;
  error?: string;
  /**
   * Stable machine key for a declined quote (served beside `error`). Branch on
   * this, never on the prose: the wire contract documents the vocabulary and
   * says an unrecognized value is a non-retryable decline.
   */
  errorCategory?: string;
  highFeeAcknowledgementRequired?: true;
  highFeeAcknowledgementToken?: string;
  /** Review deadline as Unix seconds. */
  highFeeAcknowledgementExpiresAt?: number;
  highFeePolicyVersion?: number;
  /**
   * The referral this trade will credit, not a verdict on the
   * `ref` sent: the wallet's open referral binding wins over a submitted
   * code. Named (`code`, `name`) only to a session of the quoting wallet: the
   * binding's code, else the applied `ref`, so it can name a code other than
   * the one sent, or one when no `ref` was sent. Any other caller gets the
   * neutral line, only when the `ref` sent was applied, and the same whether
   * or not the wallet is bound. Absent when nothing is said (`referralNote`
   * for a `ref` not applied) and when the Worker has referrals off.
   */
  referral?: { code: string; name: string } | { neutral: true; note: typeof REFERRAL_NEUTRAL_NOTE };
  /**
   * A `ref` was sent and not applied, one fixed text for every reason. To a
   * session of the quoting wallet it means the trade credits no code at all
   * (a binding that credits one shows as `referral` instead).
   */
  referralNote?: typeof REFERRAL_NOT_APPLIED_NOTE;
  /** The `promo` sent priced this quote, with its discount. */
  promo?: { code: string; discount_bps: number };
  /** The `promo` sent did not price this quote: the Worker's inline note. */
  promoNote?: typeof PROMO_NOT_APPLIED_NOTE | typeof PROMO_TIER_BETTER_NOTE;
  /**
   * Smallest order (USD) that clears this route right now; served on an
   * `amount_too_small` decline. THE number to retry with (it already covers
   * the solver floor and the fixed-cost threshold). Moves with corridor cost,
   * so never cache it.
   */
  minimumAmountUsd?: number;
  /**
   * The solver's own live floor (USD), for transparency copy only. An order at
   * exactly this figure delivers almost nothing; never offer it as the retry.
   */
  minFillableUsd?: number;
  /**
   * A USD figure on two declines. On `amount_too_large`: the configured
   * per-trade cap, exact; it may be tighter than `maxFromAmount` (a
   * destination policy). On `no_liquidity`: a liquidity hint, rounded down to
   * a published step (`bucketLiquidityHintUsd`), never the float itself.
   */
  maxOrderUsd?: number;
  /** Public route availability bucket, in USD, on an inventory refusal. */
  liquidityHintUsd?: number;
  /**
   * Largest `from_amount` (origin base units) within the origin and pair caps
   * at this quote's price; a re-quote prices again. Served with `leg`
   * `origin` or with no `leg` (the pair-cap refusal). Absent: no unit
   * guidance. A canonical positive decimal integer string (`mapQuoteResponse`
   * drops anything else), kept a string so a quote stays JSON-serializable; read it
   * with `parseBaseUnits` (quoteBounds.ts). `amountAboveMaximumRetry` combines
   * it with `maxOrderUsd`.
   */
  maxFromAmount?: string;
  /** Largest payout (destination base units, decimal integer string) the destination cap accepts. */
  maxToAmount?: string;
  /** Which leg's cap an `amount_too_large` decline measured. */
  limitLeg?: "origin" | "destination";
  destination?: IntentDestination;
}

/** A wallet-bound quote, persisted under the IDs execute and the reads take. */
export interface ExecutableQuoteResponse extends QuoteResponseFields {
  intentId: string;
  quoteId: string;
  preview?: never;
}

/** A non-persisted, non-executable public price preview: it names no intent or quote. */
export interface PreviewQuoteResponse extends QuoteResponseFields {
  preview: true;
  intentId?: never;
  quoteId?: never;
}

export type QuoteResponse = ExecutableQuoteResponse | PreviewQuoteResponse;

// ============================================================
// Execute Request/Response Types
// ============================================================

export interface ExecuteRequest {
  intentId: string;
  quoteId: string;
  signature: string;
  nonce: number;
  pullSignature?: string;
}

export interface ExecuteResponse {
  success: boolean;
  intentId: string;
  status: IntentStatus;
  txHash?: string;
  /** Destination fill hash (cross-chain); usually arrives later via status/WS. */
  receivingTxHash?: string;
  /** Public fill receipt + its chain, when a fill resolves inline. */
  settlementTxHash?: string;
  settlementChainId?: ChainId;
  bridgeTxHash?: string;
  /** In-doubt: funds may be in flight but unconfirmed. */
  reconciling?: boolean;
  error?: string;
  /**
   * `NOT_EXECUTED_SUBSTATUS` on a `failed` the Worker wrote knowing nothing
   * moved; the only `failed` the machine offers Retry on after an execute.
   */
  substatus?: string;
  /** Note commitment for shielded settlements */
  noteCommitment?: string;
  /** Stealth settlement info */
  stealthAddress?: string;
  ephemeralPubKey?: string;
  viewTag?: number;
  /**
   * Per-intent read capability, served once by the execute that admits the
   * intent. Keep it with the intent and pass it as `readToken` to `getIntent` /
   * `getIntentStatus`; rules: `IntentReadOptions`.
   * A bearer secret: never log it or put it in a URL.
   */
  readToken?: string;
}

/**
 * An execute response as the machine receives it in `ExecuteReplied`: the
 * bearer `readToken` removed (`const { readToken, ...response } = ...`) and
 * kept outside the machine, so no message, model, effect or replay log holds
 * it. The machine derives the fund-safety verdict from this response
 * itself; a host relays it and never decides it.
 */
export type ExecuteReply = Omit<ExecuteResponse, "readToken"> & { readToken?: never };

// ============================================================
// Intent Status Messages
// ============================================================

export type IntentMessageType = "intent_status";

/**
 * The status update `useIntent` applies. In-app only, never a wire shape: the
 * status poll builds it from `/api/intent/:id/status`, and `mapStatusFrame`
 * builds it from the stream's `IntentStatusFrame` (`@xochi/shared`).
 */
export interface IntentWebSocketMessage {
  type: IntentMessageType;
  intentId: string;
  status: IntentStatus;
  txHash?: string;
  /** Destination fill hash (broadcast on cross-chain completion). */
  receivingTxHash?: string;
  /** Public fill receipt + its chain, broadcast on completion. */
  settlementTxHash?: string;
  settlementChainId?: ChainId;
  /** In-doubt signal (broadcast when an execute lands in reconcile). */
  reconciling?: boolean;
  /**
   * Riddler's granular fill substatus, verbatim; see IntentState.substatus. On
   * a `failed`, `NOT_EXECUTED_SUBSTATUS` is the Worker's "nothing moved".
   */
  substatus?: string;
  error?: string;
  /** Machine-readable refund reason code (deposit routes) on a `refunded` status. */
  refundReason?: string;
  timestamp: string;
}

// ============================================================
// Payment Path Types
// ============================================================

/** How the token pull + gas execution is handled */
export type PaymentMethod =
  | "erc3009" // Direct transfer auth (USDC) - gasless
  | "permit2" // Universal permit - gasless
  | "pimlico" // ERC-4337 sponsored gas
  | "x402" // HTTP 402 micropayment
  | "mpp" // Machine Payment Protocol (raxol agents)
  | "approval" // On-chain approval (fallback, costs gas)
  | "deposit"; // Deposit route (Tron origin) - no pull, the user sends

// ============================================================
// Wire adapters: snake_case wire (worker/openapi) -> camelCase app types
//
// The worker emits the canonical snake_case contract (see QuoteResponseSchema
// in @xochi/shared and public/openapi.yaml). The React app stays camelCase;
// intentAPI.ts maps at the client boundary via these helpers. The `eip712`
// value is verbatim EIP-712 typed data -- its internal keys are already the
// standard camelCase and pass through unchanged.
// ============================================================

/**
 * The response contracts as the client applies them: every declared field is
 * held to its schema (a `fee_breakdown` without `gas_floor`, a non-string
 * `eip712`, a numeric `claim_info.factory_address` all fail), but an
 * undeclared top-level key is let through rather than failing the whole
 * quote, so an additive server field does not take every client down. The
 * decoders read the original object, never the parse output, so the EIP-712
 * payloads reach the wallet byte-for-byte as served.
 */
const QUOTE_RESPONSE = z.union([
  QuoteExecutableResponseSchema.passthrough(),
  QuotePreviewResponseSchema.passthrough(),
]);
const EXECUTE_RESPONSE = ExecuteResponseSchema.passthrough();

/** A canonical base-unit string as served, else undefined. */
function baseUnitsOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && BASE_UNIT_PATTERN.test(value) ? value : undefined;
}

export function isQuoteResponseWire(
  value: unknown,
): value is QuoteResponseWire & { readonly escrow?: unknown } {
  if (value === null || typeof value !== "object") return false;
  const wire = value as Record<string, unknown>;
  if (wire.quote_kind === undefined) return QUOTE_RESPONSE.safeParse(value).success;
  if (wire.quote_kind === "preview") {
    const forbidden = [
      "eip712",
      "pull_authorization",
      "deposit_address",
      "deposit_attestation",
      "guaranteed_to_amount",
      "delivery",
      "intent_id",
      "quote_id",
      "escrow",
      // SPEC 0.18 §3.6: a preview carrying it is invalid as a whole.
      "min_sale_proceeds",
    ];
    return (
      !forbidden.some((key) => key in wire) &&
      (wire.preview === undefined || wire.preview === true) &&
      QuotePreviewResponseSchema.passthrough().safeParse({ ...wire, preview: true }).success &&
      (wire.success === false ||
        wire.can_solve === false ||
        (baseUnitsOrUndefined(wire.expected_to_amount) !== undefined &&
          (wire.to_amount === undefined || wire.to_amount === wire.expected_to_amount) &&
          typeof wire.expires_at === "number" &&
          Number.isSafeInteger(wire.expires_at) &&
          Date.parse(String(wire.expiry)) === wire.expires_at * 1000 &&
          wire.expires_at * 1000 > Date.now()))
    );
  }
  if (
    wire.quote_kind !== "firm" ||
    "preview" in wire ||
    !QuoteExecutableResponseSchema.passthrough().safeParse(value).success
  )
    return false;
  if (wire.success === false || wire.can_solve === false) return true;
  try {
    const typed = (wire.eip712 as Eip712TypedData | undefined)?.message;
    assertFirmPayoutFloor({
      guaranteedToAmount: wire.guaranteed_to_amount,
      expectedToAmount: wire.expected_to_amount,
      delivery: wire.delivery,
      toAmount: wire.to_amount,
      signedToAmount: typed?.toAmount,
      expiresAt: wire.expires_at,
      signedDeadline: typed?.deadline,
    });
    return new Date(String(wire.expiry)).getTime() === Number(wire.expires_at) * 1000;
  } catch {
    return false;
  }
}

export function isExecuteResponseWire(value: unknown): value is ExecuteResponseWire {
  return EXECUTE_RESPONSE.safeParse(value).success;
}

/**
 * Read the resolved settlement type out of the solver's opaque `route` bag.
 *
 * `route` is `z.record(z.string(), z.unknown())` in the contract: a passthrough
 * the worker does not model, so it arrives untyped. Narrow it to the closed
 * settlement vocabulary here rather than casting, and return undefined for
 * anything unrecognised. Callers that need it (the v2 deposit attestation) must
 * treat undefined as a refusal: a wrong guess produces a message that fails to
 * recover, which reads as a solver outage rather than as our bug.
 */
export function readResolvedSettlementType(
  route: Record<string, unknown> | undefined,
): SettlementType | undefined {
  const value = route?.settlement_type;
  // Reuses the shared predicate rather than re-listing the vocabulary. A second
  // copy of the closed set compiles fine and silently refuses every deposit
  // quote on whichever settlement type it forgot.
  return typeof value === "string" && isSettlementType(value) ? value : undefined;
}

const isPreviewWire = (w: QuoteResponseWire): w is QuotePreviewResponseWire =>
  ("preview" in w && w.preview === true) || ("quote_kind" in w && w.quote_kind === "preview");

/** An executable quote envelope may carry review terms, but remains a decline. */
export function isExecutableHighFeeReview(w: QuoteResponseWire): boolean {
  return (
    !isPreviewWire(w) &&
    w.success &&
    !w.can_solve &&
    w.error_category === "amount_too_small" &&
    w.high_fee_acknowledgement_required === true &&
    typeof w.intent_id === "string" &&
    w.intent_id.trim().length > 0 &&
    typeof w.quote_id === "string" &&
    w.quote_id.trim().length > 0 &&
    (w.high_fee_acknowledgement_token === undefined ||
      (typeof w.high_fee_acknowledgement_token === "string" &&
        HIGH_FEE_ACKNOWLEDGEMENT_TOKEN_PATTERN.test(w.high_fee_acknowledgement_token) &&
        w.high_fee_acknowledgement_expires_at !== undefined &&
        w.high_fee_policy_version !== undefined))
  );
}

/** Optional public bucket stays outside the strict quote JSON contract. */
export const QUOTE_LIQUIDITY_HINT_HEADER = "X-Xochi-Liquidity-Hint-USD";

export function mapQuoteResponse(
  w: QuoteResponseWire & { readonly escrow?: unknown },
  liquidityHintHeader?: string | null,
): QuoteResponse {
  const { error, errorCategory } = w.success && w.can_solve ? {} : quoteErrorFields(w);
  const inventoryRefusal = !w.can_solve && errorCategory === "no_liquidity";
  const fillSeconds = w.route?.expected_fill_seconds;
  // A solvable tag quote must state a deposit amount. The legacy display
  // fallback below cannot turn an omitted amount into a quoted zero.
  const missingTagPayout =
    w.can_solve &&
    !!w.recipient_tag &&
    w.to_amount !== "0" &&
    baseUnitsOrUndefined(w.to_amount) === undefined;
  const expanded = w as QuoteResponseWire & Record<string, unknown>;
  const preview = isPreviewWire(w);
  const executable = !preview && w.success && w.can_solve && !missingTagPayout;
  const settlementOptions = (w.settlement_options ?? []).flatMap((option) => {
    const parsed = SettlementOptionSchema.safeParse(option);
    if (!parsed.success) return [];
    const { type, available, reason } = parsed.data;
    const refusal = !available && reason ? quoteErrorFields({ error_category: reason }) : undefined;
    return [
      {
        type,
        available,
        ...(refusal && {
          reason: refusal.errorCategory
            ? refusal.error
            : quoteErrorFields({ error_category: "settlement_type_unavailable" }).error,
        }),
      },
    ];
  });
  const metric = (value: unknown) => {
    if (value === null || typeof value !== "object") return undefined;
    const { status, bps, prices_observed_at } = value as Record<string, unknown>;
    return status === "ok" &&
      typeof bps === "number" &&
      Number.isSafeInteger(bps) &&
      typeof prices_observed_at === "number" &&
      Number.isSafeInteger(prices_observed_at) &&
      prices_observed_at > 0
      ? bps
      : undefined;
  };
  const servedFromAmount = baseUnitsOrUndefined(w.from_amount);
  return {
    ...(preview ? { preview: true as const } : { intentId: w.intent_id, quoteId: w.quote_id }),
    success: w.success,
    canSolve: w.can_solve && !missingTagPayout,
    ...(servedFromAmount === undefined ? {} : { fromAmount: servedFromAmount }),
    toAmount:
      w.to_amount ??
      (expanded.quote_kind === "preview"
        ? baseUnitsOrUndefined(expanded.expected_to_amount)
        : undefined) ??
      "0",
    minToAmount: w.min_to_amount ?? "0",
    ...(expanded.quote_kind === "firm" || expanded.quote_kind === "preview"
      ? {
          quoteKind: expanded.quote_kind,
          expectedToAmount: baseUnitsOrUndefined(expanded.expected_to_amount),
          guaranteedToAmount: preview
            ? undefined
            : baseUnitsOrUndefined(expanded.guaranteed_to_amount),
          delivery:
            !preview && (expanded.delivery === "exact" || expanded.delivery === "at_least")
              ? expanded.delivery
              : undefined,
          routeCostBps: metric(expanded.route_cost),
          marketImpactBps: metric(expanded.market_impact),
        }
      : {}),
    xochiFee: w.xochi_fee ?? "0",
    xochiFeeRate: w.xochi_fee_rate ?? "",
    costBps: w.cost_bps,
    ...(isExecutableHighFeeReview(w)
      ? {
          highFeeAcknowledgementRequired: true as const,
          highFeeAcknowledgementToken: w.high_fee_acknowledgement_token,
          highFeeAcknowledgementExpiresAt: w.high_fee_acknowledgement_expires_at,
          highFeePolicyVersion: w.high_fee_policy_version,
        }
      : {}),
    feeBreakdown: w.fee_breakdown
      ? {
          tier: w.fee_breakdown.tier,
          assetClass: w.fee_breakdown.asset_class,
          gasFloor: {
            amount: w.fee_breakdown.gas_floor.amount,
            usd: w.fee_breakdown.gas_floor.usd,
          },
          solverFeeBps: w.fee_breakdown.solver_fee_bps,
          solverFee: w.fee_breakdown.solver_fee,
          priceImpactBps: w.fee_breakdown.price_impact_bps,
          priceImpact: w.fee_breakdown.price_impact,
          venueFeeBps: w.fee_breakdown.venue_fee_bps,
          venueFee: w.fee_breakdown.venue_fee,
          routingFeeBps: w.fee_breakdown.routing_fee_bps,
          routingFee: w.fee_breakdown.routing_fee,
          totalBps: w.fee_breakdown.total_bps,
          totalFee: w.fee_breakdown.total_fee,
          totalUsd: w.fee_breakdown.total_usd,
          surplusSharePct: w.fee_breakdown.surplus_share_pct,
        }
      : undefined,
    // Passed through, never defaulted. An absent field means the server did not
    // state the denomination, which the renderer has to be able to tell apart
    // from a server that said "origin".
    feeDenomination: w.fee_denomination,
    estimatedGasCost: w.estimated_gas_cost ?? "",
    ...(typeof fillSeconds === "number" &&
      Number.isSafeInteger(fillSeconds) &&
      fillSeconds > 0 && { expectedFillSeconds: fillSeconds }),
    // Passed through, never defaulted and never backfilled from intent_id.
    streamTopic: executable ? w.stream_topic : undefined,
    expiry: w.expiry,
    gasless: w.gasless ?? false,
    gaslessFee: w.gasless_fee,
    paymentMethod: w.payment_method,
    eip712Data: executable ? w.eip712 : undefined,
    pullAuthorization: executable ? w.pull_authorization : undefined,
    executionOrder: executable ? w.execution_order : undefined,
    minSaleProceeds: executable ? w.min_sale_proceeds : undefined,
    depositAddress: executable ? w.deposit_address : undefined,
    depositAttestation: executable ? w.deposit_attestation : undefined,
    depositDeadline: executable ? w.deposit_deadline : undefined,
    settlementType: readResolvedSettlementType(w.route),
    recipientAddress: w.recipient_address,
    recipientTag: w.recipient_tag,
    settlementOptions,
    claimInfo: w.claim_info
      ? { factoryAddress: w.claim_info.factory_address, salt: w.claim_info.salt }
      : undefined,
    error: missingTagPayout ? "The zk.money quote did not specify a deposit amount." : error,
    errorCategory,
    referral: QuoteReferralSchema.safeParse(w.referral).data,
    referralNote:
      w.referral_note === REFERRAL_NOT_APPLIED_NOTE ? REFERRAL_NOT_APPLIED_NOTE : undefined,
    promo: QuotePromoSchema.safeParse(w.promo).data,
    promoNote:
      w.promo_note === PROMO_NOT_APPLIED_NOTE || w.promo_note === PROMO_TIER_BETTER_NOTE
        ? w.promo_note
        : undefined,
    minimumAmountUsd: w.minimum_amount_usd,
    minFillableUsd: w.min_fillable_usd,
    maxOrderUsd: inventoryRefusal ? undefined : w.max_order_usd,
    liquidityHintUsd:
      w.success && !w.can_solve && errorCategory === "no_liquidity"
        ? LIQUIDITY_HINT_BUCKETS_USD.find((bucket) => String(bucket) === liquidityHintHeader)
        : undefined,
    // Cleaned here, not trusted from the schema: the transport validates with
    // `isQuoteResponseWire` and maps the raw body, so the schema's `.catch`
    // never reaches this object. A malformed hint is dropped.
    maxFromAmount: inventoryRefusal ? undefined : baseUnitsOrUndefined(w.max_from_amount),
    maxToAmount: inventoryRefusal ? undefined : baseUnitsOrUndefined(w.max_to_amount),
    limitLeg:
      !inventoryRefusal && (w.leg === "origin" || w.leg === "destination") ? w.leg : undefined,
    // Passed through untouched: the signer's escrow binding interprets it.
    ...(executable && "escrow" in w ? { escrow: w.escrow } : {}),
  };
}

export function mapExecuteResponse(w: ExecuteResponseWire): ExecuteResponse {
  return {
    success: w.success,
    intentId: w.intent_id,
    status: w.status as ExecuteResponse["status"],
    txHash: w.tx_hash,
    receivingTxHash: w.receiving_tx_hash,
    settlementTxHash: w.settlement_tx_hash,
    settlementChainId: w.settlement_chain_id as ChainId | undefined,
    bridgeTxHash: w.bridge_tx_hash,
    reconciling: w.reconciling,
    error: w.error,
    ...(typeof w.substatus === "string" ? { substatus: w.substatus } : {}),
    noteCommitment: w.note_commitment,
    stealthAddress: w.stealth_address,
    ephemeralPubKey: w.ephemeral_pub_key,
    viewTag: w.view_tag,
    // The decoders read the raw body, not the parse output, so the schema's
    // drop of a malformed token does not reach here: check it again.
    readToken:
      typeof w.read_token === "string" && READ_TOKEN_PATTERN.test(w.read_token)
        ? w.read_token
        : undefined,
  };
}

// ============================================================
// Race Stream Messages
// ============================================================

export const RACE_MESSAGE_TYPES = ["race_started", "solver_bid", "race_won"] as const;

export type RaceMessageType = (typeof RACE_MESSAGE_TYPES)[number];

/**
 * Live race telemetry relayed from Riddler while an intent fills.
 *
 * DISPLAY ONLY. Intent status comes from lifecycle (`status`) frames and the status
 * poll; nothing here may advance a swap or change what the user is told they
 * received. `solver` is a pseudonymous handle, never an operator identity or an
 * address, and `elapsedMs` is the server's clock (the local one is decoration).
 */
export interface RaceWebSocketMessage {
  type: RaceMessageType;
  intentId: string;
  solver?: string;
  /** Destination amount this bid delivers (base units, string). */
  amountOut?: string;
  /** Price improvement against the accepted quote, in bps. */
  improvementBps?: number;
  /** Solvers active on this route when the race opened (race_started only). */
  solversActive?: number;
  /** Server-side ms since the race opened. */
  elapsedMs?: number;
  timestamp: string;
}

export function isRaceWebSocketMessage(value: unknown): value is RaceWebSocketMessage {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.type === "string" &&
    (RACE_MESSAGE_TYPES as readonly string[]).includes(obj.type) &&
    typeof obj.intentId === "string"
  );
}

// ============================================================
// Intent status (GET /api/intent/:id/status)
// ============================================================

/**
 * Granular origin-pull states the solver may emit that the `IntentStatus`
 * union doesn't model, bucketed into the nearest known state. Unknown/granular
 * strings otherwise reach `phaseFromStatus` (which drops them to the confirm
 * screen) and fall outside the poll's in-flight set (freezing the row mid-flight
 * -- the dead-spinner bug).
 */
export const GRANULAR_WIRE_STATUS: Readonly<Record<string, IntentStatus>> = {
  pulling: "executing",
  pulled: "executing",
  filling: "settling",
  filled: "completed",
  refunding: "settling",
  refund_pending: "settling",
  pull_failed: "failed",
  fill_failed: "failed",
  refund_failed: "failed",
};

/**
 * A raw `/status` value, decoded.
 *
 * `mapped` is a status this build models: a union member, or one of Riddler's
 * granular strings bucketed above. `unmapped` is any other string, and it is
 * NOT a guess at an outcome: it buckets to `executing` so the poll
 * runs on to a real terminal (an unrecognized string must never freeze the row),
 * and the machine shows it as "Still confirming" (reconciling) rather than as a
 * normal in-flight step. It can never decode to `completed`. This is the
 * fail-closed half of the CLAUDE.md "Status-vocabulary sync" rule.
 *
 * `absent` is a body with no status string at all: not a Riddler status, so
 * not a vocabulary signal. It keeps the in-flight bucket and nothing else.
 */
export type DecodedWireStatus =
  | { kind: "mapped"; status: IntentStatus }
  | { kind: "unmapped"; status: "executing"; raw: string }
  | { kind: "absent"; status: "executing" };

export function decodeWireStatus(raw: unknown): DecodedWireStatus {
  if (typeof raw !== "string") return { kind: "absent", status: "executing" };
  if (isIntentStatus(raw)) return { kind: "mapped", status: raw };
  const bucket = GRANULAR_WIRE_STATUS[raw];
  if (bucket) return { kind: "mapped", status: bucket };
  return { kind: "unmapped", status: "executing", raw };
}

/**
 * The normalized status of an in-flight intent, read from `GET
 * /api/intent/:id/status`.
 */
export interface IntentStatusData {
  /**
   * The intent this status is about, echoed by the worker (`intent_id` on every
   * branch of `buildStatusDeliverable`). Carried so a consumer that merges the
   * response into a stored record can check it is merging into the right one;
   * null when an older worker omits it.
   */
  intentId: string | null;
  status: IntentStatus;
  /**
   * True when the wire status was outside this build's vocabulary and `status`
   * is only the in-flight bucket (`decodeWireStatus`). Absent means mapped.
   */
  unmapped?: boolean;
  txHash: string | null;
  receivingTxHash: string | null;
  /** Public fill receipt + its chain; the receipt CTA keys off these. */
  settlementTxHash: string | null;
  settlementChainId: number | null;
  error: string | null;
  /** Machine-readable refund reason code (deposit routes); null otherwise. */
  refundReason: string | null;
  /**
   * Riddler's granular origin-pull/fill substatus, passed through verbatim
   * (pulling | pulled | filling | filled | refunding | ...), or on a `failed`
   * the Worker wrote knowing nothing moved, `NOT_EXECUTED_SUBSTATUS`. NOT a
   * status: the top-level `status` is what advances the lifecycle.
   *
   * It is read for two things. A `failed` after an execute offers Retry only
   * with `not_executed` (README "Fund safety"). And it tells a user whose
   * destination leg has already landed (`filled`) apart from one still
   * waiting: Riddler can hold an intent at top-level `settling` with
   * `substatus: filled` indefinitely, which is the state a stuck stealth swap
   * sits in (xochi#376): the money is delivered.
   */
  substatus: string | null;
  terminal: boolean;
  /**
   * Present (true) when the server withheld the on-chain legs of a stealth or
   * shielded intent from this read (who reads them: `IntentReadOptions`). The
   * tx hashes and `settlementChainId` are then null because they were
   * withheld, not because they do not exist, and the server omits `substatus`
   * unless it is `not_executed`.
   */
  legsWithheld?: true;
  /**
   * Present only with `legsWithheld`: true once the destination fill receipt
   * exists, standing in for the withheld `settlementTxHash`; never true on a
   * terminal failure (`withheldSettlementConfirmed`). The machine shows it
   * exactly as `substatus: "filled"` (delivered); it does not move `status` or
   * `terminal`.
   */
  settlementConfirmed?: boolean;
  /**
   * Present when the status names an escrow order (`escrow` in the body,
   * SPEC.md §3.4/§5.2): read it with `escrowProgress`.
   */
  escrow?: EscrowStatusData;
}

/** The escrow fields of a status poll, decoded by `decodeEscrowStatus`. */
export interface EscrowStatusData {
  /** The `RiddlerEscrow` the venue names: informational, never a pin. */
  address: string;
  orderId: string;
  /** Unix seconds. */
  fillDeadline: number;
  /** The served status verbatim (`pending`, `executing`, `refund_pending`, ...). */
  wireStatus: string;
  /** The Canton update the attester verified the delivery against, once attested. */
  cantonUpdateId: string | null;
}

/**
 * The escrow fields of a status body, or `undefined` when it names no escrow
 * order or names one malformed (an order this cannot read is not tracked as
 * one). Accepts the envelope snake_case (`escrow.order_id`, `fill_deadline`)
 * and `cantonUpdateId` in either spelling.
 */
export function decodeEscrowStatus(body: Record<string, unknown>): EscrowStatusData | undefined {
  const escrow = body.escrow as Record<string, unknown> | null | undefined;
  if (escrow === null || typeof escrow !== "object") return undefined;
  const { address, order_id: orderId, fill_deadline: fillDeadline } = escrow;
  const deadline = typeof fillDeadline === "string" ? Number(fillDeadline) : fillDeadline;
  if (
    typeof address !== "string" ||
    typeof orderId !== "string" ||
    typeof deadline !== "number" ||
    !Number.isSafeInteger(deadline) ||
    typeof body.status !== "string"
  ) {
    return undefined;
  }
  const update = body.canton_update_id ?? body.cantonUpdateId;
  return {
    address,
    orderId,
    fillDeadline: deadline,
    wireStatus: body.status,
    cantonUpdateId: typeof update === "string" && update.length > 0 ? update : null,
  };
}

/**
 * Discriminated result of a status poll:
 *  - `IntentStatusData` on a 200,
 *  - `{ notFound: true }` on a definitive 404 (a definitive absence, NOT a
 *    verdict: only a pre-dispatch row may be terminalized on it, see
 *    `isSweepablePreDispatch`, and a "not sent yet" intent ends on it as
 *    nothing moved once past its finish, see `IntentState.notSent`),
 *  - `null` on a transient failure (retry on the next tick).
 */
export type IntentStatusResult = IntentStatusData | { notFound: true } | null;

/**
 * Statuses that are settled: no further status polling is needed. Xochi's own
 * lifecycle vocabulary (`IntentStatus`), and the fallback the status decoder
 * uses when the worker omits `terminal`.
 */
export const TERMINAL_INTENT_STATUSES: Readonly<Partial<Record<IntentStatus, true>>> = {
  completed: true,
  failed: true,
  expired: true,
  refunded: true,
};

export function isTerminalIntentStatus(status: IntentStatus): boolean {
  return TERMINAL_INTENT_STATUSES[status] === true;
}

/**
 * Whether an anonymous read's `settlement_confirmed` counts as a
 * delivered fill. Only on a read that withheld the legs (the marker stands in
 * for the withheld receipt), and only when `status` decodes (`decodeWireStatus`)
 * to a status this build models that is not a terminal failure and not part of
 * a refund: never on `refunded` / `failed` / `expired`, on a granular status
 * bucketed to one (`fill_failed`, `refund_failed`), on any `refund*` status
 * (`refunding`, `refund_pending`), or on an unmapped or absent status.
 */
export function withheldSettlementConfirmed(read: {
  status: unknown;
  legsWithheld: unknown;
  settlementConfirmed: unknown;
}): boolean {
  if (read.legsWithheld !== true || read.settlementConfirmed !== true) return false;
  const decoded = decodeWireStatus(read.status);
  if (decoded.kind !== "mapped") return false;
  if (typeof read.status === "string" && read.status.startsWith("refund")) return false;
  return !(isTerminalIntentStatus(decoded.status) && decoded.status !== "completed");
}

// ============================================================
// Intent records (GET /api/intent/:id, GET /api/intent/history)
// snake_case wire; plain scalars, no signed data.
// ============================================================

export interface IntentRecord {
  id: string;
  walletAddress: string;
  status: IntentStatus;
  fromChainId: ChainId;
  toChainId: ChainId;
  fromToken: string;
  toToken: string;
  /**
   * Absent when the server did not serve it, never defaulted: a withheld or
   * missing amount is not zero (SPEC.md §5.1). The same for `toAmount`,
   * `createdAt` and `updatedAt`.
   */
  fromAmount?: string;
  toAmount?: string;
  quoteId: string;
  tier: string;
  feeRate: number;
  settlementType: SettlementType;
  aztecNoteHash?: string;
  txHash?: string;
  /** Public fill receipt + its chain, persisted at completion. */
  settlementTxHash?: string;
  settlementChainId?: ChainId;
  createdAt?: string;
  updatedAt?: string;
  error?: string;
  /** `NOT_EXECUTED_SUBSTATUS` on a `failed` the Worker wrote knowing nothing moved. */
  substatus?: string;
  destinationType?: DestinationType;
  /** Never true on a full record: see `WithheldIntentRecord`. */
  legsWithheld?: false;
}

/**
 * `GET /api/intent/:id` read without owner proof: the server's status-only
 * view (who gets it: `IntentReadOptions`). Tokens, amounts, wallet, quote,
 * tier, fee, timestamps and every tx hash are withheld, so they are absent
 * here rather than defaulted, and `substatus` is present only when it is
 * `not_executed`; an owner read returns the full `IntentRecord`.
 */
export interface WithheldIntentRecord {
  legsWithheld: true;
  id: string;
  /**
   * The served status decoded (`decodeWireStatus`): a granular one
   * (`fill_failed`) as its bucket, an unmodelled one as `executing` with
   * `unmapped: true`.
   */
  status: IntentStatus;
  /** True when the served status was outside this build's vocabulary. Absent means mapped. */
  unmapped?: true;
  fromChainId?: ChainId;
  toChainId?: ChainId;
  settlementType?: SettlementType;
  error?: string;
  /** As on `IntentRecord`. */
  substatus?: string;
  /**
   * True once the destination fill receipt exists (it is withheld itself);
   * never on a terminal failure (`withheldSettlementConfirmed`).
   */
  settlementConfirmed: boolean;
}

export interface IntentRecordWire {
  id: string;
  wallet_address?: string;
  status: string;
  from_chain_id?: ChainId;
  to_chain_id?: ChainId;
  from_token?: string;
  to_token?: string;
  from_amount?: string;
  to_amount?: string;
  quote_id?: string;
  tier?: string;
  fee_rate?: number;
  settlement_type?: SettlementType;
  /**
   * Served by the xochi Worker (not `/xochi/*`, so absent from `openapi.json`):
   * the intents row's nullable `aztec_note_hash`, written from Riddler's
   * settlement webhook `noteCommitment` (a scalar; null unless shielded).
   */
  aztec_note_hash?: string | null;
  tx_hash?: string;
  settlement_tx_hash?: string | null;
  settlement_chain_id?: ChainId | null;
  created_at?: string;
  updated_at?: string;
  error?: string;
  substatus?: string | null;
  legs_withheld?: boolean;
  settlement_confirmed?: boolean;
}

/**
 * One `GET /api/intent/:id` body: the status-only `WithheldIntentRecord` when
 * the server says it withheld the legs, else the full record.
 */
export function mapIntentRead(w: IntentRecordWire): IntentRecord | WithheldIntentRecord {
  if (w.legs_withheld !== true) return mapIntentRecord(w);
  const decoded = decodeWireStatus(w.status);
  return {
    legsWithheld: true,
    id: w.id,
    status: decoded.status,
    ...(decoded.kind === "unmapped" ? { unmapped: true as const } : {}),
    fromChainId: w.from_chain_id,
    toChainId: w.to_chain_id,
    settlementType: w.settlement_type,
    error: w.error,
    ...(typeof w.substatus === "string" ? { substatus: w.substatus } : {}),
    settlementConfirmed: withheldSettlementConfirmed({
      status: w.status,
      legsWithheld: w.legs_withheld,
      settlementConfirmed: w.settlement_confirmed,
    }),
  };
}

export function mapIntentRecord(w: IntentRecordWire): IntentRecord {
  return {
    id: w.id,
    walletAddress: w.wallet_address ?? "",
    status: w.status as IntentRecord["status"],
    fromChainId: w.from_chain_id as ChainId,
    toChainId: w.to_chain_id as ChainId,
    fromToken: w.from_token ?? "",
    toToken: w.to_token ?? "",
    fromAmount: w.from_amount,
    toAmount: w.to_amount,
    quoteId: w.quote_id ?? "",
    tier: w.tier ?? "",
    feeRate: w.fee_rate ?? 0,
    settlementType: w.settlement_type ?? "public",
    aztecNoteHash: w.aztec_note_hash ?? undefined,
    txHash: w.tx_hash,
    settlementTxHash: w.settlement_tx_hash ?? undefined,
    settlementChainId: w.settlement_chain_id ?? undefined,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
    error: w.error,
    ...(typeof w.substatus === "string" ? { substatus: w.substatus } : {}),
  };
}
