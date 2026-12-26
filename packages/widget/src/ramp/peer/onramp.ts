import { isUserRejection } from "../../lib/signFailure.js";
import {
  parseRamp,
  type RampIntent,
  type RampOffer,
  type RampPreview,
  type RampProvider,
  type RampSnapshot,
} from "@xochi/client";
import {
  PEER_CAPTURE_WINDOW_MS,
  PEER_ENROLL_CAPTURE_WINDOW_MS,
  peerIdentityAction,
} from "@xochi/widget-lib";
import { formatUnits, parseUnits } from "viem";
import { recipientIsPayee } from "./payeeHash.js";
import { currencyDigits, peerPayable } from "./paymentGuide.js";
import {
  boundedPeerRead,
  checkPeerAbort,
  fetchPeerCapabilities,
  PeerReadTimeout,
} from "./discovery.js";
import { PEER_ENVIRONMENT } from "../../config.js";
import { isPeerMobileWeb, peerAttestationOrigin } from "./environment.js";
import type { PeerDiscoveryOptions } from "./types.js";

export type PeerSetupCode =
  | "peer_desktop_extension_or_app"
  | "peer_extension_install"
  | "peer_extension_unavailable"
  | "peer_extension_connection"
  | "peer_extension_update"
  | "peer_identity_enrollment"
  | "peer_contract_wallet";
/**
 * Where a checkout is between Confirm and the signaled intent: `sign` (Peer's
 * request signature), `send` (the intent transaction in the wallet), `confirm`
 * (waiting for Base, with the public transaction hash), `reveal` (when `/v3/sign`
 * carried no payee: the owner's signed read of who to pay, which follows the
 * confirmation on its own, with no extra click).
 */
export type PeerCheckoutStage = "sign" | "send" | "confirm" | "reveal";
export type BuyerPhase =
  | "review"
  | "payment"
  | "capture"
  /** A capture found payments but none that is this order's: the buyer picks one. */
  | "choose"
  | "finalize"
  | "processing"
  | "held"
  | "completed";

type PeerPaymentParams = Record<string, string | number | boolean>;

/** Transient payment capture used only inside the trusted runtime. */
export interface PeerBuyerPaymentProof {
  proofType: "buyerTee";
  encryptedSessionMaterial: string;
  params: PeerPaymentParams;
  actionPlatform?: string;
  actionType?: string;
}

interface PeerBuyerMetadata {
  platform: string;
  requestId: string;
  expiresAt: number;
  errorMessage?: string;
  metadata: {
    hidden: boolean;
    currency?: string;
    recipient?: string;
    date?: string;
    amount?: string;
    params?: PeerPaymentParams;
    /** Revolut: only COMPLETED rows are payments (Peer's app drops the rest). */
    state?: string;
    /** This row's position in the history the extension fetched. */
    originalIndex?: number;
  }[];
  buyerTeeCapture?: {
    encryptedSessionMaterial: string;
    params?: PeerPaymentParams[];
  } | null;
}

export interface PeerBuyerExtension {
  getState(): Promise<"needs_install" | "needs_connection" | "ready">;
  getVersion(): Promise<string>;
  requestConnection(): Promise<boolean>;
  openInstallPage(): void;
  onMetadataMessage(callback: (message: PeerBuyerMetadata) => void): () => void;
  authenticate(input: {
    platform: string;
    actionType: string;
    captureMode: "buyerTee";
    attestationServiceUrl: string;
    callerAddress: string;
  }): void;
}

/** A payment-account identity capture from the Peer extension; provider-private. */
export interface PeerIdentityCapture {
  encryptedSessionMaterial: string;
  params: PeerPaymentParams;
}

/** All inputs and outputs of this port are provider-private; never persist or emit them. */
export interface PeerBuyerDriver {
  /**
   * Enroll this wallet's payment account for `rail` with Peer (attestation, then
   * one wallet-signed `POST /v3/identity`). Absent: enrollment is unavailable.
   */
  enroll?(rail: string, capture: PeerIdentityCapture): Promise<void>;
  quote(
    intent: RampIntent,
    offer: RampOffer,
    signal?: AbortSignal,
  ): Promise<{
    preview: RampPreview;
    paymentRecipient: string;
    signal(progress?: (stage: PeerCheckoutStage, transactionHash?: string) => void): Promise<{
      intentHash: string;
      expiresAt: number;
      paymentRecipient?: string;
      signaledAt?: number;
    }>;
  }>;
  /** Must verify on-chain intent identity/amount/recipient before requesting attestation. */
  fulfill(intentHash: string, proof: PeerBuyerPaymentProof): Promise<void>;
  /**
   * `closed`: the intent was pruned (expired or cancelled) outside this page;
   * nothing was paid out. `settling`: closed on-chain, how not known yet (most
   * likely fulfilled in Peer's own app).
   */
  status(
    intentHash: string,
  ): Promise<"pending" | "held" | "paid" | "released" | "closed" | "settling" | "unknown">;
  /**
   * Re-find an intent this wallet already signaled, after the transient runtime was
   * lost (reload). Read-only: must never sign, signal or submit. `undefined` means
   * the outcome cannot be established, which the caller treats as in doubt.
   */
  resume?(binding: PeerResumeBinding): Promise<PeerResumeResult | undefined>;
  /**
   * The payment instructions of an intent `resume` found: one wallet-signed read,
   * only on the buyer's own action, never on load. `undefined` when unavailable.
   */
  revealPayee?(intentHash: string): Promise<string | undefined>;
  /** The intent's on-chain payee hash (`keccak256` of the handle), when known. */
  payeeHash?(intentHash: string): string | undefined;
  /**
   * Cancel an intent this wallet owns and has not paid (`cancelIntent`, one wallet
   * transaction), resolving once Base confirms it. Absent: the buyer cancels in Peer.
   */
  /** `onSending` fires just before the wallet may broadcast (the point of no return). */
  cancel?(intentHash: string, onSending?: () => void): Promise<void>;
}
/** Public, sanitized facts from the local summary; no provider handle is persisted. */
export interface PeerResumeBinding {
  readonly operationId?: string;
  readonly wallet: string;
  readonly rail: string;
  readonly currency: string;
  readonly payAtomic: string;
  readonly receiveAtomic: string;
  /** The wallet approval happened at or after this time (ms). */
  readonly approvedAfter: number;
  /**
   * The public transaction that signaled the intent, when the summary kept it:
   * finds the intent on-chain when the local resume checkpoint cannot.
   */
  readonly signalTx?: string;
}
export type PeerResumeResult =
  | {
      kind: "active";
      intentHash: string;
      expiresAt: number;
      signaledAt: number;
      /** Absent when Peer cannot return it; the payment step then cannot be captured. */
      paymentRecipient?: string;
    }
  | { kind: "fulfilled"; intentHash: string }
  | { kind: "expired" };
export interface PeerBuyerOptions extends PeerDiscoveryOptions {
  extension: PeerBuyerExtension;
  driver: PeerBuyerDriver;
  /** Injection for deterministic environment tests; true can only narrow the real mobile gate. */
  desktop?: boolean;
}
interface Operation {
  intent: Pick<RampIntent, "recipient" | "fiat">;
  rail: string;
  quoteId?: string;
  quoteExpiresAt: string;
  payAtomic: string;
  receiveAtomic: string;
  paymentRecipient: string;
  /** Absent on a resumed operation: a lost runtime can never signal a second intent. */
  signal?: (progress?: (stage: PeerCheckoutStage, transactionHash?: string) => void) => Promise<{
    intentHash: string;
    expiresAt: number;
    paymentRecipient?: string;
    signaledAt?: number;
  }>;
  intentHash?: string;
  /** The public signalIntent transaction, once the wallet returned it. */
  signalTransaction?: string;
  /** The current checkout stage, while approve() is in flight. */
  checkoutStage?: PeerCheckoutStage;
  expiresAt?: number;
  signaledAt?: number;
  state: RampSnapshot["peer"]["state"];
  payout?: "held" | "released";
  phase: BuyerPhase;
  submitted: boolean;
  fulfillAttempted?: boolean;
  /** A resume found this purchase's intent expired (pruned): it was signaled. */
  intentExpired?: boolean;
  /**
   * The buyer saw "Closed (cancelled or expired). Paid already? Contact Peer support." and closed
   * the purchase themselves (`recover_peer`): it is final from then on.
   */
  closedByBuyer?: boolean;
  /** The buyer cancelled the intent from this widget (`cancelPurchase`). */
  cancelled?: boolean;
  /** What `hasNews` just read, for the status read that follows it. */
  answered?: Awaited<ReturnType<PeerBuyerDriver["status"]>>;
  /** A cancel transaction was sent; its outcome may be unknown. Never payable again. */
  cancelSent?: boolean;
  /** A capture was opened in Peer: the buyer may have paid. Sticky. */
  captureAttempted?: boolean;
  /** Rebuilt after a reload: an earlier page may have shown the payee. */
  resumed?: boolean;
  /** When it was first seen closed on-chain (zero owner) before Peer said how. */
  closedOnChainAt?: number;
  failure?: PeerPresubmitCode;
  /** Public facts to re-find a lost runtime's intent; never a provider handle. */
  resumeBinding?: PeerResumeBinding;
  proof?: PeerBuyerPaymentProof;
  /** Active (resumed, or signaled before its payee was read); instructions wait for the buyer. */
  payeePending?: boolean;
  capture?: Promise<"proof" | "choose" | "none">;
  stopCapture?: () => void;
  /** The last reason a captured history yielded no proof (bounded code, for logs). */
  captureMiss?: string;
  /** Currency codes of the payments that last missed on currency, for the buyer's reason. */
  missCurrencies?: string[];
  /** Recent payments from the last capture that did not match, for the buyer to pick. Private. */
  choices?: PaymentChoice[];
  /** The buyer picked a payment from the list: Peer's refusal of it is the reason shown. */
  chosen?: boolean;
}

/** A payment from the buyer's own history, shown so they can pick it. Never persisted or emitted. */
interface PaymentChoice {
  key: string;
  /** Major units, e.g. "3.10". */
  amount: string;
  currency: string;
  /** When it was paid (ms). */
  at: number;
  /** The payee as the app lists it, when it does. */
  payee?: string;
  proof: PeerBuyerPaymentProof;
  requestId: string;
  /** When the capture's session material lapses: no pick after it. */
  expiresAt: number;
}

/** What the buyer sees of a payment to pick: no params, no session material. */
export interface PeerPaymentChoice {
  key: string;
  amount: string;
  currency: string;
  at: number;
  payee?: string;
}

/** Rails whose proof names one entry of the fetched history (Peer's `includeMetadataIndex`). */
const METADATA_INDEX_RAILS = new Set(["revolut"]);

/** A payee as Peer hashes it: Revolut and X Money handles bare and lowercased. */
function normalizePayee(rail: string, payee: unknown): string | undefined {
  if (typeof payee !== "string") return undefined;
  const trimmed = payee.trim();
  return rail === "revolut" || rail === "xmoney"
    ? trimmed.replace(/^@/, "").toLowerCase()
    : trimmed;
}

/** A history row's time in ms: ISO text, or epoch seconds/ms as digits. */
function paymentTime(date: unknown): number | undefined {
  const text = typeof date === "number" ? String(date) : date;
  if (typeof text !== "string" || text.length > 40) return undefined;
  if (/^[0-9]{13}$/.test(text)) return Number(text);
  if (/^[0-9]{10}$/.test(text)) return Number(text) * 1000;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * A history row's amount in the quote's fiat atomics, or `undefined`. Revolut
 * lists a sent payment as a negative integer of minor units ("-310" is 3.10
 * sent; Peer's app divides by the currency's minor unit and drops non-negative
 * rows); other rails list a positive decimal ("3.10").
 */
function paymentAtomic(
  rail: string,
  amount: unknown,
  currency: string,
  decimals: number,
): string | undefined {
  const text = typeof amount === "number" ? String(amount) : amount;
  if (typeof text !== "string" || text.length > 80) return undefined;
  if (rail === "revolut") {
    const minor = /^-([1-9][0-9]*)$/.exec(text);
    if (minor) {
      const digits = currencyDigits(currency);
      if (digits > decimals) return undefined;
      return (BigInt(minor[1]) * 10n ** BigInt(decimals - digits)).toString();
    }
    const major = /^-((?:0|[1-9][0-9]*)\.[0-9]{1,6})$/.exec(text);
    return major ? parseUnits(major[1], decimals).toString() : undefined;
  }
  return /^(0|[1-9][0-9]*)(?:\.\d{1,6})?$/.test(text)
    ? parseUnits(text, decimals).toString()
    : undefined;
}

/**
 * A history row's amount as the buyer reads it ("3.10"), in its own currency,
 * or `undefined` when it is not a payment sent (Revolut lists received money as
 * positive minor units).
 */
function sentAmount(rail: string, amount: unknown, currency: string): string | undefined {
  if (!/^[A-Z]{3}$/.test(currency)) return undefined;
  const atomic = paymentAtomic(rail, amount, currency, 6);
  if (atomic === undefined) return undefined;
  const [whole, fraction = ""] = formatUnits(BigInt(atomic), 6).split(".");
  const shown = fraction.replace(/0+$/, "").padEnd(currencyDigits(currency), "0");
  return shown ? `${whole}.${shown}` : whole;
}

/** The quote's exact fiat atomics, and the same rounded up to whole minor units (what the buyer is told to send). */
function acceptedAmounts(op: {
  payAtomic: string;
  intent: { fiat: { currency: string; decimals: number } };
}): Set<string> {
  const { currency, decimals } = op.intent.fiat;
  const accepted = new Set([op.payAtomic]);
  const payable = peerPayable(`${formatUnits(BigInt(op.payAtomic), decimals)} ${currency}`);
  if (payable && payable.digits <= decimals)
    accepted.add((payable.minor * 10n ** BigInt(decimals - payable.digits)).toString());
  return accepted;
}

function minimumVersion(platform: string): string {
  return (
    (
      { alipay: "0.6.7", upi: "0.6.8", monobank: "0.7.2", xmoney: "0.7.6" } as Record<
        string,
        string
      >
    )[platform] ?? "0.6.3"
  );
}
export function peerVersionSupported(version: string, platform: string): boolean {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return false;
  const current = version.split(".").map(Number),
    minimum = minimumVersion(platform).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (current[i] !== minimum[i]) return current[i] > minimum[i];
  }
  return true;
}
/** Peer authenticates EOAs only: a smart-contract wallet cannot sign its requests. */
export class PeerContractWallet extends Error {
  constructor() {
    super("peer_contract_wallet");
  }
}
/** Peer will sign an intent only once this wallet's payment account is enrolled for the rail. */
export class PeerIdentityRequired extends Error {
  constructor() {
    super("peer_identity_enrollment");
  }
}
type PeerPresubmitCode =
  | "quote_expired"
  | "quote_changed"
  | "session_conflict"
  | "approval_rejected"
  | "provider_timeout"
  | "provider_declined";

/**
 * How long a readiness check lets Capture open Peer without another: the
 * extension can be disabled or disconnected meanwhile.
 */
export const READINESS_FRESH_MS = 30_000;

/** Rails whose history rows list the handle Peer hashes as the payee. */
const HASHED_RECIPIENT_RAILS = new Set(["revolut"]);

/** How long an order closed on-chain waits for Peer's record before it may be hidden. */
export const CLOSED_SETTLE_MS = 3_600_000;

/** Why Capture cannot open Peer (`captureBlocker`). */
export type CaptureBlocker =
  | PeerSetupCode
  | "stale"
  | "capturing"
  | "not_payable"
  | "expired"
  | "no_recipient";

/** A definitive checkout failure before the driver requested wallet submission. */
export class PeerPresubmitFailure extends Error {
  constructor(readonly code: PeerPresubmitCode) {
    super(code);
  }
}

export { peerIdentityAction };

/** One transient provider runtime. No credentials, proof sessions or provider handles leave this closure. */
export function createPeerOnrampProvider(options: PeerBuyerOptions) {
  const environment = options.environment ?? PEER_ENVIRONMENT;
  const operations = new Map<string, Operation>();
  const now = options.now ?? Date.now;
  let readiness: { platform: string; at: number; code?: PeerSetupCode } | undefined;
  let readinessCheck = 0;
  let setup: PeerSetupCode | undefined;
  let capturing: string | undefined;
  const usedCaptures = new Set<string>();
  const extension = options.extension;
  const checkoutListeners = new Set<(id: string) => void>();
  function notifyCheckout(id: string) {
    for (const listener of checkoutListeners) listener(id);
  }
  function finishCheckout(id: string, op: Operation) {
    op.checkoutStage = undefined;
    notifyCheckout(id);
  }
  async function checkReadiness(platform: string): Promise<PeerSetupCode | undefined> {
    const check = ++readinessCheck;
    let code: PeerSetupCode | undefined;
    if (
      options.desktop === false ||
      options.mobileWeb ||
      isPeerMobileWeb() ||
      (options.desktop !== true &&
        (typeof navigator === "undefined" ||
          !/Chrome|Chromium/i.test(navigator.userAgent) ||
          /Edg\/|OPR\//i.test(navigator.userAgent)))
    )
      code = "peer_desktop_extension_or_app";
    else {
      let bridgeReady = false;
      try {
        code = await boundedPeerRead<PeerSetupCode | undefined>(async (signal) => {
          const state = await extension.getState();
          checkPeerAbort(signal);
          bridgeReady = state === "ready";
          if (state === "needs_install") return "peer_extension_install";
          if (state === "needs_connection") return "peer_extension_connection";
          if (state !== "ready" || !peerVersionSupported(await extension.getVersion(), platform))
            return "peer_extension_update";
          return undefined;
        });
      } catch (error) {
        code =
          bridgeReady && !(error instanceof PeerReadTimeout)
            ? "peer_extension_update"
            : "peer_extension_unavailable";
      }
    }
    if (check === readinessCheck) readiness = { platform, at: now(), code };
    return code;
  }
  /**
   * Why Capture cannot open Peer for `id` right now, or `undefined` when it
   * can. A setup code means the extension itself needs the buyer; `stale`
   * means only that the last readiness check is older than
   * `READINESS_FRESH_MS`, so a new `checkReadiness` clears it.
   */
  function captureBlocker(id: string): CaptureBlocker | undefined {
    const op = operation(id);
    if (capturing) return "capturing";
    if ((op.phase !== "payment" && op.phase !== "choose") || !op.intentHash) return "not_payable";
    if (!op.expiresAt || op.expiresAt <= now()) return "expired";
    if (!op.paymentRecipient) return "no_recipient";
    if (isPeerMobileWeb()) return "peer_desktop_extension_or_app";
    if (!readiness || readiness.platform !== op.rail) return "stale";
    if (readiness.code) return readiness.code;
    if (now() - readiness.at > READINESS_FRESH_MS) return "stale";
    return undefined;
  }
  function operation(id: string): Operation {
    const op = operations.get(id);
    if (!op) throw new Error("invalid_request");
    return op;
  }
  function snapshot(id: string): RampSnapshot {
    const op = operation(id);
    return {
      contract_version: "ramp/1",
      kind: "snapshot",
      operation_id: id,
      revision: "0",
      direction: "onramp",
      leg_order: ["peer"],
      peer: {
        name: "peer",
        state: op.state,
        // A purchase that failed after its intent was signaled may have fiat in
        // flight: the buyer must check it, never start over as if nothing happened.
        recoverable: op.state === "in_doubt" || signaledFailure(op),
        ...(op.failure ? { failure_code: op.failure } : {}),
        ...(op.payout ? { payout_state: op.payout } : {}),
      },
      allowed_actions:
        op.state === "action_required"
          ? ["interact", "check_status"]
          : op.state === "processing" || op.state === "in_doubt" || signaledFailure(op)
            ? ["check_status"]
            : [],
      terminal: op.state === "completed" || (op.state === "failed" && !signaledFailure(op)),
      updated_at: new Date(now()).toISOString(),
    };
  }
  /**
   * Whether the buyer can cancel this purchase here: its intent is signaled and
   * still open, and nothing of a payment was captured or confirmed yet.
   */
  function canCancel(id: string): boolean {
    const op = operations.get(id);
    return (
      !!op?.intentHash &&
      !!options.driver.cancel &&
      !op.closedByBuyer &&
      // Never once a capture was opened here (even one that failed), or a cancel
      // is already on its way. A resumed purchase may be cancelled: an earlier
      // page may have shown the payee, so its confirm says so (OnrampSteps).
      !op.captureAttempted &&
      !op.cancelSent &&
      !op.fulfillAttempted &&
      !op.capture &&
      !op.proof &&
      op.expiresAt !== undefined &&
      op.expiresAt > now() &&
      ((op.state === "action_required" && op.phase === "payment") ||
        (op.state === "in_doubt" && op.payeePending === true))
    );
  }
  function signaledFailure(op: Operation): boolean {
    return (
      op.state === "failed" &&
      !op.closedByBuyer &&
      (op.intentHash !== undefined || op.intentExpired === true)
    );
  }
  function failApproval(id: string, op: Operation, code: PeerPresubmitCode): RampSnapshot {
    setup = undefined;
    op.submitted = false;
    op.state = "failed";
    op.failure = code;
    return snapshot(id);
  }
  /**
   * The captured payment that pays `op`, or `undefined`. Every message for the
   * operation's rail that yields no proof is logged with bounded reason codes and
   * counts (currency codes only, never amounts, payees, dates or params), so a
   * capture that ends in "Payment unconfirmed" says why.
   */
  function paymentMatches(
    message: PeerBuyerMetadata,
    op: Operation,
  ): PeerBuyerPaymentProof | "choose" | undefined {
    if (message.platform !== op.rail) return;
    const refuse = (reason: string, detail: Record<string, unknown> = {}) => {
      op.captureMiss = reason;
      console.warn(
        "[xochi-widget] Peer capture: no matching payment",
        JSON.stringify({ rail: op.rail, reason, ...detail }),
      );
      return undefined;
    };
    // The extension API cannot carry our operation ID. Bind a single active capture to
    // the selected rail, intent lifetime, exact fiat amount and selected maker recipient.
    if (!op.paymentRecipient) return refuse("no_payee");
    if (message.errorMessage) return refuse("extension_error");
    if (!message.requestId || usedCaptures.has(message.requestId)) return refuse("request_id");
    if (!Number.isFinite(message.expiresAt) || message.expiresAt <= now())
      return refuse("capture_expired");
    if (!op.expiresAt || op.expiresAt <= now()) return refuse("intent_expired");
    if (!Array.isArray(message.metadata) || message.metadata.length > 100)
      return refuse("metadata_shape");
    if (!message.buyerTeeCapture?.encryptedSessionMaterial) return refuse("no_session");
    const accepted = acceptedAmounts(op);
    const reasons: Record<string, number> = {};
    const currencies = new Set<string>();
    const rows = message.metadata
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => {
        const reason = rowRefusal(row, op, accepted);
        if (reason) {
          reasons[reason] = (reasons[reason] ?? 0) + 1;
          if (
            reason === "currency" &&
            typeof row.currency === "string" &&
            /^[A-Z]{3}$/.test(row.currency)
          )
            currencies.add(row.currency);
        }
        return !reason;
      });
    const material = message.buyerTeeCapture.encryptedSessionMaterial;
    if (rows.length !== 1) {
      // The buyer's own recent payments, so they can pick theirs (Peer's app
      // always lists them): Peer's attestation then checks the one picked.
      op.missCurrencies = [...currencies].slice(0, 8);
      op.choices = paymentChoices(message, op, material);
      refuse(rows.length === 0 ? "no_row" : "ambiguous_rows", {
        rows: message.metadata.length,
        matched: rows.length,
        reasons,
        currencies: op.missCurrencies,
        expected: op.intent.fiat.currency,
        // Which payee check ran: the intent's on-chain hash, or Peer's text.
        payee: payeeHashFor(op) ? "hash" : "text",
        choices: op.choices.length,
      });
      // The reason shown is the most telling one: a wrong currency over a wrong amount.
      op.captureMiss =
        rows.length > 1
          ? "ambiguous_rows"
          : ((
              [
                "no_index",
                "currency",
                "amount",
                "recipient",
                "not_completed",
                "date_window",
              ] as const
            ).find((reason) => reasons[reason]) ?? "no_row");
      return op.choices.length > 0 ? "choose" : undefined;
    }
    const { row } = rows[0];
    const params = row.params!;
    if (
      !message.buyerTeeCapture.params?.some(
        (candidate) => JSON.stringify(candidate) === JSON.stringify(params),
      )
    )
      return refuse("capture_params");
    usedCaptures.add(message.requestId);
    op.captureMiss = undefined;
    return rowProof(op, row, material);
  }
  /** The proof for one history row, as Peer's app builds it. */
  function rowProof(
    op: Operation,
    row: PeerBuyerMetadata["metadata"][number],
    material: string,
  ): PeerBuyerPaymentProof {
    const params = row.params!;
    return {
      proofType: "buyerTee",
      encryptedSessionMaterial: material,
      // Revolut proves one entry of the fetched history: Peer's app adds its index.
      params: METADATA_INDEX_RAILS.has(op.rail) ? { ...params, index: row.originalIndex! } : params,
      actionPlatform: op.rail,
      actionType: `transfer_${op.rail}`,
    };
  }
  /**
   * Up to five payments sent since the order, newest first, in any amount or
   * currency: what the buyer can pick when none matched. Rows that are not
   * payments sent (hidden, unfinished, received, unreadable) are left out.
   */
  function paymentChoices(
    message: PeerBuyerMetadata,
    op: Operation,
    material: string,
  ): PaymentChoice[] {
    const since = op.signaledAt ?? now();
    return message.metadata
      .flatMap((row, index): PaymentChoice[] => {
        if (row.hidden || !row.params || typeof row.currency !== "string") return [];
        if (METADATA_INDEX_RAILS.has(op.rail) && !Number.isSafeInteger(row.originalIndex))
          return [];
        // Only a payment this capture's session can prove, as a matched one.
        const params = JSON.stringify(row.params);
        if (!message.buyerTeeCapture?.params?.some((c) => JSON.stringify(c) === params)) return [];
        if (op.rail === "revolut" && row.state !== undefined && row.state !== "COMPLETED")
          return [];
        const at = paymentTime(row.date);
        if (at === undefined || at < since || at > now() + 120_000) return [];
        const amount = sentAmount(op.rail, row.amount, row.currency);
        if (amount === undefined) return [];
        const payee =
          typeof row.recipient === "string" && row.recipient.trim()
            ? row.recipient.trim().slice(0, 40)
            : undefined;
        return [
          {
            key: `${message.requestId}:${index}`,
            amount,
            currency: row.currency,
            at,
            ...(payee ? { payee } : {}),
            proof: rowProof(op, row, material),
            requestId: message.requestId,
            expiresAt: message.expiresAt,
          },
        ];
      })
      .sort((a, b) => b.at - a.at)
      .slice(0, 5);
  }
  /**
   * The intent's payee hash, for a rail whose history lists the hashed handle
   * itself: Revolut's `recipient.username` (template `transfer_revolut`).
   */
  function payeeHashFor(op: Operation): string | undefined {
    if (!HASHED_RECIPIENT_RAILS.has(op.rail) || !op.intentHash) return undefined;
    return options.driver.payeeHash?.(op.intentHash);
  }
  function canReturnToPayment(op: Operation): boolean {
    return (
      op.phase === "choose" &&
      !op.capture &&
      !!op.paymentRecipient &&
      op.expiresAt !== undefined &&
      op.expiresAt > now()
    );
  }
  /** Why a history row is not this operation's payment; `undefined` when it is. */
  function rowRefusal(
    row: PeerBuyerMetadata["metadata"][number],
    op: Operation,
    accepted: Set<string>,
  ): string | undefined {
    if (row.hidden) return "hidden";
    if (!row.params) return "no_params";
    // Peer proves this rail's payment by its place in the whole history; a row
    // without it (an older host's bridge dropped it) is never guessed.
    if (METADATA_INDEX_RAILS.has(op.rail) && !Number.isSafeInteger(row.originalIndex))
      return "no_index";
    // Only a payment made since the order can pay it: an older row is no
    // evidence about this order, whoever it paid (checked first, so the reason
    // the buyer sees is about their new payment, not their history).
    const date = paymentTime(row.date);
    if (date === undefined) return "date_format";
    if (date < (op.signaledAt ?? now()) || date > now() + 120_000) return "date_window";
    if (row.currency !== op.intent.fiat.currency) return "currency";
    if (op.rail === "revolut" && row.state !== undefined && row.state !== "COMPLETED")
      return "not_completed";
    // Peer proves the payee by hash: a recipient pays the order when it hashes to
    // the intent's payee, however Peer's handle for it is written. Without a
    // known hash, the handles compare as written.
    const payeeHash = payeeHashFor(op);
    if (
      payeeHash
        ? !recipientIsPayee(row.recipient, payeeHash)
        : normalizePayee(op.rail, row.recipient) !== normalizePayee(op.rail, op.paymentRecipient)
    )
      return "recipient";
    const amount = paymentAtomic(
      op.rail,
      row.amount,
      op.intent.fiat.currency,
      op.intent.fiat.decimals,
    );
    if (amount === undefined) return "amount_format";
    if (!accepted.has(amount)) return "amount";
    return undefined;
  }
  /** One unambiguous identity capture for `rail`; anything else is ignored. */
  function identityCapture(
    message: PeerBuyerMetadata,
    rail: string,
  ): PeerIdentityCapture | undefined {
    const material = message.buyerTeeCapture?.encryptedSessionMaterial;
    if (
      message.platform !== rail ||
      message.errorMessage ||
      !Number.isFinite(message.expiresAt) ||
      message.expiresAt <= now() ||
      typeof material !== "string" ||
      !material ||
      material.length > 65_536
    )
      return;
    // Public params come from the identity template (e.g. Wise's PROFILE_ID); most have none.
    const candidates = new Map<string, PeerPaymentParams>();
    for (const params of [
      ...(message.buyerTeeCapture?.params ?? []),
      ...(Array.isArray(message.metadata) ? message.metadata.map((row) => row.params) : []),
    ])
      if (params && typeof params === "object") candidates.set(JSON.stringify(params), params);
    if (candidates.size > 1) return;
    return { encryptedSessionMaterial: material, params: [...candidates.values()][0] ?? {} };
  }
  const provider: RampProvider = {
    id: "peer",
    capabilities: (intent, signal) =>
      fetchPeerCapabilities(intent, { ...options, environment, signal }),
    normalizeCapabilities(raw) {
      const offers = (raw as { offers?: unknown })?.offers;
      if (!Array.isArray(offers)) return [];
      return offers.flatMap((offer) => {
        const parsed = parseRamp(offer);
        return parsed.ok && parsed.value.kind === "offer" && parsed.value.direction === "onramp"
          ? [parsed.value]
          : [];
      });
    },
    async preview(intent, offer, signal) {
      if (intent.direction !== "onramp" || intent.route) throw new Error("invalid_request");
      // A quote is a read: no extension or app setup is needed to see it. approve()
      // checks readiness before anything is signaled.
      const quote = await options.driver.quote(intent, offer, signal);
      const parsed = parseRamp(quote.preview);
      if (!parsed.ok || parsed.value.kind !== "preview") throw new Error("invalid_request");
      operations.set(quote.preview.operation_id, {
        intent,
        rail: offer.rail.id,
        quoteId: quote.preview.quote_id,
        quoteExpiresAt: quote.preview.expires_at,
        payAtomic: quote.preview.pay.atomic,
        receiveAtomic: quote.preview.receive.atomic,
        paymentRecipient: quote.paymentRecipient,
        signal: quote.signal,
        state: "quoted",
        phase: "review",
        submitted: false,
      });
      return quote.preview;
    },
    async approve(preview) {
      const op = operation(preview.operation_id);
      if (op.submitted || !op.signal) return snapshot(preview.operation_id);
      if (preview.quote_id !== op.quoteId) throw new Error("quote_expired");
      if (op.failure) return snapshot(preview.operation_id);
      if (Date.parse(op.quoteExpiresAt) <= now())
        return failApproval(preview.operation_id, op, "quote_expired");
      const requirement = await checkReadiness(op.rail);
      if (operations.get(preview.operation_id) !== op) throw new Error("invalid_request");
      if (op.submitted || op.failure) return snapshot(preview.operation_id);
      if (Date.parse(op.quoteExpiresAt) <= now())
        return failApproval(preview.operation_id, op, "quote_expired");
      setup = requirement;
      if (setup) {
        op.state = "failed";
        return snapshot(preview.operation_id);
      }
      // Set before wallet/network boundary; never automatically signal a second time.
      op.submitted = true;
      const approvedAfter = now();
      op.state = "in_doubt";
      try {
        const signaled = await op.signal((stage, transactionHash) => {
          op.checkoutStage = stage;
          if (transactionHash) op.signalTransaction = transactionHash;
          notifyCheckout(preview.operation_id);
        });
        op.intentHash = signaled.intentHash;
        op.expiresAt = signaled.expiresAt;
        op.signaledAt = signaled.signaledAt ?? now();
        op.paymentRecipient = signaled.paymentRecipient ?? op.paymentRecipient;
        if (op.paymentRecipient) {
          op.state = "action_required";
          op.phase = "payment";
        } else if (options.driver.revealPayee) {
          // The intent exists but its payee could not be read yet: the buyer's own
          // "Check status" reads it (`revealPayment`). Never a second intent.
          op.payeePending = true;
        } else throw new Error("invalid_request");
      } catch (error) {
        if (error instanceof PeerPresubmitFailure) {
          finishCheckout(preview.operation_id, op);
          return failApproval(preview.operation_id, op, error.code);
        }
        if (error instanceof PeerContractWallet) {
          setup = "peer_contract_wallet";
          op.state = "failed";
        } else if (error instanceof PeerIdentityRequired) {
          if (!options.driver.enroll)
            return failApproval(preview.operation_id, op, "provider_declined");
          setup = "peer_identity_enrollment";
          op.state = "failed";
        } else {
          // The wallet transaction may have landed: reconcile by read-only lookup only.
          op.resumeBinding = {
            operationId: preview.operation_id,
            wallet: op.intent.recipient,
            rail: op.rail,
            currency: op.intent.fiat.currency,
            payAtomic: op.payAtomic,
            receiveAtomic: op.receiveAtomic,
            approvedAfter,
          };
        }
      }
      finishCheckout(preview.operation_id, op);
      return snapshot(preview.operation_id);
    },
    async interact(id) {
      const op = operation(id);
      if (op.capture) {
        const outcome = await op.capture;
        op.capture = undefined;
        const accepted = outcome === "proof";
        op.state = outcome === "none" ? "in_doubt" : "action_required";
        op.phase = accepted ? "finalize" : outcome === "choose" ? "choose" : "processing";
        if (outcome === "none" && !op.captureMiss) op.captureMiss = "no_history";
        if (outcome === "none")
          // In doubt from here ("Payment unconfirmed"): say why, in bounded codes.
          console.warn(
            "[xochi-widget] Peer capture ended without a payment proof",
            JSON.stringify({ rail: op.rail, reason: op.captureMiss ?? "no_history" }),
          );
      } else if (op.proof && op.intentHash && op.phase === "finalize") {
        if (!op.expiresAt || op.expiresAt <= now()) {
          op.proof = undefined;
          op.state = "in_doubt";
          return snapshot(id);
        }
        const proof = op.proof;
        op.proof = undefined;
        op.fulfillAttempted = true;
        op.state = "in_doubt";
        op.phase = "processing";
        try {
          await options.driver.fulfill(op.intentHash, proof);
        } catch (error) {
          // Nothing reached Base (Peer's attestation refused the proof, or the
          // wallet said no): the order stays open, so the buyer may capture
          // again or pick another payment. Anything else may have been sent.
          const code = error instanceof Error ? error.message : "";
          if (isUserRejection(error)) {
            // The buyer said no in the wallet: the same proof, "Confirm payment" again.
            op.fulfillAttempted = false;
            op.proof = proof;
            op.state = "action_required";
            op.phase = "finalize";
          } else if (code === "attestation_refused" || code === "fulfill_not_sent") {
            op.fulfillAttempted = false;
            op.state = "action_required";
            op.phase = "choose";
            op.choices = [];
            op.captureMiss = code === "attestation_refused" ? "refused" : "not_sent";
          }
          console.warn(
            "[xochi-widget] Peer fulfillment failed",
            JSON.stringify({
              rail: op.rail,
              chosen: op.chosen === true,
              error:
                error instanceof Error && /^[a-z][a-z0-9_]{0,63}$/.test(error.message)
                  ? error.message
                  : error instanceof Error
                    ? error.name
                    : "unknown",
            }),
          );
          return snapshot(id);
        }
        return provider.status(id);
      } else throw new Error("invalid_request");
      return snapshot(id);
    },
    async status(id) {
      const op = operation(id);
      const answered = op.answered;
      op.answered = undefined;
      if (!op.intentHash && op.resumeBinding && op.state === "in_doubt") await rebind(op);
      // Closed by the buyer (after the expiry warning, or cancelled): final.
      if (!op.intentHash || op.state === "completed" || op.closedByBuyer) return snapshot(id);
      const state = answered ?? (await options.driver.status(op.intentHash));
      if (op.payeePending && state !== "held" && state !== "paid" && state !== "released") {
        // Past its expiry it ends as expired, as a resume that finds it pruned does.
        // The expired copy still asks whether it was paid: a reload can resume a
        // purchase whose payee an earlier page already showed.
        if (op.expiresAt !== undefined && op.expiresAt <= now()) {
          op.payeePending = false;
          op.state = "failed";
          op.failure = "quote_expired";
          op.intentExpired = true;
        }
        return snapshot(id);
      }
      if (state === "held") {
        op.state = "processing";
        op.payout = "held";
        op.phase = "held";
      } else if (state === "paid" || state === "released") {
        op.state = "completed";
        op.phase = "completed";
        if (state === "released") op.payout = "released";
        op.proof = undefined;
        op.stopCapture?.();
      } else if (state === "settling") {
        // Closed on-chain, most likely fulfilled elsewhere: never paid here again,
        // read until Peer says how, and never dismissed meanwhile.
        op.closedOnChainAt ??= now();
        if (!op.capture) {
          op.state = "in_doubt";
          op.phase = "processing";
        }
      } else if (
        state === "closed" ||
        (state === "pending" &&
          op.expiresAt !== undefined &&
          op.expiresAt <= now() &&
          !op.proof &&
          !op.capture &&
          !op.fulfillAttempted &&
          !op.captureAttempted &&
          !op.resumed)
      ) {
        // Over: pruned in Peer, or past its expiry with no capture ever opened.
        // Ends as a resume that finds it pruned does ("Cancelled or expired").
        op.stopCapture?.();
        op.choices = undefined;
        op.state = "failed";
        op.failure = "quote_expired";
        op.intentExpired = true;
      } else if (
        state === "pending" &&
        op.expiresAt !== undefined &&
        op.expiresAt <= now() &&
        !op.proof &&
        !op.capture &&
        !op.fulfillAttempted
      ) {
        // Past expiry, still open, and the buyer may have paid (a capture was
        // opened, or an earlier page showed the payee): Peer may still fulfill it
        // until it is pruned. Unconfirmed, read on, never back to paying.
        op.state = "in_doubt";
        op.phase = "processing";
      } else if (
        state === "pending" &&
        op.phase !== "choose" &&
        op.paymentRecipient &&
        !op.cancelSent &&
        !op.fulfillAttempted &&
        !op.capture &&
        !op.proof &&
        op.expiresAt !== undefined &&
        op.expiresAt > now()
      ) {
        // Signaled but never fulfilled (an interrupted capture or a reload): the
        // same intent goes back to its payment step. Nothing is signaled again.
        op.state = "action_required";
        op.phase = "payment";
      } else if (op.state !== "action_required") {
        op.state = state === "unknown" ? "in_doubt" : "processing";
      }
      return snapshot(id);
    },
    // `recover_peer` on a purchase that failed after its intent was signaled is
    // the buyer closing it after the warning (no fiat sent, or taken to Peer
    // support). Anything else is a status read.
    recover: (id, action) => {
      const op = operations.get(id);
      if (action === "recover_peer" && op && signaledFailure(op)) op.closedByBuyer = true;
      return provider.status(id);
    },
  };
  /**
   * Rebind a persisted operation to this runtime after a reload or a lost runtime.
   * Uses only public summary facts; never signals, signs or submits. An unknown
   * outcome stays in doubt and allows status reconciliation only.
   */
  async function resume(
    id: string,
    summary: {
      wallet: string;
      rail: string;
      pay: RampPreview["pay"];
      receive: RampPreview["receive"];
      quoteExpiresAt: string;
      approvedAfter: number;
      signalTx?: string;
    },
  ): Promise<void> {
    const existing = operations.get(id);
    if (existing?.submitted) return;
    // An operation bound to another wallet can never continue in this runtime.
    if (
      summary.pay.asset.kind !== "fiat" ||
      (options.user && options.user.toLowerCase() !== summary.wallet.toLowerCase())
    )
      throw new Error("invalid_request");
    const fiat = summary.pay.asset;
    const op: Operation = {
      intent: {
        recipient: summary.wallet,
        fiat: { kind: "fiat", currency: fiat.currency, decimals: fiat.decimals },
      },
      rail: summary.rail,
      quoteExpiresAt: summary.quoteExpiresAt,
      payAtomic: summary.pay.atomic,
      receiveAtomic: summary.receive.atomic,
      paymentRecipient: "",
      state: "in_doubt",
      phase: "processing",
      submitted: true,
      resumed: true,
    };
    op.resumeBinding = {
      operationId: id,
      wallet: summary.wallet,
      rail: summary.rail,
      currency: fiat.currency,
      payAtomic: summary.pay.atomic,
      receiveAtomic: summary.receive.atomic,
      approvedAfter: summary.approvedAfter,
      ...(summary.signalTx ? { signalTx: summary.signalTx } : {}),
    };
    operations.set(id, op);
    await rebind(op);
  }
  /** Read-only lookup; an unestablished outcome leaves the operation in doubt. */
  async function rebind(op: Operation): Promise<void> {
    let found: PeerResumeResult | undefined;
    try {
      found = op.resumeBinding && (await options.driver.resume?.(op.resumeBinding));
    } catch {
      found = undefined;
    }
    if (found?.kind === "active" && found.paymentRecipient) {
      op.intentHash = found.intentHash;
      op.expiresAt = found.expiresAt;
      op.signaledAt = found.signaledAt;
      op.paymentRecipient = found.paymentRecipient;
      if (found.expiresAt > now()) {
        op.state = "action_required";
        op.phase = "payment";
      }
    } else if (found?.kind === "active" && options.driver.revealPayee) {
      // Found, but instructions need a signed read: stay in doubt until the buyer asks.
      op.intentHash = found.intentHash;
      op.expiresAt = found.expiresAt;
      op.signaledAt = found.signaledAt;
      op.payeePending = true;
    } else if (found?.kind === "fulfilled") {
      op.intentHash = found.intentHash;
      op.fulfillAttempted = true;
      op.state = "processing";
    } else if (found?.kind === "expired") {
      op.state = "failed";
      op.failure = "quote_expired";
      op.intentExpired = true;
    }
  }

  return {
    provider,
    resume,
    /**
     * Call only from the buyer's own action on a resumed purchase: reads its payment
     * instructions with one wallet signature, then reconciles. A no-op otherwise.
     */
    async revealPayment(id: string): Promise<void> {
      const op = operations.get(id);
      if (!op?.payeePending || !op.intentHash || !options.driver.revealPayee) return;
      if (!op.expiresAt || op.expiresAt <= now()) return;
      const recipient = await options.driver.revealPayee(op.intentHash);
      if (!recipient) return;
      op.paymentRecipient = recipient;
      op.payeePending = false;
    },
    checkReadiness,
    canCancel,
    /**
     * Call only from the buyer's own action, and only when `canCancel`: cancels
     * the intent on Base (one wallet transaction), then closes the purchase. A
     * refusal before the wallet sent anything leaves it as it was. Once the
     * transaction is sent, the purchase is never payable here again: an
     * unconfirmed cancel leaves it in doubt ("don't pay").
     */
    async cancelPurchase(id: string, onSending?: () => void): Promise<RampSnapshot> {
      const op = operation(id);
      if (!canCancel(id) || !op.intentHash) throw new Error("invalid_request");
      try {
        await options.driver.cancel!(op.intentHash, () => {
          op.cancelSent = true;
          onSending?.();
        });
      } catch (error) {
        // Past the wallet prompt only the user's own no proves nothing was sent.
        if (op.cancelSent && !isUserRejection(error)) {
          op.state = "in_doubt";
          op.phase = "processing";
          op.payeePending = false;
          return snapshot(id);
        }
        op.cancelSent = false;
        throw error;
      }
      op.stopCapture?.();
      op.phase = "processing";
      op.payeePending = false;
      op.cancelled = true;
      op.closedByBuyer = true;
      op.state = "failed";
      op.failure = undefined;
      return snapshot(id);
    },
    cancelled: (id: string) => operations.get(id)?.cancelled === true,
    /**
     * Whether a status read would now move this purchase on. A read that fails,
     * or answers nothing new, is not news, so a timed check never turns a known
     * state into an unknown one. The answer is kept for the read that follows.
     */
    async hasNews(id: string): Promise<boolean> {
      const op = operations.get(id);
      if (!op) return false;
      // Already unknown: any read can only improve it.
      if (op.state !== "processing" || !op.intentHash) return true;
      const state = await options.driver.status(op.intentHash).catch(() => "unknown" as const);
      if (state === "unknown" || state === "pending") return false;
      if (state === "held" && op.payout === "held") return false;
      op.answered = state;
      return true;
    },
    /**
     * Whether the buyer may dismiss this purchase locally: its status is unknown
     * and nothing is in flight (no capture, fulfillment or cancel under way). An
     * operation this runtime does not hold (nothing loaded) may be dismissed.
     */
    dismissible: (id: string) => {
      const op = operations.get(id);
      return (
        !op ||
        (op.state === "in_doubt" &&
          // Closed on-chain, outcome not known yet: likely paid, maybe held. After
          // an hour Peer's record will not say (a manual release, a missing row):
          // the buyer may hide it then.
          (op.closedOnChainAt === undefined || now() - op.closedOnChainAt >= CLOSED_SETTLE_MS) &&
          !op.capture &&
          !op.fulfillAttempted &&
          !op.cancelSent &&
          // Never an open intent the buyer may still pay or prove (its payee waits
          // for a read, a capture was ever opened, or a proof is held), unless it
          // is past its expiry: nothing can be proved for it any more.
          ((op.expiresAt !== undefined && op.expiresAt <= now()) ||
            (!op.payeePending && !op.captureAttempted && !op.proof)))
      );
    },
    /** A cancel was sent but not confirmed: the buyer must not pay. */
    cancelPending: (id: string) => {
      const op = operations.get(id);
      return op?.cancelSent === true && op.cancelled !== true;
    },
    /** Follow a checkout's stage (`checkoutStage`) while Confirm is in flight. */
    onCheckout(listener: (id: string) => void): () => void {
      checkoutListeners.add(listener);
      return () => checkoutListeners.delete(listener);
    },
    checkoutStage: (id: string) => operations.get(id)?.checkoutStage,
    /** The public signalIntent transaction hash, once the wallet returned one. */
    signalTransaction: (id: string) => operations.get(id)?.signalTransaction,
    setupRequired: () => setup,
    isUnsubmitted: (id: string) => operations.get(id)?.submitted === false,
    setupAvailability: () =>
      setup ? { state: "setup_required" as const, requirement_codes: [setup] } : undefined,
    phase: (id: string) => operations.get(id)?.phase,
    /** Whether "Payment details" can take the buyer back to the payment step. */
    canBackToPayment(id: string): boolean {
      const op = operations.get(id);
      return !!op && canReturnToPayment(op);
    },
    /**
     * From "Pick your payment" back to the payment step (amount, account, link,
     * Capture), while the order is open: the buyer may not have paid yet, or paid
     * the wrong account. Nothing is sent.
     */
    backToPayment(id: string): boolean {
      const op = operations.get(id);
      if (!op || !canReturnToPayment(op)) return false;
      op.phase = "payment";
      op.choices = undefined;
      op.captureMiss = undefined;
      op.missCurrencies = undefined;
      return true;
    },
    rail: (id: string) => operations.get(id)?.rail,
    /** Private rendered provider instructions, never a bridge/snapshot payload. */
    paymentRecipient: (id: string) => operation(id).paymentRecipient,
    expiresAt: (id: string) => operation(id).expiresAt,
    connectFromGesture: () => {
      const request = extension.requestConnection();
      return boundedPeerRead(() => request);
    },
    /**
     * Call directly in the click handler: the extension opens before the first await.
     * Captures this wallet's payment account for the operation's rail and enrolls it
     * with Peer (one wallet signature). Resolves once Peer accepted the enrollment.
     */
    async enrollFromGesture(id: string): Promise<void> {
      const op = operation(id);
      const actionType = peerIdentityAction(op.rail);
      if (
        capturing ||
        setup !== "peer_identity_enrollment" ||
        !actionType ||
        !options.driver.enroll ||
        isPeerMobileWeb()
      )
        throw new Error("invalid_request");
      capturing = id;
      let stop!: () => void;
      const captured = new Promise<PeerIdentityCapture | undefined>((resolve) => {
        const unsubscribe = extension.onMetadataMessage((message) => {
          // The extension could not capture: end now, not at the window's end.
          if (message.platform === op.rail && message.errorMessage) return finish(undefined);
          const capture = identityCapture(message, op.rail);
          if (capture) finish(capture);
        });
        const timer = setTimeout(() => finish(undefined), PEER_ENROLL_CAPTURE_WINDOW_MS);
        function finish(value: PeerIdentityCapture | undefined) {
          unsubscribe();
          clearTimeout(timer);
          capturing = undefined;
          resolve(value);
        }
        stop = () => finish(undefined);
      });
      try {
        extension.authenticate({
          platform: op.rail,
          actionType,
          captureMode: "buyerTee",
          attestationServiceUrl: peerAttestationOrigin(environment),
          callerAddress: op.intent.recipient,
        });
      } catch {
        stop();
        throw new Error("provider_declined");
      }
      op.stopCapture = stop;
      const capture = await captured;
      if (!capture) throw new Error("provider_declined");
      await options.driver.enroll(op.rail, capture);
      setup = undefined;
    },
    captureBlocker,
    /** Call directly in the click handler BEFORE any await or client command. */
    openFromGesture(id: string) {
      if (captureBlocker(id) !== undefined) return false;
      const op = operation(id);
      capturing = id;
      op.captureAttempted = true;
      op.phase = "capture";
      op.captureMiss = undefined;
      op.missCurrencies = undefined;
      op.choices = undefined;
      op.chosen = undefined;
      op.capture = new Promise<"proof" | "choose" | "none">((resolve) => {
        let timer: ReturnType<typeof setTimeout>;
        const unsubscribe = extension.onMetadataMessage((message) => {
          if (capturing !== id) return;
          // The extension could not capture (another request open, the tab
          // closed, the host refused): end now, with "Capture again", instead
          // of waiting out the window.
          if (message.platform === op.rail && message.errorMessage) {
            console.warn(
              "[xochi-widget] Peer capture: extension error",
              JSON.stringify({ rail: op.rail }),
            );
            op.captureMiss = "extension_error";
            op.choices = [];
            return stop("choose");
          }
          const earlierMiss = op.captureMiss;
          const found = paymentMatches(message, op);
          // PeerAuth answers a capture once: a result for this rail with no
          // proof will not be followed by another, so end with its reason and
          // "Capture again" instead of waiting out the window.
          if (!found) {
            if (message.platform !== op.rail) return;
            // A replayed or lapsed result is an earlier capture's: not this one's answer.
            if (op.captureMiss === "request_id" || op.captureMiss === "capture_expired") {
              op.captureMiss = earlierMiss;
              return;
            }
            op.choices ??= [];
            return stop("choose");
          }
          if (found === "choose") return stop("choose");
          op.proof = found;
          stop("proof");
        });
        function stop(outcome: "proof" | "choose" | "none") {
          unsubscribe();
          clearTimeout(timer);
          capturing = undefined;
          resolve(outcome);
        }
        timer = setTimeout(
          () => stop("none"),
          Math.min(PEER_CAPTURE_WINDOW_MS, op.expiresAt! - now()),
        );
        op.stopCapture = () => stop("none");
      });
      try {
        extension.authenticate({
          platform: op.rail,
          actionType: `transfer_${op.rail}`,
          captureMode: "buyerTee",
          attestationServiceUrl: peerAttestationOrigin(environment),
          callerAddress: op.intent.recipient,
        });
      } catch {
        op.stopCapture?.();
        return false;
      }
      return true;
    },
    /** Why the last capture or fulfillment found no payment Peer accepts (a bounded code). */
    paymentMiss: (id: string) => {
      const op = operations.get(id);
      return op?.captureMiss
        ? { reason: op.captureMiss, currencies: op.missCurrencies ?? [] }
        : undefined;
    },
    /** The buyer's recent payments to pick from, after a capture that matched none. */
    paymentChoices: (id: string): PeerPaymentChoice[] => {
      const op = operations.get(id);
      if (!op || op.phase !== "choose") return [];
      return (op.choices ?? []).map(({ key, amount, currency, at, payee }) => ({
        key,
        amount,
        currency,
        at,
        ...(payee ? { payee } : {}),
      }));
    },
    /**
     * The buyer picked their payment from the list: it becomes the proof, and
     * confirming it on Base follows as after a matched capture. Peer's
     * attestation checks it (a wrong currency costs 3%; another payee or a short
     * amount is refused).
     */
    choosePayment(id: string, key: string): RampSnapshot {
      const op = operation(id);
      const choice = op.phase === "choose" ? op.choices?.find((c) => c.key === key) : undefined;
      if (!choice || !op.expiresAt || op.expiresAt <= now() || usedCaptures.has(choice.requestId))
        throw new Error("invalid_request");
      if (choice.expiresAt <= now()) {
        // The capture's session lapsed: its payments cannot be proved. Capture again.
        op.choices = [];
        op.captureMiss = "capture_expired";
        return snapshot(id);
      }
      usedCaptures.add(choice.requestId);
      op.proof = choice.proof;
      op.choices = undefined;
      op.chosen = true;
      op.captureMiss = undefined;
      op.state = "action_required";
      op.phase = "finalize";
      return snapshot(id);
    },
    /**
     * A mail to Peer support about this order, as Peer's own app writes it: the
     * order link (its public intent on Base) and the issue. Only once the intent exists.
     */
    supportLink(id: string, issue: string): string | undefined {
      const hash = operations.get(id)?.intentHash;
      if (!hash || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return undefined;
      const order = `https://app.peer.xyz/explorer/buy/${hash.toLowerCase()}`;
      const body = `Order link (peer.xyz URL): ${order}\n\nIssue: ${issue}\n`;
      return `mailto:support@peer.xyz?subject=${encodeURIComponent(
        `Report an issue: ${hash.toLowerCase()}`,
      )}&body=${encodeURIComponent(body)}`;
    },
    dispose() {
      readinessCheck++;
      for (const op of operations.values()) {
        op.stopCapture?.();
        op.proof = undefined;
      }
      operations.clear();
    },
  };
}
export type PeerOnrampRuntime = ReturnType<typeof createPeerOnrampProvider>;
