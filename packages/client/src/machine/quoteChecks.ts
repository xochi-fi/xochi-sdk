import {
  assertFirmPayoutFloor,
  assertLongTailFirmQuote,
  type LongTailQuoteOptions,
  type VerifiedLongTailQuote,
} from "@xochi/signer";
/**
 * The `@xochi/signer` value checks the machine runs on a signable (pull-route)
 * quote at ingest, adapted to the machine's request and refusal shapes.
 *
 * `assertIntentMatchesRequest` holds the served XochiIntent to the request that
 * produced it (wallet, chains, tokens, recipient, settlement preference, amount,
 * and the intent deadline against the wall clock). `assertPullMatchesIntent`
 * then holds the origin pull to that intent (chain, token, amount, expiry, the
 * Permit2 contract) and, where the caller pinned one, its recipient.
 *
 * An escrow-bearing quote (one carrying `escrow`, SPEC.md §5.2) takes the
 * escrow path instead: `assertEscrowQuoteMatchesRequest` runs both checks above
 * and the SPEC.md §2.3 binding against the caller's escrow pin. Without a pin
 * it refuses.
 *
 * Both are additive to the machine's own gates (`validateSolverPin`,
 * `validatePayoutPin`, the recipient echo, the claim-info factory), which keep
 * running where they always ran.
 */

import {
  PULL_AUTHORIZATION_SCHEMAS,
  XOCHI_TYPES,
  XochiIntentMismatchError,
  assertEscrowQuoteMatchesRequest,
  assertKnownSchema,
  assertIntentMatchesRequest,
  assertPullMatchesIntent,
  type PinnedEscrows,
  type PinnedPullRecipients,
  type QuoteRequestParams,
  type VerifiedEscrowOrder,
  type Eip712Schema,
} from "@xochi/signer";
import type { QuoteRequest, QuoteResponse } from "./wire.js";

/**
 * Pin a served struct's type list to the schemas the CLI signer accepts
 * (`signXochiIntent`, `signPullAuthorization`), so the browser refuses exactly
 * what the CLI refuses. The values are checked separately; this checks shape.
 */
function assertServedSchema(
  served: { types?: Record<string, unknown> } | null | undefined,
  allowed: Eip712Schema[],
  label: string,
): void {
  const { EIP712Domain: _domain, ...types } = served?.types ?? {};
  try {
    assertKnownSchema(types as Eip712Schema, allowed, label);
  } catch (err) {
    throw new XochiIntentMismatchError(err instanceof Error ? err.message : String(err), {
      cause: err,
    });
  }
}

/**
 * The request in the signer's snake_case parameter spelling.
 *
 * Built from the request the machine SENT (already trimmed by
 * `buildQuoteRequest`), never from the panel state, so the checks compare the
 * served terms against the bytes that asked for them. `swap_kind` is always
 * stated rather than left to the signer's default. On `exact_output` the
 * payout is held to `output_amount` and the solver-sized input to the taker's
 * `max_from_amount` (SPEC.md §3.6 rule 7): `receiveCeiling`, the input the user
 * confirmed, held by the machine while the confirm surface is open, so a
 * refresh can lower the input but never raise it. Before anything is
 * confirmed there is no held amount, and the ceiling is the served input the
 * panel is about to show (display-bound). A quote that states no input has no
 * ceiling, and the signer refuses it.
 *
 * On a tag request the expected recipient is the L1 address the Worker bound
 * (`quote.recipientAddress`, already held to the tag echo by `quoteRefusal`),
 * so the signer compares the intent against that address, never the wallet.
 */
export function quoteRequestParams(
  request: QuoteRequest,
  quote: QuoteResponse,
  receiveCeiling?: string,
): QuoteRequestParams {
  return {
    wallet: request.wallet,
    from_chain_id: request.fromChainId,
    to_chain_id: request.toChainId,
    from_token: request.fromToken,
    to_token: request.toToken,
    ...(request.swapKind === "exact_output"
      ? {
          swap_kind: "exact_output",
          output_amount: request.outputAmount,
          max_from_amount: receiveCeiling ?? quote.fromAmount,
        }
      : { swap_kind: "exact_input", from_amount: request.fromAmount }),
    settlement_preference: request.settlementPreference,
    recipient_address: request.recipientTag ? quote.recipientAddress : request.recipientAddress,
    refund_address: request.refundAddress,
    stealth_spending_pub_key: request.stealthMetaAddress?.spendingPubKey,
    stealth_viewing_pub_key: request.stealthMetaAddress?.viewingPubKey,
  };
}

/** The caller's escrow pins (`MachineConfig.escrows` / `openAuthSigners`). */
export interface EscrowPins {
  escrows?: PinnedEscrows;
  openAuthSigners?: readonly string[];
}

export type SignableQuoteCheck =
  | { ok: true; escrow: VerifiedEscrowOrder | null }
  | { ok: false; kind: "intent_mismatch" | "pull_mismatch" | "escrow_mismatch"; reason: string };

/**
 * The least destination amount an escrow opening may commit to: the signed
 * `toAmount` the panel rendered, less the request's own slippage tolerance,
 * rounded as Riddler rounds it (`amount - floor(amount * bps / 10000)`). Never
 * the served `min_to_amount`: a floor the venue picks binds nothing.
 */
export function escrowMinOut(toAmount: unknown, slippageBps: number): bigint {
  if (typeof toAmount !== "string" && typeof toAmount !== "number") {
    throw new XochiIntentMismatchError(
      `intent toAmount ${JSON.stringify(toAmount)} is not an amount`,
    );
  }
  if (!Number.isSafeInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) {
    throw new XochiIntentMismatchError(`slippage ${slippageBps} bps is not a tolerance`);
  }
  const amount = BigInt(toAmount);
  return amount - (amount * BigInt(slippageBps)) / 10_000n;
}

/**
 * A held quote in the wire spelling `@xochi/signer`'s long-tail checks read.
 * `intent_id` is the one the machine executes, so the orderId recompute holds
 * the served id to the signed one.
 */
export function servedLongTailQuote(quote: QuoteResponse | null | undefined): Record<string, any> {
  return {
    eip712: quote?.eip712Data,
    pull_authorization: quote?.pullAuthorization,
    escrow: quote?.escrow,
    payment_method: quote?.paymentMethod,
    execution_order: quote?.executionOrder,
    min_sale_proceeds: quote?.minSaleProceeds,
    ...(quote?.intentId === undefined ? {} : { intent_id: quote.intentId }),
  };
}

/**
 * The signer's firm long-tail checks, held to `atomic_sale`: the only order whose Permit2
 * witness binds the displayed minimum. SPEC §2.3 also admits `solver_fronted`; refused here.
 */
export function assertAtomicLongTailQuote(
  quote: QuoteResponse | null | undefined,
  options: LongTailQuoteOptions,
): VerifiedLongTailQuote {
  const verified = assertLongTailFirmQuote(servedLongTailQuote(quote), options);
  if (verified.executionOrder !== "atomic_sale") {
    throw new XochiIntentMismatchError(
      `execution_order_refused: ${verified.executionOrder} is not atomic_sale`,
    );
  }
  return verified;
}

/**
 * Run the signer checks over a quote that carries an intent to sign.
 *
 * `pullRecipients` is the CALLER's pin (per chain, per method); it is never
 * derived from `/api/capabilities`. Set, a pull on an origin chain it has no
 * entry for is refused. Absent, the pull's recipient is left to the
 * machine's own solver allowlist, and the signer still binds chain, token,
 * amount and expiry. `escrowPins` likewise: an escrow quote with no pin for its
 * origin chain refuses.
 */
export function checkSignableQuote(
  request: QuoteRequest,
  quote: QuoteResponse,
  pullRecipients: PinnedPullRecipients | undefined,
  escrowPins: EscrowPins = {},
  /** Set on a long-tail route: the caller's pins and per-session state (`assertAtomicLongTailQuote`). */
  longTail?: LongTailQuoteOptions,
  /** The taker-held `max_from_amount` for a receive amount (see `quoteRequestParams`). */
  receiveCeiling?: string,
): SignableQuoteCheck {
  // The signer reads the wire spelling: `eip712`, `pull_authorization`, and the
  // raw `escrow` envelope.
  const served = {
    eip712: quote.eip712Data,
    pull_authorization: quote.pullAuthorization,
    escrow: quote.escrow,
  };
  // Shape first, on every path (escrow, long tail, direct): the browser
  // refuses exactly what the CLI signer refuses before any value is read.
  try {
    assertServedSchema(served.eip712, [XOCHI_TYPES], "XochiIntent");
  } catch (err) {
    return { ok: false, kind: "intent_mismatch", reason: refusalReason(err) };
  }
  if (served.pull_authorization) {
    try {
      assertServedSchema(
        served.pull_authorization,
        PULL_AUTHORIZATION_SCHEMAS,
        "pull_authorization",
      );
    } catch (err) {
      return { ok: false, kind: "pull_mismatch", reason: refusalReason(err) };
    }
  }
  if (!longTail && served.escrow !== undefined && served.escrow !== null) {
    try {
      const escrow = assertEscrowQuoteMatchesRequest(quoteRequestParams(request, quote), served, {
        expectedEscrows: escrowPins.escrows as PinnedEscrows,
        minOut: escrowMinOut(quote.eip712Data?.message?.toAmount, request.slippageBps),
        ...(escrowPins.openAuthSigners
          ? { expectedOpenAuthSigners: escrowPins.openAuthSigners }
          : {}),
      });
      return { ok: true, escrow };
    } catch (err) {
      return { ok: false, kind: "escrow_mismatch", reason: refusalReason(err) };
    }
  }
  try {
    if (request.expandedQuote || quote.quoteKind === "firm") {
      const typed = quote.eip712Data?.message;
      if (quote.quoteKind !== "firm" || !quote.quoteId || typed?.quoteId !== quote.quoteId) {
        throw new Error("Firm quote identity does not match the signed quote");
      }
      assertFirmPayoutFloor({
        guaranteedToAmount: quote.guaranteedToAmount,
        expectedToAmount: quote.expectedToAmount,
        toAmount: quote.toAmount,
        delivery: quote.delivery,
        signedToAmount: typed?.toAmount,
        expiresAt: Date.parse(quote.expiry) / 1000,
        signedDeadline: typed?.deadline,
      });
    }
    assertIntentMatchesRequest(quoteRequestParams(request, quote, receiveCeiling), served);
  } catch (err) {
    return { ok: false, kind: "intent_mismatch", reason: refusalReason(err) };
  }
  try {
    if (longTail) {
      // Seller, SPEC §2.3 terms, proceeds allowlist and the atomic_sale orderId.
      assertAtomicLongTailQuote(quote, longTail);
      return { ok: true, escrow: null };
    }
    if (pullRecipients && served.pull_authorization) {
      // The signer leaves a chain absent from the pin unchecked; the machine
      // refuses it, so a pin never silently covers less than the trade.
      const chainId = Number(quote.eip712Data?.message?.fromChainId);
      if (!Object.prototype.hasOwnProperty.call(pullRecipients, chainId)) {
        throw new XochiIntentMismatchError(
          `pull recipients were pinned, but not for origin chain ` +
            `${JSON.stringify(quote.eip712Data?.message?.fromChainId)}. Refusing to sign.`,
        );
      }
    }
    assertPullMatchesIntent(served, {
      expectedPullRecipients: pullRecipients,
      ...(escrowPins.escrows ? { expectedEscrows: escrowPins.escrows } : {}),
    });
  } catch (err) {
    return { ok: false, kind: "pull_mismatch", reason: refusalReason(err) };
  }
  return { ok: true, escrow: null };
}

/**
 * The signer's own message for its mismatch class. Anything else still refuses
 * (fail closed) and is labelled as unexpected so it is not read as a verdict.
 */
function refusalReason(err: unknown): string {
  if (err instanceof XochiIntentMismatchError) return err.message;
  return `verification failed unexpectedly: ${err instanceof Error ? err.message : String(err)}`;
}
