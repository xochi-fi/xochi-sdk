import type { AmountSide, ExpandedRoutePolicy } from "@xochi/client";
import type { VerifiedLongTailQuote } from "@xochi/signer";
/**
 * useIntent: the React interpreter for @xochi/client.
 *
 * The quote -> sign -> execute -> status lifecycle is the machine's
 * (`update(model, msg) -> [model, effects]`, `view(model) -> Receipt`). This
 * hook owns none of its decisions. It does three things:
 *
 *  1. Tells the machine what React knows: the panel's trade, the connected
 *     wallet, tab visibility, the intent stream. Every message is stamped with
 *     `Date.now()` and `document.hidden`, so the machine reads no clock itself.
 *  2. Performs the effects the machine asks for -- intentAPI calls, wagmi
 *     signatures, the permit approval, the deposit-attestation proof, timers,
 *     log lines -- and feeds each outcome back as a message.
 *  3. Renders: the model's fields in the shape the trade panel has always
 *     read, plus `receipt` (`view(model)`).
 */

import { noteSignFailure, watchSignStall } from "../lib/signFailure.js";
import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useAccount, useSignTypedData } from "wagmi";
import {
  init,
  update,
  view,
  canSignQuote,
  holdsCurrentQuote,
  canAllocateDepositQuote,
  isTerminalIntentStatus,
  getIntentSupportCode,
  getQuoteSupportCode,
  LOADING_STATES,
  POLL_INFLIGHT_STATES,
  type Context,
  type EscrowStatusData,
  type Effect,
  type Model,
  type MsgBody,
  type Receipt,
  type QuoteRequest,
  type StructuredError,
  type StoredDepositAttestation,
  type TimerName,
} from "@xochi/client";
import { anonymousIntentAPI, intentAPI } from "../lib/intentAPI.js";
import { getWalletSessionGeneration, hasWalletSession } from "../lib/walletSession.js";
import { debugLog } from "../lib/debug.js";
import { reportError } from "../lib/errorReport.js";
import { prepareTypedDataForSigning } from "../lib/eip712.js";
import { hostBridge } from "../lib/hostBridge.js";
import { createTradeLifecycle } from "../lib/tradeLifecycle.js";
import {
  SOLVER_PIN,
  PULL_RECIPIENTS,
  LONG_TAIL_SELLERS,
  LONG_TAIL_DEPLOYMENT,
  DEPOSIT_ATTESTATION_PIN,
  machineEscrowPins,
} from "../config.js";
import { usePermit } from "./usePermit.js";
import { useTierInfo } from "./useTierInfo.js";
import { useWalletSession } from "./useWalletSession.js";
import { useIntentStream } from "./useIntentStream.js";
import type {
  IntentStatus,
  QuoteResponse,
  ChainId,
  SelectableChainId,
  SettlementType,
  IntentWebSocketMessage,
  RaceWebSocketMessage,
  PermitType,
  OriginApproval,
} from "../types/intent.js";
import { isChainId } from "../types/intent.js";
import { createSwapQuoteDiagnostics, reportDiag, swapDiagReport } from "../lib/diagnostics.js";

/**
 * usePermit needs an EVM chain id. On a non-EVM (Tron) deposit-route origin the
 * hook is disabled, so this placeholder is never used for a real read.
 */
const PERMIT_PLACEHOLDER_CHAIN: ChainId = 8453;

// ============================================================
// Hook Types
// ============================================================

export interface UseIntentParams {
  // Origin can be non-EVM (Tron deposit route); destination too.
  fromChainId: SelectableChainId;
  toChainId: SelectableChainId;
  fromToken: string;
  toToken: string;
  settlementPreference: SettlementType;
  /** The exact current live route advertises the requested settlement mode. */
  settlementAuthorized: boolean;
  expandedRoute?: ExpandedRoutePolicy;
  verifyRecipientAuthority?: (() => Promise<boolean>) | undefined;
  trustScore?: number;
  slippageBps?: number;
  /** Recipient on the destination chain (non-EVM routes); omit for EVM. */
  recipientAddress?: string;
  /**
   * zk.money tag (no `@`, lowercased) in place of a recipient; the Worker
   * resolves it and binds the address into the quote. Omit otherwise.
   */
  recipientTag?: string;
  /**
   * Refund destination on the ORIGIN chain (deposit-route origins only).
   * Omit for EVM origins, which refund to the connected wallet.
   */
  refundAddress?: string;
  /** Stealth meta-address for stealth settlements */
  stealthMetaAddress?: {
    spendingPubKey: string;
    viewingPubKey: string;
    chainId: ChainId;
  };
  /** Enable failed-intent support codes in the swap panel. */
  showFailureSupport?: boolean;
  enableHighFeeAcknowledgement?: boolean;
  /** Report quote stages for the swap panel. Analytics consent is owned by the host. */
  swapFunnel?: boolean;
  /**
   * A confirm modal is open: the pre-expiry refresh still runs, but silently,
   * and returning to the tab asks for no new quote.
   */
  paused?: boolean;
  quotesSuspended?: boolean;
  /** Independently reviewed legs keep their held quote until expiry; refresh only on a user action. */
  manualQuoteRefresh?: boolean;
  /** Referral and promo codes the host set on the frame (`ref`, `promo`), sent on every quote. */
  ref?: string;
  promo?: string;
  /**
   * Report this intent's failures to a host that asked (`diag:failure`, see
   * lib/diagnostics). `usd` is read at the failing step: the order's USD value
   * at live prices, or null when none is known (no range is sent then).
   */
  diagnostics?: { readonly usd: number | null };
}

export interface UseIntentReturn {
  // State
  status: IntentStatus;
  quote: QuoteResponse | null;
  // String for most failures; a StructuredError on 429/503 so ErrorDisplay can
  // categorize by code and run the retry countdown.
  error: string | StructuredError | null;
  quoteSupportCode?: string;
  highFeeReview?: HighFeeReview;
  acknowledgeHighFee: (review: HighFeeReview) => void;
  signInForHighFeeReview: (review: HighFeeReview) => Promise<boolean>;
  /** The review card closed without an acknowledgement: input-driven re-quotes resume. */
  dismissHighFeeReview: (review: HighFeeReview) => void;
  /**
   * An amount is being dragged: until it is let go no quote is asked for, lands
   * or expires, so the one on screen stays. What came due meanwhile happens
   * then; ask for the amount let go of first, and none of it is for an older one.
   */
  holdQuotes: (held: boolean) => void;
  liquidityHintUsd?: number;
  intentSupportCode?: string;
  /** Plain-language refund explanation; non-null only on a `refunded` status. */
  refundReason: string | null;
  txHash: string | null;
  receivingTxHash: string | null;
  /** Public fill receipt (Riddler #632) + its chain; drives the receipt CTA + settled state. */
  settlementTxHash: string | null;
  settlementChainId: ChainId | null;
  /** Riddler's granular fill substatus; see IntentState.substatus (xochi#376). */
  substatus: string | null;
  reconciling: boolean;
  intentId: string | null;
  quoteId: string | null;
  /** Wallet account this quote was bound to; owns the local activity log entry. */
  quotedAddress: string | null;
  /**
   * Pay amount (base units) the held quote was requested at. Receipt figures
   * derive from THIS, not the live input field; see IntentState.
   */
  quotedFromAmount: string | null;
  /**
   * The amount the held quote was asked for and the field it was typed in
   * (item 404). On `receive` it is the payout and `quotedFromAmount` is the
   * input the solver sized for it.
   */
  quotedAmount: string | null;
  quotedSide: AmountSide | null;
  /** The request a held declined quote answered (origin chain, token address, amount). */
  declinedRequest: { fromChainId: number; fromToken: string; fromAmount: string } | null;
  /**
   * The VERIFIED deposit binding (signed fields + signature). Persist THIS with
   * the swap record: a resumed deposit address must be re-proven, not trusted
   * because it came from our own storage. Null on any non-deposit route.
   */
  attestedDeposit: StoredDepositAttestation | null;
  /** The status poll has hit its ceiling and stopped for this intent. */
  pollExhausted: boolean;
  /**
   * The latest status read was the status-only view (`legs_withheld`): its
   * on-chain legs go only to a wallet session for the intent's owner (SPEC §5.1).
   * Null before any status read of this intent: there is no verdict yet.
   */
  legsWithheld: boolean | null;
  /**
   * The latest status poll's escrow fields (`IntentState.escrow`), on an
   * escrow order; null elsewhere. A Canton order's progress is read off these
   * and the lock, never off `status` alone.
   */
  escrow: EscrowStatusData | null;
  /** The held firm long-tail quote's verified terms (`IntentState.longTailTerms`); null elsewhere. */
  longTailTerms: VerifiedLongTailQuote | null;

  /** What the user is told about this trade: `view(model)`. */
  receipt: Receipt;
  /** Safe execution failure, never an ordinary quote refusal. */
  notExecuted: boolean;

  // Derived state
  isLoading: boolean;
  canSign: boolean;
  canAllocateDepositRoute: boolean;
  feeRate: string;
  tierName: string;

  // Approval state (origin pull)
  permitType: PermitType;
  /** Whether the pull needs an approval transaction first, from the on-chain allowance. */
  approval: OriginApproval;
  approvalMayNeedReset: boolean;
  isApproving: boolean;
  unlimitedApproval: boolean;
  setUnlimitedApproval: (enabled: boolean) => void;

  // Actions
  /** Quote `amount` typed in the pay field, or (item 404) in the receive field. */
  requestQuote: (amount: string, side?: AmountSide) => void;
  /** Allocate the currently priced Tron route. Idempotent across transient retries. */
  allocateDepositRoute: () => Promise<boolean>;
  /**
   * Sign the held quote. Given the quote the caller drew, sign only that one: a newer
   * one may have landed and not be on screen yet. True when it began.
   */
  sign: (shown?: UseIntentReturn["quote"]) => boolean;
  /**
   * Stop waiting on a wallet prompt and keep the reviewed quote available.
   * True when the sign ceremony ended; false when the intent had already left
   * `signing` (the wallet answered and the execute went out first).
   */
  cancelSign: () => boolean;
  /** Second signing step (deep-link wallets): sign the origin pull, then execute. */
  signPull: () => void;
  reset: () => void;
  /**
   * Adopt an already-dispatched intent the hook has no memory of, so its status
   * poll re-arms and drives it to a terminal state. For restoring a swap a
   * mobile tab lost to eviction during a wallet round-trip (xochi#339); the id,
   * status and owner all come from the persisted local activity record.
   *
   * `owner` is the wallet the record was filed under, and becomes the adopted
   * intent's `quotedAddress`. It is not optional: see `buildResumedState`.
   *
   * `depositDeadline` is the persisted deposit-acceptance window on a deposit
   * route, and is what the status poll sizes its ceiling from. Omit or pass null
   * on a pull route.
   */
  resume: (
    intentId: string,
    status: IntentStatus,
    owner: string,
    depositDeadline?: number | null,
    input?: { amount: string; side: AmountSide },
  ) => void;

  // Two-step signing (deep-link wallets, e.g. mobile WalletConnect)
  /** True while awaiting the user's explicit tap for the pull signature (step 2). */
  awaitingPull: boolean;
  /** True while the pull signature prompt (step 2) is in flight. */
  isSigningPull: boolean;

  // Quote refresh
  quoteExpiresIn: number | null;
  refreshQuote: (forceRefresh?: boolean) => void;

  /**
   * Live race telemetry for the in-flight intent, empty until Riddler emits
   * frames for the route (and always empty when the quote carried no stream
   * topic). DISPLAY ONLY: status truth is unchanged by anything here.
   */
  raceEvents: RaceWebSocketMessage[];

  /**
   * Measured solver fill time in ms (submit -> filled), for the success
   * receipt. Excludes wallet-signing time. Null when it cannot be measured
   * honestly -- a poll-only completion, or no fill yet -- and the receipt then
   * shows nothing rather than a number rounded to the poll interval.
   */
  fillMs: number | null;
}

// ============================================================
// Runtime: the effect interpreter (the mutable half the machine does not have)
// ============================================================

interface HighFeeReview {
  quote: QuoteResponse;
  expiresAt?: number;
  needsSignIn: boolean;
}

interface WalletHighFeeReview {
  display: HighFeeReview;
  token?: string;
  request: QuoteRequest;
  generation: number;
  intent: Model["intent"];
  quoteKey: string;
}

type HighFeeReviewReply = Omit<WalletHighFeeReview, "intent">;

function sameReviewRequest(left: QuoteRequest, right: QuoteRequest): boolean {
  const { deadline: _left, ...terms } = left;
  const { deadline: _right, ...current } = right;
  return JSON.stringify(terms) === JSON.stringify(current);
}

type SignTypedDataAsync = ReturnType<typeof useSignTypedData>["signTypedDataAsync"];

/** What the runtime reads from the latest render. Rebound every render. */
interface Bindings {
  /** The panel and wallet as rendered; every dispatch syncs the machine to it first. */
  ctx: Context;
  ctxKey: string;
  quoteKey: string;
  /** Current exact live-route settlement authority; read again when async wallet work returns. */
  settlementAuthorized: boolean;
  verifyRecipientAuthority?: (() => Promise<boolean>) | undefined;
  manualQuoteRefresh: boolean;
  showFailureSupport: boolean;
  enableHighFeeAcknowledgement: boolean;
  swapFunnel: boolean;
  diagnostics: { readonly usd: number | null } | undefined;
  render: (model: Model, failure: Runtime["intentFailure"]) => void;
  signTypedDataAsync: SignTypedDataAsync;
  ensureSession: () => Promise<string | null>;
  ensureApproval: (amount: bigint) => Promise<boolean>;
  resetApproval: () => void;
}

interface ArmedTimer {
  handle: ReturnType<typeof setTimeout>;
  repeat: boolean;
}

interface Runtime {
  model: Model;
  /** False once unmounted: nothing is performed or applied after teardown. */
  live: boolean;
  /** A dispatched, polled or adopted order, never merely a quote request. */
  executionIntentId: string | null;
  /** The SDK keeps a failed poll's safety verdict, but drops its raw substatus. */
  failureSubstatus: { intentId: string; substatus: string | null } | null;
  /** A terminal execute answer can arrive before the machine reconciles its failure. */
  intentFailure: { intentId: string; owner: string; code: string } | null;
  quoteFailure: { intent: Model["intent"]; quoteKey: string; code?: string } | null;
  bindings: Bindings | null;
  highFeeReview: WalletHighFeeReview | null;
  acknowledgeHighFee: (review: HighFeeReview) => void;
  signInForHighFeeReview: (review: HighFeeReview) => Promise<boolean>;
  dismissHighFeeReview: (review: HighFeeReview) => void;
  /**
   * An open review holds its terms: each firm quote takes a venue inventory
   * hold until expiry, so the same trade is not re-quoted until the user acts.
   */
  holdsHighFeeReview: (amount: string, side: AmountSide) => boolean;
  /** See `UseIntentReturn.holdQuotes`. */
  holdQuotes: (held: boolean) => void;
  dispatch: (body: MsgBody) => void;
  /** A promise for one explicit allocation, settled when the machine reports it. */
  allocate: () => Promise<boolean>;
  stop: () => void;
}

/** What asks for, applies or ends a quote without the user (`holdQuotes`). */
const movesQuote = (body: MsgBody): boolean =>
  body.type === "TimerFired"
    ? body.timer === "debounce" || body.timer === "refresh" || body.timer === "expiry"
    : body.type === "QuoteReplied" ||
      body.type === "SessionReplied" ||
      body.type === "VisibilityChanged";

interface QueuedMsg {
  body: MsgBody;
  supportCode?: string;
  review?: HighFeeReviewReply;
}

function createRuntime(initial: Model): Runtime {
  const queue: QueuedMsg[] = [];
  /** What came due while quotes are held; null while they are not. */
  let due: QueuedMsg[] | null = null;
  let draining = false;
  const timers = new Map<TimerName, ArmedTimer>();
  const allocations = new Map<string, (ok: boolean) => void>();
  // One controller per quote flight on the wire. The machine already ignores a
  // superseded flight's reply; aborting it also frees the connection, so the
  // latest request is the only one left in the air.
  const quoteFetches = new Map<string, AbortController>();
  const abortSupersededQuotes = (flights: Model["flights"]): void => {
    for (const [id, controller] of quoteFetches) {
      if (flights.some((flight) => flight.id === id)) continue;
      controller.abort();
      quoteFetches.delete(id);
    }
  };
  let refs = 0;
  let acknowledged: WalletHighFeeReview | null = null;
  let dismissed: HighFeeReview | null = null;

  const clearTimer = (timer: TimerName): void => {
    due &&= due.filter(({ body }) => body.type !== "TimerFired" || body.timer !== timer);
    const armed = timers.get(timer);
    if (!armed) return;
    // Paired, not interchangeable: fake timers refuse an interval cleared with
    // clearTimeout.
    if (armed.repeat) clearInterval(armed.handle);
    else clearTimeout(armed.handle);
    timers.delete(timer);
  };

  const tradeEvents = createTradeLifecycle();
  const swapQuoteDiagnostics = createSwapQuoteDiagnostics();

  const dispatch = (body: MsgBody, supportCode?: string, review?: HighFeeReviewReply): void => {
    if (!rt.live) return;
    // An amount is about to be asked for: the old quote running out says nothing of it.
    if (body.type === "TimerFired" && body.timer === "expiry" && !due && timers.has("debounce"))
      return;
    if (due && movesQuote(body)) {
      // A repeating timer comes due once.
      if (body.type === "TimerFired")
        due = due.filter((held) => held.body.type !== body.type || held.body.timer !== body.timer);
      due.push({ body, supportCode, review });
      return;
    }
    queue.push({ body, supportCode, review });
    // An effect can answer synchronously (a skipped session check); queue it
    // behind the message being processed rather than re-enter `update`.
    if (draining) return;
    draining = true;
    try {
      let next: (typeof queue)[number] | undefined;
      while ((next = queue.shift()) !== undefined) step(next.body, next.supportCode, next.review);
    } finally {
      draining = false;
    }
  };

  const step = (body: MsgBody, supportCode?: string, review?: HighFeeReviewReply): void => {
    const io = rt.bindings;
    if (!io || !rt.live) return;
    const stamp = { now: Date.now(), hidden: document.hidden };
    const effects: Effect[] = [];
    let model = rt.model;
    if (body.type !== "ContextChanged" && JSON.stringify(model.ctx) !== JSON.stringify(io.ctx)) {
      const [synced, fx] = update(model, { type: "ContextChanged", ctx: io.ctx, ...stamp });
      model = synced;
      effects.push(...fx);
    }
    const [after, fx] = update(model, { ...body, ...stamp });
    effects.push(...fx);
    const fetchingQuote = effects.some(
      (effect) => effect.type === "Api" && effect.call.op === "quote",
    );
    if (
      after.intent !== rt.model.intent ||
      rt.quoteFailure?.quoteKey !== io.quoteKey ||
      body.type === "QuoteRequested" ||
      body.type === "RefreshRequested" ||
      body.type === "ResetRequested" ||
      fetchingQuote
    ) {
      rt.quoteFailure = null;
      rt.highFeeReview = null;
    }
    // Only a reply the machine applied to the visible trade may supply a code.
    // Keep it outside replayable messages, the model, and host event payloads.
    if (
      body.type === "QuoteReplied" &&
      !fetchingQuote &&
      model.flights.some((flight) => flight.id === body.flight && flight.stage === "api") &&
      after.intent !== model.intent &&
      after.intent.error
    ) {
      rt.quoteFailure = { intent: after.intent, quoteKey: io.quoteKey, code: supportCode };
      if (
        review &&
        after.intent.status === "failed" &&
        after.intent.quote === review.display.quote
      ) {
        rt.highFeeReview = { ...review, intent: after.intent };
      }
    }
    const adoptedOrder =
      body.type === "ResumeRequested" &&
      after.intent !== model.intent &&
      after.intent.intentId === body.intentId;
    if (
      adoptedOrder ||
      body.type === "ResetRequested" ||
      after.intent.intentId !== rt.model.intent.intentId ||
      after.intent.quotedAddress !== rt.model.intent.quotedAddress ||
      fetchingQuote
    ) {
      rt.executionIntentId = null;
      rt.failureSubstatus = null;
    }
    const owner = after.intent.quotedAddress;
    if (
      adoptedOrder ||
      rt.intentFailure?.intentId !== after.intent.intentId ||
      rt.intentFailure?.owner !== io.ctx.wallet.address?.toLowerCase() ||
      body.type === "ResetRequested" ||
      body.type === "RefreshRequested" ||
      body.type === "QuoteRequested" ||
      body.type === "SignRequested" ||
      fetchingQuote ||
      (after.intent.status !== "failed" &&
        (model.intent.status === "failed" || isTerminalIntentStatus(after.intent.status)))
    ) {
      rt.intentFailure = null;
    }
    if (
      io.showFailureSupport &&
      supportCode &&
      owner &&
      owner.toLowerCase() === io.ctx.wallet.address?.toLowerCase() &&
      after.intent.intentId &&
      after.intent.intentId === model.intent.intentId &&
      ((body.type === "ExecuteReplied" &&
        model.sign?.id === body.flow &&
        model.sign.stage === "execute" &&
        !isTerminalIntentStatus(model.intent.status) &&
        (after.intent.status === "failed" || !isTerminalIntentStatus(after.intent.status)) &&
        after.sign !== model.sign) ||
        (body.type === "StatusReplied" &&
          model.intent.status !== "failed" &&
          after.intent.status === "failed"))
    ) {
      rt.intentFailure = {
        intentId: after.intent.intentId,
        owner: owner.toLowerCase(),
        code: supportCode,
      };
    }
    if (
      effects.some(
        (effect) =>
          effect.type === "Api" && (effect.call.op === "execute" || effect.call.op === "status"),
      ) ||
      adoptedOrder
    ) {
      rt.executionIntentId = after.intent.intentId;
    }
    if (
      body.type === "StatusReplied" &&
      body.result.ok &&
      body.result.status &&
      !("notFound" in body.result.status) &&
      body.result.status.status === "failed" &&
      model.intent.status !== "failed" &&
      after.intent.status === "failed" &&
      after.intent.intentId !== null &&
      after.intent.intentId === model.intent.intentId &&
      rt.executionIntentId === after.intent.intentId
    ) {
      // Preserve metadata only after the SDK accepts the terminal transition:
      // ignored stale/foreign replies cannot change it or the SDK safety verdict.
      rt.failureSubstatus = {
        intentId: after.intent.intentId,
        substatus: body.result.status.substatus ?? null,
      };
    }
    if (hostBridge) {
      // Reporting to the host is a side channel: widget-lib's `emit` throws on an
      // event the host would drop, and that must not abort the step that moves
      // the trade (its model, render and effects below).
      for (const event of tradeEvents(model, after, body, io.swapFunnel, fetchingQuote)) {
        try {
          hostBridge.emit(event);
        } catch (err) {
          console.error(`[useIntent] Dropped host event ${event.name}`, err);
        }
      }
    }
    if (io.diagnostics) {
      const report = swapDiagReport(model, after, body, io.diagnostics.usd);
      if (report !== null && (!io.swapFunnel || report.stage !== "quote")) reportDiag(report);
    }
    if (io.swapFunnel) {
      const report = swapQuoteDiagnostics(model, after, body);
      if (report !== null) reportDiag(report);
    }
    rt.model = after;
    abortSupersededQuotes(after.flights);
    io.render(after, rt.intentFailure);
    for (const effect of effects) perform(effect, io);
  };

  const fail = (err: unknown) => ({ ok: false as const, error: reportError(err) });

  const rejectStaleWalletReply = (): void => {
    const wasSigning = rt.model.intent.status === "signing";
    dispatch({ type: "CancelSignRequested" });
    if (wasSigning && rt.model.intent.status === "quoted") {
      dispatch({ type: "ResetRequested" });
    }
  };

  /** Run one effect, and report its outcome back to the machine. */
  const perform = (effect: Effect, io: Bindings): void => {
    switch (effect.type) {
      case "Emit": {
        const event = effect.event;
        if (event.kind === "allocation") {
          allocations.get(event.ref)?.(event.ok);
          allocations.delete(event.ref);
        } else if (event.level === "debug") {
          debugLog(event.message, ...event.data);
        } else {
          console[event.level](event.message, ...event.data);
        }
        return;
      }

      case "Timer": {
        const call = effect.call;
        clearTimer(call.timer);
        if (call.op === "clear" || (call.timer === "refresh" && io.manualQuoteRefresh)) return;
        const fire = () => dispatch({ type: "TimerFired", timer: call.timer });
        const handle = call.repeat
          ? setInterval(fire, call.ms)
          : setTimeout(() => {
              timers.delete(call.timer);
              fire();
            }, call.ms);
        timers.set(call.timer, { handle, repeat: call.repeat });
        return;
      }

      case "Api": {
        const call = effect.call;
        if (call.op === "quote") {
          const reply = { type: "QuoteReplied" as const, flight: call.flight };
          const supportCode = (result: unknown) =>
            rt.bindings?.quoteKey === io.quoteKey ? getQuoteSupportCode(result) : undefined;
          const client =
            call.request.expandedQuote && call.request.preview ? anonymousIntentAPI : intentAPI;
          const controller = new AbortController();
          quoteFetches.set(call.flight, controller);
          const settled = (): boolean => {
            if (quoteFetches.get(call.flight) === controller) quoteFetches.delete(call.flight);
            return !controller.signal.aborted;
          };
          const generation = getWalletSessionGeneration();
          const review = acknowledged;
          const acceptedReview =
            review?.token &&
            review.generation === generation &&
            sameReviewRequest(review.request, call.request)
              ? review
              : null;
          acknowledged = null;
          const request = acceptedReview
            ? { ...acceptedReview.request, highFeeAcknowledgementToken: acceptedReview.token }
            : call.request;
          client
            .getQuote(request, {
              // An identical Stealth swap still needs a fresh venue quote for
              // its one-time payout. Never replay a previous order from cache.
              forceRefresh:
                call.forceRefresh ||
                io.enableHighFeeAcknowledgement ||
                (io.swapFunnel && !!request.stealthMetaAddress),
              signal: controller.signal,
            })
            .then(
              (quote) => {
                if (settled()) {
                  // Keep the capability outside the replayable SDK and telemetry.
                  const { highFeeAcknowledgementToken, ...terms } = quote;
                  const current = rt.bindings;
                  const expiresAt = terms.highFeeAcknowledgementExpiresAt;
                  const walletSession = !!request.wallet && hasWalletSession(request.wallet);
                  const candidate =
                    current?.enableHighFeeAcknowledgement &&
                    current.quoteKey === io.quoteKey &&
                    generation === getWalletSessionGeneration() &&
                    !!request.wallet &&
                    !request.preview &&
                    !terms.preview &&
                    !!terms.intentId &&
                    !!terms.quoteId &&
                    terms.success &&
                    !terms.canSolve &&
                    terms.highFeeAcknowledgementRequired === true &&
                    (request.swapKind === "exact_output"
                      ? terms.toAmount === request.outputAmount
                      : terms.fromAmount === request.fromAmount) &&
                    (!walletSession ||
                      (highFeeAcknowledgementToken &&
                        expiresAt !== undefined &&
                        terms.highFeePolicyVersion !== undefined))
                      ? {
                          display: { quote: terms, expiresAt, needsSignIn: !walletSession },
                          token: walletSession ? highFeeAcknowledgementToken : undefined,
                          request: acceptedReview?.request ?? call.request,
                          generation,
                          quoteKey: io.quoteKey,
                        }
                      : undefined;
                  dispatch(
                    { ...reply, result: { ok: true, quote: terms } },
                    supportCode(quote),
                    candidate,
                  );
                }
              },
              // A cancelled request is not a failed quote: nothing to report.
              (err: unknown) => {
                if (settled()) {
                  const result = fail(err);
                  const previous = rt.model.intent;
                  dispatch({ ...reply, result }, supportCode(err));
                  const value = result.error.value;
                  const category = typeof value === "object" ? value?.errorCategory : undefined;
                  if (
                    acceptedReview &&
                    (category === "high_fee_review_expired" ||
                      category === "high_fee_review_invalid") &&
                    rt.bindings?.quoteKey === io.quoteKey &&
                    rt.model.intent !== previous &&
                    rt.quoteFailure?.intent === rt.model.intent &&
                    generation === getWalletSessionGeneration()
                  ) {
                    dispatch({ type: "RefreshRequested", forceRefresh: true });
                  }
                }
              },
            );
        } else if (call.op === "execute") {
          const reply = { type: "ExecuteReplied" as const, flow: call.flow };
          // The read token is dropped unread: under SPEC §5.1 (0.11.0) it
          // reveals nothing past the status-only view, and it must never enter
          // the machine (its msgs are a replayable log).
          intentAPI.execute(call.request).then(
            (result) => {
              const { readToken: _readToken, ...response } = result;
              dispatch({ ...reply, result: { ok: true, response } }, getIntentSupportCode(result));
            },
            (err: unknown) => dispatch({ ...reply, result: fail(err) }, getIntentSupportCode(err)),
          );
        } else {
          const reply = { type: "StatusReplied" as const, gen: call.gen, attempt: call.attempt };
          const owner = rt.model.intent.quotedAddress;
          const wantsSupportCode =
            io.showFailureSupport &&
            owner !== null &&
            owner.toLowerCase() === io.ctx.wallet.address?.toLowerCase() &&
            hasWalletSession(owner);
          const generation = getWalletSessionGeneration();
          intentAPI
            .getIntentStatus(call.intentId, wantsSupportCode ? { supportCode: true } : undefined)
            .then(
              (status) => {
                const code =
                  wantsSupportCode && generation === getWalletSessionGeneration()
                    ? getIntentSupportCode(status)
                    : undefined;
                dispatch(
                  {
                    ...reply,
                    result: { ok: true, status: code && status ? { ...status } : status },
                  },
                  code,
                );
              },
              (err: unknown) => dispatch({ ...reply, result: fail(err) }),
            );
        }
        return;
      }

      case "Wallet": {
        const call = effect.call;
        if (call.op === "ensureSession") {
          const reply = { type: "SessionReplied" as const, flight: call.flight };
          // A background refresh never opens a surprise wallet prompt after the
          // stored session disappears.
          const wallet = rt.model.ctx.wallet.address;
          if (!call.interactive && !(wallet && hasWalletSession(wallet))) {
            dispatch({ ...reply, result: "skipped" });
            return;
          }
          io.ensureSession().then(
            (token) => dispatch({ ...reply, result: token ? "ok" : "refused" }),
            (err: unknown) => {
              console.error("[useIntent] Wallet sign-in failed:", err);
              dispatch({ ...reply, result: "refused" });
            },
          );
        } else if (call.op === "signTypedData") {
          if (
            rt.model.sign?.id !== call.flow ||
            !rt.bindings?.settlementAuthorized ||
            rt.bindings.ctxKey !== io.ctxKey
          )
            return;
          const reply = { type: "SignReplied" as const, flow: call.flow, purpose: call.purpose };
          const prepared = prepareTypedDataForSigning(call.typedData, call.chainId ?? undefined);
          // A request the wallet never answers (a relay that lost it) counts as a
          // failure too, for the mobile signing tip.
          const settled = watchSignStall();
          io.signTypedDataAsync(prepared).then(
            (signature) => {
              settled();
              const verify = io.verifyRecipientAuthority;
              const finish = (verified: boolean) => {
                // A late check belongs only to the signing ceremony that requested it.
                if (rt.model.sign?.id !== call.flow) return;
                const current = rt.bindings;
                if (
                  verified &&
                  current?.settlementAuthorized &&
                  current.ctxKey === io.ctxKey &&
                  current.verifyRecipientAuthority === verify
                ) {
                  dispatch({ ...reply, result: { ok: true, signature } });
                } else {
                  rejectStaleWalletReply();
                }
              };
              const lastSignature =
                call.purpose === "pull" || !rt.model.intent.quote?.pullAuthorization;
              if (verify && lastSignature && rt.model.sign?.id === call.flow) {
                // This reply drives execute synchronously. Read the host authority
                // after the final wallet prompt, before releasing the signature.
                void Promise.resolve()
                  .then(verify)
                  .then(finish, () => finish(false));
              } else {
                finish(true);
              }
            },
            (err: unknown) => {
              settled();
              // A failure that is not a decline: the mobile signing tip may help.
              noteSignFailure(err);
              const current = rt.bindings;
              if (current?.settlementAuthorized && current.ctxKey === io.ctxKey) {
                dispatch({ ...reply, result: fail(err) });
              } else {
                rejectStaleWalletReply();
              }
            },
          );
        } else if (call.op === "ensureApproval") {
          if (
            rt.model.sign?.id !== call.flow ||
            !rt.bindings?.settlementAuthorized ||
            rt.bindings.ctxKey !== io.ctxKey
          )
            return;
          const reply = { type: "ApprovalReplied" as const, flow: call.flow };
          io.ensureApproval(BigInt(call.amount)).then(
            (approved) => {
              const current = rt.bindings;
              if (current?.settlementAuthorized && current.ctxKey === io.ctxKey) {
                dispatch({ ...reply, result: { ok: true, approved } });
              } else {
                rejectStaleWalletReply();
              }
            },
            (err: unknown) => {
              const current = rt.bindings;
              if (current?.settlementAuthorized && current.ctxKey === io.ctxKey) {
                dispatch({ ...reply, result: fail(err) });
              } else {
                rejectStaleWalletReply();
              }
            },
          );
        } else {
          io.resetApproval();
        }
        return;
      }
    }
  };

  const currentReview = (display: HighFeeReview): WalletHighFeeReview | null => {
    const review = rt.highFeeReview;
    const io = rt.bindings;
    return rt.live &&
      review?.display === display &&
      review.intent === rt.model.intent &&
      io?.enableHighFeeAcknowledgement &&
      io.settlementAuthorized &&
      io.quoteKey === review.quoteKey
      ? review
      : null;
  };

  const rt: Runtime = {
    model: initial,
    live: true,
    executionIntentId: null,
    failureSubstatus: null,
    quoteFailure: null,
    highFeeReview: null,
    acknowledgeHighFee: (display) => {
      const review = currentReview(display);
      if (
        !review?.token ||
        !review.request.wallet ||
        review.generation !== getWalletSessionGeneration() ||
        !hasWalletSession(review.request.wallet)
      )
        return;
      if (display.expiresAt !== undefined && display.expiresAt * 1000 > Date.now()) {
        acknowledged = review;
      }
      dispatch({ type: "RefreshRequested", forceRefresh: true });
      acknowledged = null;
    },
    signInForHighFeeReview: async (display) => {
      const review = currentReview(display);
      const io = rt.bindings;
      if (!review?.display.needsSignIn || !review.request.wallet || !io) return false;
      const session = await io.ensureSession();
      if (!session || !hasWalletSession(review.request.wallet) || !currentReview(display))
        return false;
      dispatch({ type: "RefreshRequested", forceRefresh: true });
      return true;
    },
    dismissHighFeeReview: (display) => {
      dismissed = display;
    },
    holdsHighFeeReview: (amount, side) => {
      const review = rt.highFeeReview;
      // An expired review (or, without one, its expired quote) holds nothing.
      const expiresMs =
        review?.display.expiresAt !== undefined
          ? review.display.expiresAt * 1000
          : Date.parse(review?.display.quote.expiry ?? "");
      return (
        !!review &&
        !(expiresMs <= Date.now()) &&
        review.display !== dismissed &&
        review.generation === getWalletSessionGeneration() &&
        currentReview(review.display) !== null &&
        amount === rt.model.amount &&
        side === rt.model.amountSide
      );
    },
    holdQuotes: (held) => {
      if (held) {
        due ??= [];
        return;
      }
      const waiting = due ?? [];
      due = null;
      for (const { body, supportCode, review } of waiting) dispatch(body, supportCode, review);
    },
    intentFailure: null,
    bindings: null,
    dispatch,
    allocate: () =>
      new Promise<boolean>((resolve) => {
        refs += 1;
        const ref = `alloc${refs}`;
        allocations.set(ref, resolve);
        dispatch({ type: "AllocateRequested", key: crypto.randomUUID(), ref });
      }),
    stop: () => {
      rt.live = false;
      rt.highFeeReview = null;
      for (const timer of [...timers.keys()]) clearTimer(timer);
      abortSupersededQuotes([]);
    },
  };
  return rt;
}

// ============================================================
// Hook Implementation
// ============================================================

export function useIntent(params: UseIntentParams): UseIntentReturn {
  // `chainId` is the wallet's ACTUAL chain, from the connection -- not
  // `useChainId()`, which keeps wagmi's last configured chain while the wallet
  // sits on one this app has no config for (xochi#539). Undefined = no connection.
  const { address, connector, chainId } = useAccount();
  // A WalletConnect connection deep-links to a separate wallet app, which will not
  // re-open for a second back-to-back programmatic prompt, so the machine gates
  // the pull signature behind an explicit user tap there.
  const stepwise =
    !!connector && (connector.type === "walletConnect" || connector.id === "walletConnect");
  const { signTypedDataAsync } = useSignTypedData();
  const { ensureSession } = useWalletSession();

  const {
    fromChainId,
    toChainId,
    fromToken,
    toToken,
    settlementPreference,
    recipientAddress,
    recipientTag,
    refundAddress,
    stealthMetaAddress,
    ref,
    promo,
  } = params;
  const trustScore = params.trustScore ?? 0;
  const slippageBps = params.slippageBps ?? 50; // Default 0.5%
  const settlementAuthorized = params.settlementAuthorized;
  const isDepositOrigin = !isChainId(fromChainId);

  const ctx: Context = {
    fromChainId,
    toChainId,
    fromToken,
    toToken,
    settlementPreference,
    expandedRoute: params.expandedRoute,
    quoteAuthorized: settlementAuthorized,
    quotesSuspended: params.quotesSuspended,
    trustScore,
    slippageBps,
    recipientAddress: recipientAddress ?? null,
    recipientTag: recipientTag ?? null,
    refundAddress: refundAddress ?? null,
    stealthMetaAddress: stealthMetaAddress ?? null,
    ref: ref ?? null,
    promo: promo ?? null,
    paused: params.paused ?? false,
    wallet: { address: address ?? null, chainId: chainId ?? null, stepwise },
  };
  // Share the exact trade identity between input-driven quoting and consent.
  // Navigation changes scheduling only. It must not invalidate an outstanding
  // wallet prompt or change the terms the user accepted.
  const { quotesSuspended: _suspended, ...walletContext } = ctx;
  const { paused: _paused, wallet: _wallet, ...trade } = walletContext;
  // Not the wallet's chain: the request never carries it and the signed domain
  // binds the origin chain, so switching onto it keeps the held quote.
  const quoteKey = JSON.stringify([trade, address]);
  const ctxKey = JSON.stringify(walletContext);

  const [rt] = useState(() => {
    const escrows = machineEscrowPins();
    return createRuntime(
      init(
        {
          solverPin: SOLVER_PIN,
          pullRecipients: PULL_RECIPIENTS,
          longTailSellers: LONG_TAIL_SELLERS,
          ...(LONG_TAIL_DEPLOYMENT ? { longTailDeployment: LONG_TAIL_DEPLOYMENT } : {}),
          depositAttestationSigner: DEPOSIT_ATTESTATION_PIN.signer || null,
          // Canton off: no escrow pin, so every escrow quote is refused at ingest.
          ...(escrows ? { escrows } : {}),
        },
        ctx,
        document.hidden,
      ),
    );
  });
  const [model, setModel] = useState<Model>(rt.model);
  const [intentFailure, setIntentFailure] = useState<Runtime["intentFailure"]>(null);
  const approvalQuote = useRef({ quote: model.intent.quote, revision: 0 });
  if (approvalQuote.current.quote !== model.intent.quote) {
    approvalQuote.current = {
      quote: model.intent.quote,
      revision: approvalQuote.current.revision + 1,
    };
  }
  const dispatch = rt.dispatch;

  // Permit handling. Inert on a deposit-route origin. The served
  // pull_authorization is authoritative for the approval method, so an
  // ERC-3009 pull never prompts an approval and a Permit2 pull always approves
  // the canonical Permit2 contract, not the solver. The allowance is compared
  // against the quoted input, which quote ingest holds equal to the served
  // intent's `fromAmount`, so it is the amount `ensureApproval` is asked for.
  const permit = usePermit({
    token: fromToken,
    chainId: isChainId(fromChainId) ? fromChainId : PERMIT_PLACEHOLDER_CHAIN,
    pullAuthorization: model.intent.quote?.pullAuthorization,
    servedMethod: model.intent.quote?.paymentMethod,
    amount:
      model.intent.quotedFromAmount ||
      (model.intent.quote?.eip712Data?.message?.fromAmount as string | undefined) ||
      null,
    enabled: !isDepositOrigin,
    approvalContext: JSON.stringify([
      approvalQuote.current.revision,
      model.intent.quoteId,
      model.amount,
      quoteKey,
    ]),
  });

  // Rebound every render, like a ref: effects run with the latest wallet and
  // permit functions, and every message is judged against the latest context.
  rt.bindings = {
    ctx,
    ctxKey,
    quoteKey,
    settlementAuthorized,
    verifyRecipientAuthority: params.verifyRecipientAuthority,
    manualQuoteRefresh: params.manualQuoteRefresh === true,
    showFailureSupport: params.showFailureSupport === true,
    enableHighFeeAcknowledgement: params.enableHighFeeAcknowledgement === true,
    swapFunnel: params.swapFunnel === true,
    diagnostics: params.diagnostics,
    render: (next, failure) => {
      setModel(next);
      setIntentFailure(failure);
    },
    signTypedDataAsync,
    ensureSession,
    ensureApproval: permit.ensureApproval,
    resetApproval: permit.reset,
  };

  // Mount/unmount. Teardown clears every timer and drops late answers, so a
  // request opened under this tree never applies to a torn-down one.
  useEffect(() => {
    rt.live = true;
    return rt.stop;
  }, [rt]);

  // The panel or the wallet changed: the machine's reactive rules (the wallet
  // watcher, the preview upgrade) run on it.
  useEffect(() => {
    dispatch({ type: "ContextChanged", ctx });
    // Keyed by value: callers pass a fresh params object every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctxKey, params.quotesSuspended, dispatch]);

  // Tab visibility: a returning tab re-quotes a stale price and snaps an
  // in-flight phase forward (mobile throttles timers while backgrounded).
  useEffect(() => {
    const onVisibility = () => dispatch({ type: "VisibilityChanged" });
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [dispatch]);

  // The per-intent capability stream: an accelerator only. In-flight status
  // frames go through the same machine path as the poll; race frames stay
  // display-only telemetry.
  const onStreamStatus = useCallback(
    (message: IntentWebSocketMessage) => dispatch({ type: "StreamStatus", message }),
    [dispatch],
  );
  const { raceEvents } = useIntentStream(
    model.intent.quote?.streamTopic,
    POLL_INFLIGHT_STATES.includes(model.intent.status),
    onStreamStatus,
  );

  // Fill time shown on the receipt. Prefer the SERVER's race clock when Riddler
  // emitted race frames; otherwise the machine's inline (execute-reply) measure.
  // Null renders nothing, never a poll-quantized number dressed as a measurement.
  const fillMs = useMemo(() => {
    const won = raceEvents.find((e) => e.type === "race_won" && e.elapsedMs != null);
    return won?.elapsedMs ?? model.clientFillMs;
  }, [raceEvents, model.clientFillMs]);

  const tier = useTierInfo(trustScore);
  const receipt = useMemo(() => view(model), [model]);

  // ============================================================
  // Actions
  // ============================================================

  // Keyed to the quote-relevant context on purpose: callers re-request when
  // this identity changes (useSwapAmount's quote effect), which is how a new
  // recipient, settlement mode or arriving stealth keys get a fresh quote.
  // Authorization is a separate live-route verdict: changing it re-runs the
  // caller's quote effect, but it is never serialized into a solver request.
  const previousQuoteKey = useRef(quoteKey);
  const requestQuote = useCallback(
    (amount: string, side: AmountSide = "pay"): void => {
      if (!settlementAuthorized || params.quotesSuspended) return;
      if (rt.holdsHighFeeReview(amount, side)) return;
      if (
        rt.model.intent.quote?.depositAddress &&
        holdsCurrentQuote(rt.model) &&
        amount === rt.model.amount &&
        side === rt.model.amountSide
      )
        return;
      dispatch({ type: "QuoteRequested", amount, side });
    },
    [dispatch, quoteKey, ensureSession, settlementAuthorized, params.quotesSuspended, rt],
  );

  const allocateDepositRoute = useCallback(
    (): Promise<boolean> => (settlementAuthorized ? rt.allocate() : Promise.resolve(false)),
    [rt, settlementAuthorized],
  );

  const sign = useCallback<UseIntentReturn["sign"]>(
    (shown) => {
      if (!settlementAuthorized) return false;
      if (shown !== undefined && shown !== rt.model.intent.quote) return false;
      dispatch({ type: "SignRequested" });
      const { status } = rt.model.intent;
      // A deposit route signs nothing: its address is the next step.
      return status === "signing" || status === "awaiting_deposit";
    },
    [rt, dispatch, settlementAuthorized],
  );
  const cancelSign = useCallback((): boolean => {
    if (rt.model.intent.status !== "signing") return false;
    dispatch({ type: "CancelSignRequested" });
    return rt.model.intent.status !== "signing";
  }, [rt, dispatch]);
  const signPull = useCallback((): void => {
    if (settlementAuthorized) dispatch({ type: "PullSignRequested" });
  }, [dispatch, settlementAuthorized]);
  const reset = useCallback(() => {
    dispatch({ type: "ResetRequested" });
  }, [dispatch]);
  const refreshQuote = useCallback(
    (forceRefresh = false): void => {
      rt.intentFailure = null;
      setIntentFailure(null);
      if (settlementAuthorized) dispatch({ type: "RefreshRequested", forceRefresh });
    },
    [dispatch, settlementAuthorized, rt],
  );

  useEffect(() => {
    if (previousQuoteKey.current === quoteKey) return;
    previousQuoteKey.current = quoteKey;
    if (model.intent.status !== "signing") return;

    dispatch({ type: "CancelSignRequested" });
    const cancelledStatus = rt.model.intent.status;
    if (cancelledStatus === "signing" || cancelledStatus === "quoted") {
      dispatch({ type: "ResetRequested" });
    }
  }, [dispatch, model.intent.status, quoteKey, rt]);

  // Revoke every pre-dispatch artifact as soon as exact live-route authority is
  // lost. Reset drops held and in-flight quotes plus queued refresh work. The
  // runtime also rechecks authority when asynchronous wallet work returns, so a
  // wallet response cannot outrun this effect. Dispatched orders stay untouched.
  useEffect(() => {
    if (settlementAuthorized) return;
    const status = model.intent.status;
    if (status === "signing") {
      dispatch({ type: "CancelSignRequested" });
      const cancelledStatus = rt.model.intent.status;
      if (cancelledStatus === "signing" || cancelledStatus === "quoted") {
        dispatch({ type: "ResetRequested" });
      }
      return;
    }
    if (status === "pending" || status === "quoting" || status === "quoted") {
      dispatch({ type: "ResetRequested" });
    }
  }, [dispatch, model.intent.status, settlementAuthorized]);
  const resume = useCallback<UseIntentReturn["resume"]>(
    (intentId, status, owner, depositDeadline, input) =>
      dispatch({
        type: "ResumeRequested",
        input,
        intentId,
        status,
        owner,
        depositDeadline: depositDeadline ?? null,
      }),
    [dispatch],
  );

  const state = model.intent;
  const currentQuoteFailure =
    settlementAuthorized &&
    rt.quoteFailure?.intent === state &&
    rt.quoteFailure.quoteKey === quoteKey
      ? rt.quoteFailure
      : null;
  return {
    // State
    status: state.status,
    quote:
      state.quote?.quoteKind &&
      (state.status === "quoted" || state.status === "quoting") &&
      (!settlementAuthorized ||
        JSON.stringify(model.ctx.expandedRoute) !== JSON.stringify(params.expandedRoute) ||
        model.ctx.recipientAddress !== ctx.recipientAddress ||
        model.ctx.settlementPreference !== ctx.settlementPreference)
        ? null
        : state.quote,
    error: state.error,
    quoteSupportCode: currentQuoteFailure?.code,
    highFeeReview:
      params.enableHighFeeAcknowledgement &&
      currentQuoteFailure &&
      rt.highFeeReview?.intent === state &&
      rt.highFeeReview.generation === getWalletSessionGeneration()
        ? rt.highFeeReview.display
        : undefined,
    acknowledgeHighFee: rt.acknowledgeHighFee,
    signInForHighFeeReview: rt.signInForHighFeeReview,
    dismissHighFeeReview: rt.dismissHighFeeReview,
    holdQuotes: rt.holdQuotes,
    liquidityHintUsd: currentQuoteFailure ? state.quote?.liquidityHintUsd : undefined,
    intentSupportCode:
      state.status === "failed" &&
      intentFailure?.intentId === state.intentId &&
      intentFailure.owner === address?.toLowerCase()
        ? intentFailure.code
        : undefined,
    refundReason: state.refundReason,
    txHash: state.txHash,
    receivingTxHash: state.receivingTxHash,
    settlementTxHash: state.settlementTxHash,
    settlementChainId: state.settlementChainId,
    substatus:
      state.status === "failed" && rt.failureSubstatus?.intentId === state.intentId
        ? rt.failureSubstatus.substatus
        : state.substatus,
    reconciling: state.reconciling,
    intentId: state.intentId,
    quoteId: state.quoteId,
    quotedAddress: state.quotedAddress,
    quotedFromAmount: state.quotedFromAmount,
    quotedAmount: state.quotedAmount,
    quotedSide: state.quotedSide,
    declinedRequest: state.declinedRequest,
    attestedDeposit: state.attestedDeposit,
    pollExhausted: state.pollExhausted,
    legsWithheld: state.legsWithheld,
    escrow: state.escrow,
    longTailTerms: state.longTailTerms,
    receipt,
    notExecuted:
      state.status === "failed" &&
      receipt.phase === "failed" &&
      state.intentId !== null &&
      rt.executionIntentId === state.intentId,

    // Derived state
    isLoading: LOADING_STATES.includes(state.status),
    canSign:
      settlementAuthorized &&
      params.expandedRoute?.execute !== false &&
      (!params.expandedRoute || holdsCurrentQuote({ ...model, ctx })) &&
      canSignQuote(state.status, state.quote),
    canAllocateDepositRoute: canAllocateDepositQuote(
      !!address,
      isDepositOrigin,
      state.status,
      state.quote,
    ),
    feeRate: tier.feeRateFormatted,
    tierName: tier.tierName,

    // Approval state (origin pull, from usePermit)
    permitType: permit.permitType,
    approval: permit.approval,
    approvalMayNeedReset: permit.approvalMayNeedReset,
    isApproving: permit.isApproving,
    unlimitedApproval: permit.unlimitedApproval,
    setUnlimitedApproval: permit.setUnlimitedApproval,

    // Actions
    requestQuote,
    allocateDepositRoute,
    sign,
    cancelSign,
    signPull,
    reset,
    resume,

    // Two-step (deep-link) signing: the confirm modal renders a "Sign 2 of 2"
    // affordance while awaitingPull, calling signPull on tap.
    awaitingPull: model.awaitingPull,
    isSigningPull: model.isSigningPull,

    // Quote refresh
    quoteExpiresIn: model.quoteExpiresIn,
    refreshQuote,

    raceEvents,
    fillMs,
  };
}
