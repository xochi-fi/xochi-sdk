/**
 * useStealthClaim Hook
 *
 * Orchestrates the keyless stealth claim flow:
 * 1. Scan ERC-5564 announcements for the user's viewing key
 * 2. Verify matched payments locally (ECDH + view tag check)
 * 3. Derive the per-payment stealth spending key for each payment
 * 4. Prepare: POST /api/stealth/claim/prepare -> unsigned UserOp hash
 * 5. Sign the raw userOpHash locally with the stealth key (never leaves the client).
 *    An `eip7702` payment (funds at address(P') itself) also signs, on its first
 *    claim, an EIP-7702 authorization delegating P' to the pinned
 *    Simple7702Account; a legacy payment deploys its counterfactual SimpleAccount.
 * 6. Submit: POST /api/stealth/claim/submit with the signature. A 503
 *    `claim_pending` means the op was accepted and not mined yet; the same
 *    signed op is resubmitted (which polls it) until it lands or its pending
 *    window, measured from the first pending answer, closes -- never
 *    re-prepared or re-signed. See claimSubmitPoll. A 422 on a first `eip7702` op
 *    (its authorization went stale: someone landed the signed tuple first) is the
 *    one case that prepares again, once; the new op carries no tuple.
 *
 * Full balance (item 533): a claim whose live balance (read here) is at least the
 * announced amount sends `fullBalance: true`, so anything else that reached the
 * account leaves with the payment; the op must then pay exactly that balance
 * (`verifyFullBalanceClaimUserOp`). Otherwise the exact announced amount.
 *
 * Leftovers (item 533): `sweepLeftovers` empties an account whose payment is
 * already claimed. It signs the v2 sweep proof with the payment's stealth key,
 * prepares `action: "sweep"`, checks every served entry against balances read
 * here (`verifySweepUserOp`), then signs and submits like a claim. It pays the
 * same destination a claim would.
 *
 * Destinations (item 416 stage 0): `"private"` (the default every caller should
 * offer first) pays each payment to its own restealth `P''` of the user's keys
 * (`../lib/restealth.ts`); an address is the "to my wallet" opt-in. `claimAll` never
 * shares a private destination across payments, never sends Riddler's multi form
 * (refused `400 claim_multi_form_refused`, SPEC §3.2), and spaces claims out at random unless asked for "Claim all now" (`../lib/claimSpacing.ts`).
 */

import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import {
  announcedPayout,
  decodeAnnouncementMetadata,
  decodeStandardAnnouncementMetadata,
  ERC5564_NATIVE_TOKEN,
  MAX_SWEEP_CALLS,
  signClaimSweepProof,
  signEip7702Authorization,
  signUserOpHash,
  verifyAnnouncedClaimUserOp,
  verifyAnnouncedEip7702ClaimUserOp,
  verifyClaimUserOp,
  verifyEip7702ClaimUserOp,
  verifyFullBalanceClaimUserOp,
  verifyFullBalanceEip7702ClaimUserOp,
  verifySweepUserOp,
  type Eip7702AuthorizationRequest,
  type RecipientAnnouncement,
  type StealthKeys,
  type SweepLiveBalance,
  type UserOperationV08,
} from "@xochi/signer";
import { TRUSTED_7702_DELEGATES, type ClaimErrorCategory } from "@xochi/client";
import { fillKey, type ClaimReceipt } from "../lib/claimReceipts.js";
import { formatTokenAmount } from "../utils/format.js";
import { listedTokenInfo } from "../lib/tokenInfo.js";
import { bytesToHex, erc20Abi, isAddress, isHex, zeroAddress, type Address, type Hex } from "viem";
import { useConfig } from "wagmi";
import { getAccount, getPublicClient, watchAccount } from "wagmi/actions";
import { privateKeyToAddress } from "viem/accounts";
import { useStealth, type StealthKeyStatus } from "./useStealth.js";
import { STEALTH_IDENTITY_ACTION_COPY } from "../lib/stealthIdentityCopy.js";
import {
  useStealthScanner,
  hasStealthSponsorPath,
  type ChainStealthPayment,
  type ScanLifetime,
} from "./useStealthScanner.js";
import { apiPost } from "../lib/api.js";
import {
  CLAIM_PREPARE_WINDOW_MS,
  FREE_CLAIMS_EXHAUSTED,
  submitClaimUntilSettled,
  type ClaimSubmitBody,
  type ClaimSubmitted,
} from "../lib/claimSubmitPoll.js";
import { getWalletSessionGeneration, getWalletToken } from "../lib/walletSession.js";
import { err, ok, type Result } from "../types/result.js";
import { markStealthClaim } from "../lib/stealthClaimMarks.js";
import {
  addressMarkId,
  announcementMarkId,
  markSettledWhenFinal,
  markStealthSettled,
} from "../lib/stealthSettled.js";
import { belowAnnouncedPayout } from "../lib/stealthPaymentAmount.js";
import type { StealthHistoryRange } from "../lib/stealthHistory.js";
import { privateDestination } from "../lib/restealth.js";
import { runSpaced, type SpacedRunDeps } from "../lib/claimSpacing.js";
import {
  checkEip7702Authorization,
  type ServedAuthorization,
} from "../lib/eip7702Authorization.js";
import { eventId } from "../lib/stealthArrival.js";
import type { ArrivingPayment, HeldPayment } from "./useStealthScanner.js";

/**
 * Where a claim pays out. `"private"`: this payment's own restealth `P''` (the default).
 * An address: the user's opt-in "to my wallet", which links the payment to it.
 */
export type ClaimDestination = "private" | string;

/** A claim-all in progress. */
export interface ClaimAllProgress {
  /** Spaced out ("Claiming privately…"), not "Claim all now". */
  spaced: boolean;
  /** Claims not sent yet. */
  remaining: number;
}

export interface ClaimAllOptions {
  /** "Claim all now": no gaps between claims. Links them in time. */
  now?: boolean;
  /** Test seam for the gaps. */
  spacing?: Pick<SpacedRunDeps, "random" | "sleep">;
}

export interface ClaimResult {
  success: boolean;
  txHash?: string;
  opHash?: string;
  error?: string;
  /**
   * The server's `error_category` when it named one (#469). `no_claimable_settlement`
   * means the record has to be restored and retrying will never work;
   * `claim_rate_limited` and `claim_service_unavailable` are the retryable pair.
   * `claim_pending` is set with `pending` and is not a failure (see below).
   *
   * One value is client-originated rather than served: `claim_op_unverified`,
   * when this hook refused to sign because the prepared operation did not check
   * out (#472). It is listed here because a caller branching on the reason wants
   * to tell "we refused" from "the server refused".
   */
  errorCategory?: string;
  /**
   * What the operation would actually have moved, on a claim that got as far as
   * being verified. Surfaced so the payout the user is signing for is readable
   * rather than implied: the amount is the one field `verifyClaimUserOp`
   * deliberately does not enforce, so a person has to be able to see it.
   */
  payout?: {
    token: string;
    amount: bigint;
    announcedAmount: bigint;
    /**
     * The claim moved the account's whole balance (item 533), checked equal to the
     * live balance read here, so `amount` above `announcedAmount` is expected.
     */
    fullBalance?: boolean;
  };
  /**
   * The signed operation may still land when polling ends. For a reviewed
   * payout this also covers a lost submit response. `opHash` identifies the
   * operation while its final status remains unknown.
   */
  pending?: boolean;
}

/** A leftovers sweep's outcome (item 533). */
export interface SweepResult {
  success: boolean;
  txHash?: string;
  opHash?: string;
  error?: string;
  /** The server's `error_category`, or `claim_op_unverified` when this hook refused to sign. */
  errorCategory?: string;
  /** Sent and not confirmed when polling ended; it may still land. */
  pending?: boolean;
}

/**
 * Why the service will not sweep this account as it stands, for this scanner
 * authority: worth less than a sponsored sweep's minimum, nothing to move, or no
 * recorded claim to sweep after.
 */
export type SweepBlock = "below_minimum" | "nothing_to_move" | "requires_claim";

export interface UseStealthClaimReturn {
  /** Matched stealth payments from scanning, each with its settlement chain */
  payments: ChainStealthPayment[];
  /** Whether scanner is actively scanning */
  isScanning: boolean;
  /** Whether a claim is in progress */
  isClaiming: boolean;
  /**
   * The in-progress claim was sent and is waiting to be mined; the hook is
   * resubmitting the same signed op to poll it. A subset of `isClaiming`.
   */
  isConfirming: boolean;
  /** Error from key setup or claiming. */
  error: string | null;
  scanError: string | null;
  authority: ScanLifetime;
  /** Last scanned block number */
  lastScannedBlock: bigint | null;
  /** The latest scan completed across the configured settlement networks. */
  hasScanned: boolean;
  // Stealth key controls, surfaced from the app-wide StealthProvider, so Setup,
  // Register, Scan AND the swap panel's send side all act on the same keys. This
  // hook does not own them: when it did, keys derived by the swap panel were
  // invisible here and the post-settle auto-scan could never run (#352).
  /** Whether stealth keys have been set up (meta-address cached) */
  isInitialized: boolean;
  /** Whether secret keys are in memory (scan-ready); false after a reload */
  keysReady: boolean;
  /** Never set up on this device, set up but locked, or unlocked (see useStealth). */
  keyStatus: StealthKeyStatus;
  /** Whether the meta-address is registered on-chain */
  isRegistered: boolean;
  /** Whether a key derivation is in progress */
  isLoading: boolean;
  /** Whether an on-chain registration is in progress */
  isRegistering: boolean;
  /** Derive stealth keys from a wallet signature (Setup or re-sign) */
  initializeKeys: () => Promise<boolean>;
  /** Register the meta-address on ERC-6538 */
  /**
   * Scan for incoming stealth payments. Locked keys are unlocked first (one
   * wallet signature), then the scan runs under the unlocked authority.
   */
  scan: () => Promise<void>;
  scanHistory: (range: StealthHistoryRange) => Promise<void>;
  /** Funds at the user's own restealth destinations. Moved by `useHeldMove`, not claimed. */
  held: HeldPayment[];
  /** Own restealth addresses that have sent an op, empty or not. */
  moved: HeldPayment[];
  /** The keys that found a held row, while the scan's scope is current. */
  getHeldKeys: (row: HeldPayment) => StealthKeys | null;
  /** Read-only arrival rows without a listed payment. */
  arriving: ArrivingPayment[];
  /** Display only. The existing claim and send paths still revalidate before preparing. */
  arrivalFor?: (
    payment: ChainStealthPayment,
    action: "claim" | "send",
  ) => ArrivingPayment | undefined;
  /** Claim a specific stealth payment on the chain it settled on */
  claim: (payment: ChainStealthPayment, destination: ClaimDestination) => Promise<ClaimResult>;
  /**
   * Prepare an unsigned, verified direct payout for explicit review. With `announcement`,
   * `destination` is a one-time stealth address this client derived and the claim also
   * announces it (Riddler item 633); a refusal of it carries a {@link ClaimAnnouncementRefusal}
   * as `errorCategory`.
   */
  preparePayout: (
    payment: ChainStealthPayment,
    destination: Address,
    announcement?: RecipientAnnouncement,
  ) => Promise<Result<ReviewedStealthPayout>>;
  /** Consume this review once, if its source and resolved destination still match. */
  confirmPayout: (
    review: ReviewedStealthPayout,
    payment: ChainStealthPayment,
    destination: Address,
  ) => Promise<ClaimResult>;
  discardPayout: () => void;
  /** Final, individually verified claims for this scanner authority only. */
  receipts: readonly ClaimReceipt[];
  /** Payments this session already claimed or sent (still confirming): not claimable again. */
  settledPayments: ReadonlySet<ChainStealthPayment>;
  /**
   * Lowercase wallets this tab paid a claim out to (sent or still confirming).
   * In memory only: a reload, or a claim made elsewhere, is not known here.
   */
  claimedTo: ReadonlySet<string>;
  /**
   * Claim every matched payment, one at a time, each to its own destination when
   * `"private"`. Spaced out at random unless `now`.
   */
  claimAll: (
    destination: ClaimDestination,
    options?: ClaimAllOptions,
  ) => Promise<{ claimed: number; failed: number; pending: number }>;
  /** The claim-all in progress, or null. */
  claimAllProgress: ClaimAllProgress | null;
  requiresClaimCli: (payment: ChainStealthPayment) => boolean;
  /**
   * Why the service refused to prepare this source, for this scanner authority:
   * `record_missing` (no record, 404) or `cant_claim` (a permanent refusal). Null
   * when it has not refused. Either way the payment needs the standalone claim.
   */
  claimBlock: (payment: ChainStealthPayment) => ClaimBlock | null;
  /** The service confirmed this source was claimed already; retrying cannot move its balance. */
  isAlreadyClaimed: (payment: ChainStealthPayment) => boolean;
  /** Increments when a terminal source is reconciled, so settlement summaries can refresh. */
  reconciliationRevision: number;
  /**
   * Move what is left at an already-claimed payment's account (every balance the
   * service lists, each checked against a balance read here) to the claim's
   * destination.
   */
  sweepLeftovers: (
    payment: ChainStealthPayment,
    destination: ClaimDestination,
  ) => Promise<SweepResult>;
  /** Why the service refused to sweep this source this session, or null. */
  sweepBlock: (payment: ChainStealthPayment) => SweepBlock | null;
  /** Stop a claim-all after the claim in flight, if any. */
  stopClaimAll: () => void;
  /** Clear found payments */
  clearPayments: () => void;
}

const NO_PAYMENTS: ReadonlySet<ChainStealthPayment> = new Set();

interface PreparedClaimData {
  userOpHash: Hex;
  chainId: number;
  userOperation?: UserOperationV08;
  entryPoint?: string;
  /** The unsigned tuple and its digest, on a first `eip7702` op (forwarded by the Worker). */
  authorization?: ServedAuthorization;
  /** What a transfer op moves, as served (item 533). Checked against the op, never trusted. */
  payoutAmount?: string;
  /** `action: "sweep"`: the served entries, checked by `verifySweepUserOp`. */
  sweep?: unknown;
  /** Served only for an announced claim: the recipient is owed one sponsored move of the token. */
  carriesRecipientCredit?: unknown;
}

/**
 * Why `/claim/prepare` refused an announced claim (Riddler item 633): 422 `validation_failed`
 * with one of the first three as `details.reason` (a retry cannot change it), or 503 with
 * `announcement_unchecked` (it can).
 */
export const CLAIM_ANNOUNCEMENT_REFUSALS = [
  "announcement_invalid",
  "chain_unsupported",
  "recipient_cannot_move_token",
  "announcement_unchecked",
] as const;

export type ClaimAnnouncementRefusal = (typeof CLAIM_ANNOUNCEMENT_REFUSALS)[number];

function detailsReason(body: unknown): unknown {
  if (body === null || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  const nested =
    record.error !== null && typeof record.error === "object"
      ? (record.error as Record<string, unknown>).details
      : undefined;
  const details = record.details ?? nested;
  return details !== null && typeof details === "object"
    ? (details as Record<string, unknown>).reason
    : undefined;
}

/** The announcement refusal of a failed announced prepare, or null for any other failure. */
function announcementRefusalOf(result: {
  status?: number;
  errorCategory?: string;
  body?: unknown;
}): ClaimAnnouncementRefusal | null {
  const reason = detailsReason(result.body) ?? result.errorCategory;
  if (reason === "announcement_unchecked") return result.status === 503 ? reason : null;
  if (result.status !== 422) return null;
  return CLAIM_ANNOUNCEMENT_REFUSALS.find((known) => known === reason) ?? null;
}

/** The client's own numbers for a `fullBalance: true` claim (item 533). */
interface FullBalance {
  announcedAmount: bigint;
  liveBalance: bigint;
}

/**
 * Full balance when the live balance read here covers the announced amount, so
 * whatever else reached the account leaves with the payment; else null (the
 * exact announced amount).
 */
function fullBalanceFor(
  announced: { amount: bigint } | null,
  liveBalance: bigint | undefined,
): FullBalance | null {
  return announced &&
    announced.amount > 0n &&
    liveBalance !== undefined &&
    liveBalance >= announced.amount
    ? { announcedAmount: announced.amount, liveBalance }
    : null;
}

export interface ReviewedStealthPayout {
  readonly destination: Address;
  readonly chainId: number;
  readonly token: string;
  readonly amount: bigint;
  readonly fee: bigint;
  readonly expiresAt: number;
  /** An announced claim only: whether the recipient is owed one sponsored move of the token. */
  readonly carriesRecipientCredit?: boolean;
}

interface StoredReview {
  view: ReviewedStealthPayout;
  payment: ChainStealthPayment;
  data: PreparedClaimData;
  balance: bigint;
  /** The full-balance expectation the review was prepared under, or null (exact amount). */
  full: FullBalance | null;
  /** The announcement the review was prepared with, or null (a plain destination). */
  announcement: RecipientAnnouncement | null;
  confirming: boolean;
}

function sourceId(payment: ChainStealthPayment): string {
  return `${payment.chainId}:${payment.announcement.stealthAddress.toLowerCase()}`;
}

/** A prepare refusal no retry of this source can clear in this session (see `claimBlock`). */
export type ClaimBlock = "record_missing" | "cant_claim";

const CLAIM_BLOCKS: Partial<Record<ClaimErrorCategory, ClaimBlock>> = {
  no_claimable_settlement: "record_missing",
  // Defensive: Riddler answers a not-yet-claimable intent 404, not 400.
  not_claimable: "cant_claim",
  claim_unsupported: "cant_claim",
  // Riddler #1665's claim_store_failed arrives from the Worker as this one (409).
  claim_record_invalid: "cant_claim",
  claim_chain_unsupported: "cant_claim",
};

const SWEEP_BLOCKS: Partial<Record<ClaimErrorCategory, SweepBlock>> = {
  claim_sweep_below_minimum: "below_minimum",
  claim_sweep_nothing_to_move: "nothing_to_move",
  claim_sweep_requires_claim: "requires_claim",
};

function sweepBlockOf(result: { errorCategory?: string }): SweepBlock | null {
  const category = result.errorCategory;
  return category && Object.hasOwn(SWEEP_BLOCKS, category)
    ? (SWEEP_BLOCKS[category as ClaimErrorCategory] ?? null)
    : null;
}

function claimBlockOf(result: { errorCategory?: string }): ClaimBlock | null {
  const category = result.errorCategory;
  return category && Object.hasOwn(CLAIM_BLOCKS, category)
    ? (CLAIM_BLOCKS[category as ClaimErrorCategory] ?? null)
    : null;
}

/**
 * The scanned payments a sponsored claim can still be tried for: not CLI-only
 * (no sponsor path, dust below the announced amount, a permanent refusal), not
 * already claimed, and with a live balance read. What "N claimable" counts once
 * a scan has run (item 533).
 */
export function actionableClaims(
  payments: readonly ChainStealthPayment[],
  claim: Pick<UseStealthClaimReturn, "requiresClaimCli" | "isAlreadyClaimed">,
): ChainStealthPayment[] {
  return payments.filter(
    (payment) =>
      hasStealthSponsorPath(payment) &&
      !claim.requiresClaimCli(payment) &&
      !claim.isAlreadyClaimed(payment) &&
      payment.amount !== undefined,
  );
}

/** Existing copy, used by both the review and the plain claim paths. */
const SOURCE_NOT_UNIQUE = "The service cannot distinguish payments at this Stealth account.";
export const CLAIM_BALANCE_SHORT = "The live balance cannot cover the verified payout.";
const BALANCE_SHORT = CLAIM_BALANCE_SHORT;
/** The existing row label, for a claim whose live balance could not be read. */
const BALANCE_UNAVAILABLE = "Balance unavailable";
/** Client-originated: the live balance read failed, so nothing was prepared. A rescan can fix it. */
export const CLAIM_BALANCE_UNREAD = "claim_balance_unread";
const ALREADY_SENT = "This payment has already been sent or is being submitted.";
const AUTHORITY_CHANGED =
  "Wallet, unlocked keys, or sign-in session changed. Scan again before claiming.";
const KEY_NOT_DERIVED = "Stealth spending key not derived";
const NO_PRIVATE_ADDRESS = "Can't make a private address. Unlock and scan again.";
const TRANSFER_UNVERIFIED = "Unable to verify the Stealth funds transfer.";
/**
 * The approved line for a daily limit: Xochi's free sponsored claims for the UTC day
 * are used ({@link FREE_CLAIMS_EXHAUSTED}; 3 a day, sweeps and held moves not
 * counted). The caller's, not the payment's: the row stays claimable and nothing
 * retries it before the next 00:00 UTC.
 */
export const CLAIM_TRY_TOMORROW = "Try tomorrow.";
/** A failed claim's line: the daily limit's own, else the answer's text. */
function claimFailureLine(
  result: { error?: string; errorCategory?: string },
  fallback: string,
): string {
  return result.errorCategory === FREE_CLAIMS_EXHAUSTED
    ? CLAIM_TRY_TOMORROW
    : result.error || fallback;
}
/** The existing generic retry line (the credential proof flow shows the same). */
export const SWEEP_TRY_AGAIN = "Something went wrong. Try again.";
/**
 * Every line a failed sweep can carry. A sweep never shows a server's or an
 * exception's text: anything else becomes `SWEEP_TRY_AGAIN`, and the row maps
 * the claim categories to their own short lines.
 */
export const SWEEP_FAILURE_LINES: ReadonlySet<string> = new Set([
  ALREADY_SENT,
  AUTHORITY_CHANGED,
  KEY_NOT_DERIVED,
  NO_PRIVATE_ADDRESS,
  TRANSFER_UNVERIFIED,
  SWEEP_TRY_AGAIN,
  STEALTH_IDENTITY_ACTION_COPY.cliFallback,
]);

export const CLAIM_ALREADY_CLAIMED = "claim_already_claimed";

/**
 * Whether prepare refused because the payout was already claimed.
 *
 * The widget calls the xochi Worker, which answers 409 with `error_category:
 * already_claimed` (worker-lib `CLAIM_FAILURE_STATUS`). Riddler's own shape, 400
 * `bad_request` with `details.reason: already_claimed` (SPEC §3.2), is accepted too
 * so a Worker that passes it through still reconciles.
 */
function prepareSaysAlreadyClaimed(result: {
  status?: number;
  errorCategory?: string;
  body?: unknown;
}): boolean {
  if (result.status === 409 && result.errorCategory === "already_claimed") return true;
  if (result.status !== 400 || result.errorCategory !== "bad_request") return false;
  if (result.body === null || typeof result.body !== "object") return false;
  const details = "details" in result.body ? result.body.details : undefined;
  return (
    details !== null &&
    typeof details === "object" &&
    "reason" in details &&
    details.reason === "already_claimed"
  );
}

function requestClaim(
  payment: ChainStealthPayment,
  recipientAddress: string,
  fullBalance: boolean,
  announcement: RecipientAnnouncement | null = null,
) {
  return apiPost<PreparedClaimData>("/api/stealth/claim/prepare", {
    counterfactualAddress: payment.announcement.stealthAddress,
    recipientAddress,
    chainId: payment.chainId,
    ...(fullBalance ? { fullBalance: true } : {}),
    ...(announcement
      ? {
          announcement: {
            schemeId: 1,
            ephemeralPubKey: announcement.ephemeralPubKey,
            viewTag: announcement.viewTag,
          },
        }
      : {}),
  });
}

const REVIEW_AGAIN = "This review is no longer current. Review the transfer again.";

type PreparedClaimVerification =
  | {
      ok: true;
      decoded: { token: string; amount: bigint };
      announced: { amount: bigint };
      authorization: Eip7702AuthorizationRequest | null;
    }
  | { ok: false; reason: string };

/**
 * Check the served claim op against what the scan read off chain, by the payment's
 * scheme. Both sides of every comparison are things the server did not supply: the
 * announcement's metadata, the scanned chain, the pinned EntryPoint and delegate, and
 * the address of the key about to sign.
 */
function verifyPrepared(
  payment: ChainStealthPayment,
  prepared: PreparedClaimData,
  recipientAddress: string,
  stealthPrivHex: Hex,
  full: FullBalance | null,
  announcement: RecipientAnnouncement | null,
): PreparedClaimVerification {
  const common = {
    userOperation: prepared.userOperation,
    entryPoint: prepared.entryPoint,
    servedUserOpHash: prepared.userOpHash,
    servedChainId: prepared.chainId,
    expectedChainId: payment.chainId,
    recipientAddress,
    expectedOwner: privateKeyToAddress(stealthPrivHex),
  };
  // A full-balance prepare is held to the client's balance and the served
  // `payoutAmount`; the exact path does not enforce the amount (checked by the caller).
  const fullParams = full ? { servedPayoutAmount: prepared.payoutAmount, fullBalance: full } : null;
  if (payment.accountScheme === "eip7702") {
    const params = {
      ...common,
      stealthAddress: payment.announcement.stealthAddress,
      trustedDelegates: TRUSTED_7702_DELEGATES[payment.chainId] ?? [],
      announced: decodeStandardAnnouncementMetadata(payment.announcement.metadata),
    };
    const verified = announcement
      ? verifyAnnouncedEip7702ClaimUserOp({
          ...params,
          recipientAnnouncement: announcement,
          fullBalance: fullParams,
        })
      : fullParams
        ? verifyFullBalanceEip7702ClaimUserOp({ ...params, ...fullParams })
        : verifyEip7702ClaimUserOp(params);
    if (!verified.ok) return verified;
    if (verified.authorization) {
      // The digest recomputed, the delegate pinned, chainId the payment's and not 0,
      // and the served tuple (when served) the op's.
      const auth = checkEip7702Authorization(
        verified.authorization,
        payment.chainId,
        prepared.authorization,
      );
      if (!auth.ok) return auth;
    }
    return verified;
  }
  const params = {
    ...common,
    counterfactualAddress: payment.announcement.stealthAddress,
    announced: decodeAnnouncementMetadata(payment.announcement.metadata),
  };
  const verified = announcement
    ? verifyAnnouncedClaimUserOp({
        ...params,
        recipientAnnouncement: announcement,
        fullBalance: fullParams,
      })
    : fullParams
      ? verifyFullBalanceClaimUserOp({ ...params, ...fullParams })
      : verifyClaimUserOp(params);
  return verified.ok ? { ...verified, authorization: null } : verified;
}

interface ClaimState {
  /** The scanner authority this state belongs to. */
  authority: object;
  isClaiming: boolean;
  isConfirming: boolean;
  error: string | null;
  receipts: readonly ClaimReceipt[];
  settled: ReadonlySet<ChainStealthPayment>;
  reconciliationRevision: number;
}

export function useStealthClaim(): UseStealthClaimReturn {
  const config = useConfig();
  const stealth = useStealth();
  const primaryKeys = stealth.getKeys();
  const historicalKeys = stealth.getHistoricalKeys();
  const keys = primaryKeys ?? historicalKeys;
  const scanner = useStealthScanner({
    keys: primaryKeys,
    historicalKeys,
    requireIndexedFinality: stealth.hasV2Identity,
    getHistoricalKeys: stealth.getHistoricalKeys,
    getKeys: stealth.getKeys,
    autoScan: false,
  });

  const currentPayments = useRef(scanner.payments);
  currentPayments.current = scanner.payments;
  // The prepare contract addresses the account and chain. Those fields must
  // distinguish the selected announcement from every other scanned payment.
  const sourceIsUnique = useCallback(
    (payment: ChainStealthPayment) =>
      !currentPayments.current.some(
        (other) => other !== payment && sourceId(other) === sourceId(payment),
      ),
    [],
  );

  const authority = scanner.authority;
  const currentAuthorityRef = useRef(authority);
  currentAuthorityRef.current = authority;
  const reviewRef = useRef<StoredReview | null>(null);
  const reviewRequestRef = useRef<{ source: string } | null>(null);
  const activeClaims = useRef(new Map<object, { source: string; reviewed: boolean }>());
  const isClaimingSource = useCallback(
    (source: string, reviewedOnly = false) =>
      Array.from(activeClaims.current.values()).some(
        (claim) => claim.source === source && (!reviewedOnly || claim.reviewed),
      ),
    [],
  );
  const usedSources = useRef(new Set<string>());
  const reviewedSources = useRef(new Set<string>());
  const discardPayout = useCallback(() => {
    reviewRef.current = null;
    reviewRequestRef.current = null;
  }, []);
  useEffect(() => {
    const unsubscribe = watchAccount(config, {
      onChange(account, previous) {
        if (
          account.chainId !== previous.chainId ||
          account.address !== previous.address ||
          account.connector?.uid !== previous.connector?.uid ||
          account.status !== previous.status
        )
          discardPayout();
      },
    });
    return () => {
      unsubscribe();
      discardPayout();
    };
  }, [config, discardPayout]);

  const activeClaimRef = useRef<object | null>(null);
  // Not reset with the authority: a claim already paid out stays paid out.
  const [claimedTo, setClaimedTo] = useState<ReadonlySet<string>>(() => new Set());
  const [claimState, setClaimState] = useState<ClaimState>({
    authority,
    isClaiming: false,
    isConfirming: false,
    error: null,
    receipts: [],
    settled: new Set(),
    reconciliationRevision: 0,
  });
  if (claimState.authority !== authority) {
    discardPayout();
    activeClaimRef.current = null;
    setClaimState({
      authority,
      isClaiming: false,
      isConfirming: false,
      error: null,
      receipts: [],
      settled: new Set(),
      reconciliationRevision: 0,
    });
  }

  // Prepare identifies the settlement by chain and account. Keep its explicit
  // refusal through rescans of that source, within this scanner authority only.
  const blockedSources = useMemo(() => new Map<string, ClaimBlock>(), [authority]);
  const claimBlock = useCallback(
    (payment: ChainStealthPayment) => blockedSources.get(sourceId(payment)) ?? null,
    [blockedSources],
  );
  const requiresClaimCli = useCallback(
    (payment: ChainStealthPayment) =>
      !hasStealthSponsorPath(payment) ||
      belowAnnouncedPayout(payment) ||
      blockedSources.has(sourceId(payment)),
    [blockedSources],
  );
  const markClaimBlocked = useCallback(
    (source: string, block: ClaimBlock) => {
      if (blockedSources.get(source) === block) return;
      blockedSources.set(source, block);
      setClaimState((prev) => (prev.authority === authority ? { ...prev } : prev));
    },
    [authority, blockedSources],
  );
  // A sweep refusal that holds for the account as it stands, per source.
  const sweepBlockedSources = useMemo(() => new Map<string, SweepBlock>(), [authority]);
  const sweepBlock = useCallback(
    (payment: ChainStealthPayment) => sweepBlockedSources.get(sourceId(payment)) ?? null,
    [sweepBlockedSources],
  );
  const alreadyClaimedSources = useMemo(() => new Set<string>(), [authority]);
  const isAlreadyClaimed = useCallback(
    (payment: ChainStealthPayment) =>
      payment.serviceClaimed === true || alreadyClaimedSources.has(sourceId(payment)),
    [alreadyClaimedSources],
  );
  const markAlreadyClaimed = useCallback(
    (source: string) => {
      if (alreadyClaimedSources.has(source)) return;
      alreadyClaimedSources.add(source);
      setClaimState((prev) =>
        prev.authority === authority
          ? { ...prev, reconciliationRevision: prev.reconciliationRevision + 1 }
          : prev,
      );
    },
    [alreadyClaimedSources, authority],
  );

  // Settled for good: later scans skip this announcement with no RPC (stealthSettled.ts).
  // The service said this address's payout is claimed: remembered by address, and
  // only while the live balance stays below the announced amount (stealthSettled.ts).
  const markAddressClaimed = useCallback(
    (payment: ChainStealthPayment) => {
      const keys = scanner.getPaymentKeys(payment);
      if (!keys) return;
      markStealthSettled(
        addressMarkId(keys.viewingKey, payment.chainId, payment.announcement.stealthAddress),
      );
    },
    [scanner.getPaymentKeys],
  );
  // Finality waits stop with this scope: a later wallet, key set or unmount writes
  // nothing for the old one (the next scan just reads that balance again).
  const finalityRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    finalityRef.current = controller;
    return () => controller.abort();
  }, [authority]);
  // This browser's claim was mined: once it is final, scans skip the announcement
  // with no RPC. The id is taken now, while the keys are held; nothing keeps them.
  const markClaimedWhenFinal = useCallback(
    (
      payment: ChainStealthPayment,
      txHash: string,
      opHash: string,
      payout: NonNullable<ClaimResult["payout"]>,
    ) => {
      const keys = scanner.getPaymentKeys(payment);
      const client = getPublicClient(config, { chainId: payment.chainId });
      if (!keys || !payment.accountScheme || !client || !isHex(txHash)) return;
      const id = announcementMarkId(
        keys.viewingKey,
        payment.chainId,
        payment.announcement,
        payment.accountScheme,
      );
      const signal = finalityRef.current?.signal;
      if (!signal) return;
      const { chainId, announcement } = payment;
      const info =
        payout.token.toLowerCase() === ERC5564_NATIVE_TOKEN
          ? { symbol: "ETH", decimals: 18 }
          : listedTokenInfo(payout.token, chainId);
      const receipt: ClaimReceipt = {
        id,
        timestamp: Date.now(),
        chainId,
        symbol: info?.symbol ?? null,
        amount: info ? formatTokenAmount(payout.amount, info.decimals, info.decimals) : "",
        fill: fillKey(
          chainId,
          announcement.txHash,
          payout.token,
          payout.announcedAmount.toString(),
        ),
      };
      void markSettledWhenFinal(client, txHash, opHash, id, {
        signal,
        isCurrent: () => currentAuthorityRef.current === authority && scanner.isCurrentAuthority(),
        onFinal: () => {
          setClaimState((prev) =>
            prev.authority !== authority || prev.receipts.some((row) => row.id === id)
              ? prev
              : { ...prev, receipts: [receipt, ...prev.receipts] },
          );
        },
      });
    },
    [authority, config, scanner.getPaymentKeys, scanner.isCurrentAuthority],
  );

  // Keys unlocked by `scan`, held until the render whose scanner owns them.
  const [unlockedForScan, setUnlockedForScan] = useState<{
    keys: StealthKeys;
    generation: number;
  } | null>(null);
  const scanUnlocked = scanner.scan;
  useEffect(() => {
    if (!unlockedForScan) return;
    setUnlockedForScan(null);
    if (
      unlockedForScan.keys === keys &&
      unlockedForScan.generation === getWalletSessionGeneration()
    ) {
      void scanUnlocked();
    }
  }, [unlockedForScan, keys, scanUnlocked]);

  const { getKeys, getHistoricalKeys, initializeKeys } = stealth;
  const scan = useCallback(async () => {
    if (currentAuthorityRef.current !== authority) return;
    setClaimState((prev) => ({ ...prev, error: null }));
    if (getKeys() || getHistoricalKeys()) {
      await scanner.scan();
      return;
    }
    const generation = getWalletSessionGeneration();
    if (!(await initializeKeys()) || generation !== getWalletSessionGeneration()) return;
    const unlockedKeys = getKeys();
    if (unlockedKeys) setUnlockedForScan({ keys: unlockedKeys, generation });
  }, [authority, scanner, getKeys, getHistoricalKeys, initializeKeys]);

  const readPayoutBalance = useCallback(
    async (payment: ChainStealthPayment, token: string) => {
      const client = getPublicClient(config, { chainId: payment.chainId });
      if (!client || !isAddress(token) || !isAddress(payment.announcement.stealthAddress))
        return undefined;
      if (token.toLowerCase() === ERC5564_NATIVE_TOKEN)
        return client.getBalance({ address: payment.announcement.stealthAddress });
      return client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [payment.announcement.stealthAddress],
      });
    },
    [config],
  );

  const preparePayout = useCallback(
    async (
      payment: ChainStealthPayment,
      destination: Address,
      oneTime?: RecipientAnnouncement,
    ): Promise<Result<ReviewedStealthPayout>> => {
      if (reviewRequestRef.current) return err("A review is already being prepared.");
      const announcement = oneTime ?? null;
      discardPayout();
      const source = sourceId(payment);
      if (!scanner.isPaymentAuthorized(payment) || !payment.stealthPrivKey?.length)
        return err("Scan again under the current wallet session.");
      if (requiresClaimCli(payment)) return err(STEALTH_IDENTITY_ACTION_COPY.cliFallback);
      if (
        !isAddress(destination) ||
        destination.toLowerCase() === zeroAddress ||
        destination.toLowerCase() === payment.announcement.stealthAddress.toLowerCase()
      )
        return err("Enter a different, valid destination address.");
      if (!sourceIsUnique(payment)) return err(SOURCE_NOT_UNIQUE);
      if (isClaimingSource(source) || usedSources.current.has(source))
        return err("This payment has already been sent or is being submitted.");
      if (alreadyClaimedSources.has(source))
        return err("Already claimed", { errorCategory: CLAIM_ALREADY_CLAIMED });

      const request = { source };
      reviewRequestRef.current = request;
      const expiresAt = Date.now() + CLAIM_PREPARE_WINDOW_MS;
      const isCurrent = () =>
        reviewRequestRef.current === request &&
        scanner.isPaymentAuthorized(payment) &&
        Date.now() < expiresAt &&
        !isClaimingSource(source) &&
        !usedSources.current.has(source) &&
        sourceIsUnique(payment);
      try {
        // Read before prepare, so a balance that covers the payment asks for all of it.
        const announced = announcedPayout(payment);
        const liveBalance = announced
          ? await readPayoutBalance(payment, announced.token).catch(() => undefined)
          : undefined;
        if (!isCurrent()) return err(REVIEW_AGAIN);
        // A balance read here that cannot cover the payment would only be
        // refused after the prepare spent a sponsorship, as the plain path knows.
        if (announced && liveBalance !== undefined && liveBalance < announced.amount)
          return err(BALANCE_SHORT);
        const full = fullBalanceFor(announced, liveBalance);
        const prepared = await requestClaim(payment, destination, full !== null, announcement);
        if (!isCurrent()) return err(REVIEW_AGAIN);
        if (!prepared.success) {
          if (prepared.errorCategory === "claim_payout_balance_short") return err(BALANCE_SHORT);
          // About this destination's announcement, not the payment: the row stays claimable.
          const refusal = announcement ? announcementRefusalOf(prepared) : null;
          if (refusal)
            return err("Unable to prepare a live Stealth funds transfer.", {
              status: prepared.status,
              errorCategory: refusal,
            });
          if (prepareSaysAlreadyClaimed(prepared)) {
            markAlreadyClaimed(source);
            markAddressClaimed(payment);
            return err("Already claimed", { errorCategory: CLAIM_ALREADY_CLAIMED });
          }
          const block = claimBlockOf(prepared);
          if (block) {
            markClaimBlocked(source, block);
            return err(STEALTH_IDENTITY_ACTION_COPY.cliFallback);
          }
          if (prepared.errorCategory === FREE_CLAIMS_EXHAUSTED)
            return err(CLAIM_TRY_TOMORROW, { errorCategory: FREE_CLAIMS_EXHAUSTED });
          return err("Unable to prepare a live Stealth funds transfer.");
        }
        const verified = verifyPrepared(
          payment,
          prepared.data,
          destination,
          bytesToHex(payment.stealthPrivKey),
          full,
          announcement,
        );
        // The Worker only requests the sponsored Riddler transfer action. It pays
        // the full announced token amount in a single ERC-20 transfer, or on a
        // full-balance prepare the whole balance read above (the verifier held it
        // to that). A different amount cannot establish a fee: the response has
        // no fee breakdown.
        const paymaster = prepared.data.userOperation?.paymaster;
        if (
          typeof paymaster !== "string" ||
          !isAddress(paymaster) ||
          paymaster.toLowerCase() === zeroAddress ||
          !verified.ok ||
          verified.decoded.token.toLowerCase() === destination.toLowerCase() ||
          !listedTokenInfo(verified.decoded.token, payment.chainId) ||
          verified.decoded.amount <= 0n ||
          (full === null && verified.decoded.amount !== verified.announced.amount)
        )
          return err("The exact payout and fee could not be verified.", {
            errorCategory: "claim_op_unverified",
          });

        const balance = full
          ? full.liveBalance
          : await readPayoutBalance(payment, verified.decoded.token);
        if (!isCurrent()) return err(REVIEW_AGAIN);
        if (balance === undefined || balance < verified.decoded.amount) return err(BALANCE_SHORT);

        const view = Object.freeze({
          destination,
          chainId: payment.chainId,
          token: verified.decoded.token,
          amount: verified.decoded.amount,
          fee: 0n,
          expiresAt,
          // Read only when an announcement was sent: no other claim says either way.
          ...(announcement && typeof prepared.data.carriesRecipientCredit === "boolean"
            ? { carriesRecipientCredit: prepared.data.carriesRecipientCredit }
            : {}),
        });
        reviewRef.current = {
          view,
          payment,
          data: prepared.data,
          balance,
          full,
          announcement,
          confirming: false,
        };
        return ok(view);
      } catch {
        return err("Unable to verify the Stealth funds transfer.");
      } finally {
        if (reviewRequestRef.current === request) reviewRequestRef.current = null;
      }
    },
    [
      discardPayout,
      isClaimingSource,
      readPayoutBalance,
      scanner.isPaymentAuthorized,
      requiresClaimCli,
      markClaimBlocked,
      alreadyClaimedSources,
      markAlreadyClaimed,
      markAddressClaimed,
      sourceIsUnique,
    ],
  );

  const claimOnce = useCallback(
    async (
      payment: ChainStealthPayment,
      recipientAddress: string,
      review?: StoredReview,
      privateDestinationUsed = false,
    ): Promise<ClaimResult> => {
      const revoked = (): ClaimResult => ({
        success: false,
        error: "Wallet, unlocked keys, or sign-in session changed. Scan again before claiming.",
        errorCategory: "claim_authority_revoked",
      });
      if (!scanner.isPaymentAuthorized(payment)) return revoked();
      if (requiresClaimCli(payment))
        return {
          success: false,
          error: STEALTH_IDENTITY_ACTION_COPY.cliFallback,
          errorCategory: "claim_cli_required",
        };
      if (!payment.stealthPrivKey || payment.stealthPrivKey.length === 0) {
        return { success: false, error: "Stealth spending key not derived" };
      }
      const source = sourceId(payment);
      if (alreadyClaimedSources.has(source))
        return {
          success: false,
          error: "Already claimed",
          errorCategory: CLAIM_ALREADY_CLAIMED,
        };
      if (
        isClaimingSource(source, !review) ||
        reviewedSources.current.has(source) ||
        (review && usedSources.current.has(source))
      ) {
        return { success: false, error: ALREADY_SENT };
      }
      if (
        reviewRequestRef.current?.source === source ||
        (reviewRef.current && sourceId(reviewRef.current.payment) === source)
      )
        discardPayout();
      const operation = {};
      activeClaims.current.set(operation, { source, reviewed: !!review });
      activeClaimRef.current = operation;
      const canUpdateUI = () =>
        currentAuthorityRef.current === authority &&
        activeClaimRef.current === operation &&
        scanner.isPaymentAuthorized(payment);
      const setClaimError = (error: string) => {
        if (canUpdateUI()) setClaimState((prev) => ({ ...prev, error }));
      };
      setClaimState((prev) => ({
        authority,
        isClaiming: true,
        isConfirming: false,
        error: null,
        receipts: prev.authority === authority ? prev.receipts : [],
        settled: prev.authority === authority ? prev.settled : new Set(),
        reconciliationRevision: prev.authority === authority ? prev.reconciliationRevision : 0,
      }));

      // Taken before prepare, so the poll deadline below falls inside the
      // server's window (which starts when it serves the prepare) rather than
      // after it.
      let preparedAt = Date.now();

      // The full-balance expectation this claim is prepared and verified under.
      let full: FullBalance | null = review?.full ?? null;
      // Only a review can carry one: the plain path never pays a one-time address.
      const announcement = review?.announcement ?? null;
      try {
        // The plain path runs the review's checks before spending a prepare (and a
        // sponsorship): prepare names only the chain and account, so another payment
        // at the same account is indistinguishable, and a balance below the
        // announced amount makes the op revert. A balance that covers it is claimed
        // whole (`fullBalance`).
        if (!review) {
          if (!sourceIsUnique(payment)) {
            setClaimError(SOURCE_NOT_UNIQUE);
            return { success: false, error: SOURCE_NOT_UNIQUE };
          }
          const announced = announcedPayout(payment);
          const balance = announced
            ? await readPayoutBalance(payment, announced.token).catch(() => undefined)
            : undefined;
          if (!scanner.isPaymentAuthorized(payment)) return revoked();
          // A failed read is not a short balance: a scan can read it again.
          if (announced && balance === undefined)
            return {
              success: false,
              error: BALANCE_UNAVAILABLE,
              errorCategory: CLAIM_BALANCE_UNREAD,
            };
          if (!announced || balance === undefined || balance < announced.amount) {
            setClaimError(BALANCE_SHORT);
            return { success: false, error: BALANCE_SHORT };
          }
          full = fullBalanceFor(announced, balance);
        }
        let prepared = review
          ? ok(review.data)
          : await requestClaim(payment, recipientAddress, full !== null);
        for (let attempt = 0; ; attempt++) {
          // Preparing is not authorization: the wallet/key/session may have changed
          // while the backend was building the operation.
          if (!scanner.isPaymentAuthorized(payment)) return revoked();
          if (!prepared.success) {
            if (prepareSaysAlreadyClaimed(prepared)) {
              markAlreadyClaimed(source);
              markAddressClaimed(payment);
              return {
                success: false,
                error: "Already claimed",
                errorCategory: CLAIM_ALREADY_CLAIMED,
              };
            }
            // A permanent refusal is the row's to show (`claimBlock`), not the banner's.
            const block = claimBlockOf(prepared);
            if (block) {
              markClaimBlocked(source, block);
              return {
                success: false,
                error: STEALTH_IDENTITY_ACTION_COPY.cliFallback,
                errorCategory: "claim_cli_required",
              };
            }
            const errorMsg = claimFailureLine(prepared, "Claim prepare failed");
            setClaimError(errorMsg);
            return { success: false, error: errorMsg, errorCategory: prepared.errorCategory };
          }

          const { userOpHash } = prepared.data;

          // Read the operation before signing it. The hash alone is valid over any
          // preimage that hashes to it, so signing it unverified authorises
          // whatever the server chose to build -- including a payout to somebody
          // else's address. Recompute the hash from the served op and confirm the
          // op pays THIS announced account out to THIS recipient (#472).
          //
          // Both sides of every comparison are things the server did not supply:
          // the announcement's metadata was read off chain during the scan, and
          // the owner is the address of the key that signs below.
          const stealthPrivHex = bytesToHex(payment.stealthPrivKey);
          const verified = verifyPrepared(
            payment,
            prepared.data,
            recipientAddress,
            stealthPrivHex,
            full,
            announcement,
          );
          if (!verified.ok) {
            // Refuse, never warn. The signature is the entire authorisation and
            // there is no later gate that could catch this.
            setClaimError(verified.reason);
            return { success: false, error: verified.reason, errorCategory: "claim_op_unverified" };
          }

          // From the verifier rather than re-derived here, so what the user is
          // shown is exactly what was checked.
          const payout = {
            token: verified.decoded.token,
            amount: verified.decoded.amount,
            announcedAmount: verified.announced.amount,
            ...(full ? { fullBalance: true } : {}),
          };

          // Sign the raw 32-byte userOpHash locally with the per-payment stealth
          // spending key, plus the EIP-7702 authorization when the op carries one
          // (built by the verifier from the pinned delegate and the scanned chain,
          // never from served bytes). The key never leaves the client.
          if (!scanner.isPaymentAuthorized(payment)) return revoked();
          if (
            review &&
            (Date.now() >= review.view.expiresAt ||
              payment.chainId !== review.view.chainId ||
              payout.token !== review.view.token ||
              payout.amount !== review.view.amount ||
              (review.full === null && payout.amount !== payout.announcedAmount))
          )
            return { success: false, error: REVIEW_AGAIN };
          const signature = signUserOpHash(userOpHash, stealthPrivHex);
          const authorization = verified.authorization
            ? signEip7702Authorization(verified.authorization, stealthPrivHex)
            : undefined;
          if (!scanner.isPaymentAuthorized(payment)) return revoked();
          const body: ClaimSubmitBody = authorization
            ? { userOpHash, signature, authorization }
            : { userOpHash, signature };

          // Phase 2 -- submit: send only the echoed hash + signature. The prepared
          // op is keyed by userOpHash alone; no intent id crosses the wire. While
          // the op is pending, the same body is resubmitted to poll it.
          const submitAccount = getAccount(config);
          const submitToken = getWalletToken();
          const submitGeneration = getWalletSessionGeneration();
          let sawUnknownSubmission = false;
          const outcome = await submitClaimUntilSettled(body, {
            post: async (endpoint, body, options) => {
              if (!scanner.isPaymentAuthorized(payment) && !sawUnknownSubmission)
                return err("The wallet session changed.", {
                  status: 409,
                  errorCategory: "claim_authority_revoked",
                });
              if (review) {
                const account = getAccount(config);
                if (
                  account.status !== "connected" ||
                  account.address !== submitAccount.address ||
                  account.connector?.uid !== submitAccount.connector?.uid ||
                  getWalletSessionGeneration() !== submitGeneration ||
                  getWalletToken() !== submitToken
                )
                  return err("The wallet session changed.", { status: 409 });
              }
              const result = await apiPost<ClaimSubmitted>(endpoint, body, options);
              if (!result.success && (result.status === undefined || result.status >= 500))
                sawUnknownSubmission = true;
              return result;
            },
            deadline:
              review && attempt === 0
                ? review.view.expiresAt
                : Math.min(
                    review?.view.expiresAt ?? Infinity,
                    preparedAt + CLAIM_PREPARE_WINDOW_MS,
                  ),
            now: Date.now,
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            onPending: () => {
              if (canUpdateUI()) setClaimState((prev) => ({ ...prev, isConfirming: true }));
            },
          });

          // A first `eip7702` op refused 422 before broadcast: its authorization went
          // stale because someone landed the signed tuple first (Riddler
          // docs/api/xochi.md). Nothing moved and P' is now delegated to the pinned
          // code, so prepare again, once: the new op carries no tuple. It is verified
          // and signed from scratch like the first.
          if (
            outcome.kind === "failed" &&
            outcome.status === 422 &&
            authorization !== undefined &&
            attempt === 0 &&
            !sawUnknownSubmission
          ) {
            preparedAt = Date.now();
            prepared = await requestClaim(payment, recipientAddress, full !== null, announcement);
            continue;
          }

          const reported = outcome.kind === "submitted" || outcome.kind === "unconfirmed";
          const unknown = !!review && outcome.kind === "failed" && sawUnknownSubmission;
          if (reported || unknown) {
            usedSources.current.add(source);
            if (review) reviewedSources.current.add(source);
          }
          if (reported) {
            // A private destination is the user's own unannounced address, not a
            // wallet the Cash out warning should know about.
            // Nor is a recipient's one-time address (an announced claim).
            if (!privateDestinationUsed && !announcement) {
              setClaimedTo((prev) => new Set(prev).add(recipientAddress.toLowerCase()));
              markStealthClaim(recipientAddress);
            }
            setClaimState((prev) =>
              prev.authority === authority
                ? { ...prev, settled: new Set(prev.settled).add(payment) }
                : prev,
            );
          }
          if (outcome.kind === "submitted") {
            markClaimedWhenFinal(payment, outcome.data.txHash, userOpHash, payout);
            return {
              success: true,
              txHash: outcome.data.txHash,
              opHash: outcome.data.opHash,
              payout,
            };
          }
          if (outcome.kind === "unconfirmed" || unknown) {
            return {
              success: false,
              pending: true,
              opHash: outcome.kind === "unconfirmed" ? outcome.opHash : userOpHash,
              errorCategory: "claim_pending",
              payout,
            };
          }
          const errorMsg = claimFailureLine(outcome, "Claim failed");
          setClaimError(errorMsg);
          return { success: false, error: errorMsg, errorCategory: outcome.errorCategory, payout };
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Claim failed";
        setClaimError(message);
        return { success: false, error: message };
      } finally {
        activeClaims.current.delete(operation);
        if (canUpdateUI()) {
          setClaimState((prev) => ({ ...prev, isConfirming: false, isClaiming: false }));
          activeClaimRef.current = null;
        }
      }
    },
    [
      authority,
      config,
      discardPayout,
      isClaimingSource,
      scanner.isPaymentAuthorized,
      requiresClaimCli,
      markClaimBlocked,
      alreadyClaimedSources,
      markAlreadyClaimed,
      markAddressClaimed,
      markClaimedWhenFinal,
      readPayoutBalance,
      sourceIsUnique,
    ],
  );

  const confirmPayout = useCallback(
    async (
      view: ReviewedStealthPayout,
      payment: ChainStealthPayment,
      destination: Address,
    ): Promise<ClaimResult> => {
      const review = reviewRef.current;
      const expired = (): ClaimResult => ({ success: false, error: REVIEW_AGAIN });
      if (!review || review.view !== view || review.confirming) return expired();
      const isCurrent = () =>
        reviewRef.current === review &&
        payment === review.payment &&
        destination === view.destination &&
        Date.now() < view.expiresAt &&
        scanner.isPaymentAuthorized(payment) &&
        !usedSources.current.has(sourceId(payment)) &&
        sourceIsUnique(payment);
      if (!isCurrent()) {
        discardPayout();
        return expired();
      }
      review.confirming = true;
      try {
        if ((await readPayoutBalance(payment, view.token)) !== review.balance || !isCurrent())
          return expired();
        return claimOnce(payment, destination, review);
      } catch {
        return expired();
      } finally {
        if (reviewRef.current === review) discardPayout();
      }
    },
    [claimOnce, discardPayout, readPayoutBalance, scanner.isPaymentAuthorized, sourceIsUnique],
  );

  /**
   * The address a claim pays: the payment's own restealth `P''` for `"private"`, else
   * the address given. Null when a private destination cannot be derived (keys locked,
   * or they do not round-trip): the claim is refused, never sent elsewhere.
   */
  const resolveDestination = useCallback(
    (payment: ChainStealthPayment, destination: ClaimDestination): string | null => {
      if (destination !== "private") return destination;
      const current = scanner.getPaymentKeys(payment);
      if (!current || !payment.stealthPrivKey?.length) return null;
      try {
        return privateDestination(current, privateKeyToAddress(bytesToHex(payment.stealthPrivKey)));
      } catch {
        return null;
      }
    },
    [scanner.getPaymentKeys],
  );

  const claim = useCallback(
    async (payment: ChainStealthPayment, destination: ClaimDestination): Promise<ClaimResult> => {
      const recipient = resolveDestination(payment, destination);
      if (!recipient) {
        return {
          success: false,
          error: "Can't make a private address. Unlock and scan again.",
          errorCategory: "claim_authority_revoked",
        };
      }
      return claimOnce(payment, recipient, undefined, destination === "private");
    },
    [claimOnce, resolveDestination],
  );

  /**
   * The live balance of every token the served sweep lists, read here on the
   * payment's chain. Empty when the entries are malformed or a read fails: the
   * verifier then refuses (an entry with no read never passes).
   */
  const readSweepBalances = useCallback(
    async (payment: ChainStealthPayment, sweep: unknown): Promise<SweepLiveBalance[]> => {
      const calls: unknown =
        typeof sweep === "object" && sweep !== null && "calls" in sweep ? sweep.calls : undefined;
      if (!Array.isArray(calls) || calls.length === 0 || calls.length > MAX_SWEEP_CALLS) return [];
      const balances: SweepLiveBalance[] = [];
      for (const entry of calls) {
        const token: unknown =
          typeof entry === "object" && entry !== null && "token" in entry ? entry.token : undefined;
        if (typeof token !== "string" || !isAddress(token)) return [];
        const balance = await readPayoutBalance(payment, token).catch(() => undefined);
        if (balance === undefined) return [];
        balances.push({ token, balance });
      }
      return balances;
    },
    [readPayoutBalance],
  );

  const sweepLeftovers = useCallback(
    async (payment: ChainStealthPayment, destination: ClaimDestination): Promise<SweepResult> => {
      const revoked = (): SweepResult => ({
        success: false,
        error: AUTHORITY_CHANGED,
        errorCategory: "claim_authority_revoked",
      });
      if (!scanner.isPaymentAuthorized(payment)) return revoked();
      if (!hasStealthSponsorPath(payment))
        return {
          success: false,
          error: STEALTH_IDENTITY_ACTION_COPY.cliFallback,
          errorCategory: "claim_cli_required",
        };
      if (!payment.stealthPrivKey?.length) return { success: false, error: KEY_NOT_DERIVED };
      const source = sourceId(payment);
      if (isClaimingSource(source)) return { success: false, error: ALREADY_SENT };
      // Same destination a claim of this payment would pay.
      const recipient = resolveDestination(payment, destination);
      if (!recipient)
        return {
          success: false,
          error: NO_PRIVATE_ADDRESS,
          errorCategory: "claim_authority_revoked",
        };

      const operation = {};
      activeClaims.current.set(operation, { source, reviewed: false });
      activeClaimRef.current = operation;
      const canUpdateUI = () =>
        currentAuthorityRef.current === authority &&
        activeClaimRef.current === operation &&
        scanner.isPaymentAuthorized(payment);
      setClaimState((prev) => ({
        ...prev,
        authority,
        isClaiming: true,
        isConfirming: false,
        error: null,
      }));
      const preparedAt = Date.now();
      try {
        const stealthPrivHex = bytesToHex(payment.stealthPrivKey);
        const counterfactualAddress = payment.announcement.stealthAddress;
        const issuedAt = Math.floor(preparedAt / 1000);
        // Refuses a zero or self recipient before anything is signed.
        const ownershipProof = signClaimSweepProof(stealthPrivHex, {
          chainId: payment.chainId,
          counterfactualAddress,
          recipientAddress: recipient,
          issuedAt,
        });
        const prepared = await apiPost<PreparedClaimData>("/api/stealth/claim/prepare", {
          counterfactualAddress,
          recipientAddress: recipient,
          chainId: payment.chainId,
          action: "sweep",
          ownershipProof,
          proofIssuedAt: issuedAt,
        });
        if (!scanner.isPaymentAuthorized(payment)) return revoked();
        if (!prepared.success) {
          const block = sweepBlockOf(prepared);
          if (block && !sweepBlockedSources.has(source)) {
            sweepBlockedSources.set(source, block);
            setClaimState((prev) => (prev.authority === authority ? { ...prev } : prev));
          }
          return {
            success: false,
            error: SWEEP_TRY_AGAIN,
            errorCategory: prepared.errorCategory,
          };
        }

        // The served entries are the server's choice of tokens; each must move
        // exactly the balance read here, to `recipient`, and nothing else may move.
        const liveBalances = await readSweepBalances(payment, prepared.data.sweep);
        if (!scanner.isPaymentAuthorized(payment)) return revoked();
        const verified = verifySweepUserOp({
          userOperation: prepared.data.userOperation,
          entryPoint: prepared.data.entryPoint,
          servedUserOpHash: prepared.data.userOpHash,
          servedChainId: prepared.data.chainId,
          expectedChainId: payment.chainId,
          senderAddress: counterfactualAddress,
          recipientAddress: recipient,
          sweep: prepared.data.sweep,
          liveBalances,
        });
        if (!verified.ok)
          return {
            success: false,
            error: TRANSFER_UNVERIFIED,
            errorCategory: "claim_op_unverified",
          };

        const { userOpHash } = prepared.data;
        const signature = signUserOpHash(userOpHash, stealthPrivHex);
        if (!scanner.isPaymentAuthorized(payment)) return revoked();
        let sawUnknownSubmission = false;
        const outcome = await submitClaimUntilSettled(
          { userOpHash, signature },
          {
            post: async (endpoint, body, options) => {
              if (!scanner.isPaymentAuthorized(payment) && !sawUnknownSubmission)
                return err("The wallet session changed.", {
                  status: 409,
                  errorCategory: "claim_authority_revoked",
                });
              const result = await apiPost<ClaimSubmitted>(endpoint, body, options);
              if (!result.success && (result.status === undefined || result.status >= 500))
                sawUnknownSubmission = true;
              return result;
            },
            deadline: preparedAt + CLAIM_PREPARE_WINDOW_MS,
            now: Date.now,
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            onPending: () => {
              if (canUpdateUI()) setClaimState((prev) => ({ ...prev, isConfirming: true }));
            },
          },
        );
        if (
          (outcome.kind === "submitted" || outcome.kind === "unconfirmed") &&
          destination !== "private"
        ) {
          setClaimedTo((prev) => new Set(prev).add(recipient.toLowerCase()));
          markStealthClaim(recipient);
        }
        if (outcome.kind === "submitted")
          return { success: true, txHash: outcome.data.txHash, opHash: outcome.data.opHash };
        if (outcome.kind === "unconfirmed")
          return {
            success: false,
            pending: true,
            opHash: outcome.opHash,
            errorCategory: "claim_pending",
          };
        return { success: false, error: SWEEP_TRY_AGAIN, errorCategory: outcome.errorCategory };
      } catch {
        return { success: false, error: SWEEP_TRY_AGAIN };
      } finally {
        activeClaims.current.delete(operation);
        if (canUpdateUI()) {
          setClaimState((prev) => ({ ...prev, isConfirming: false, isClaiming: false }));
          activeClaimRef.current = null;
        }
      }
    },
    [
      authority,
      isClaimingSource,
      readSweepBalances,
      resolveDestination,
      scanner.isPaymentAuthorized,
      sweepBlockedSources,
    ],
  );

  const [claimAllProgress, setClaimAllProgress] = useState<ClaimAllProgress | null>(null);
  const claimAllRef = useRef<AbortController | null>(null);
  const stopClaimAll = useCallback(() => {
    claimAllRef.current?.abort();
  }, []);
  // A new wallet, key or session scope ends a claim-all of the old one.
  useEffect(() => () => claimAllRef.current?.abort(), [authority]);

  const claimAll = useCallback(
    async (
      destination: ClaimDestination,
      options: ClaimAllOptions = {},
    ): Promise<{ claimed: number; failed: number; pending: number }> => {
      let claimed = 0;
      let failed = 0;
      let pending = 0;
      if (claimAllRef.current) return { claimed, failed, pending };
      const controller = new AbortController();
      claimAllRef.current = controller;
      const spaced = !options.now;
      const queue = scanner.payments.filter(
        (payment) =>
          !requiresClaimCli(payment) &&
          !isAlreadyClaimed(payment) &&
          payment.amount !== undefined &&
          !claimState.settled.has(payment) &&
          !reviewedSources.current.has(sourceId(payment)),
      );
      setClaimAllProgress({ spaced, remaining: queue.length });
      try {
        await runSpaced(
          queue,
          async (payment) => {
            // Each payment is its own claim: its own prepare, op and signature, and
            // (when private) its own destination. Never Riddler's multi form (refused 400).
            const result = await claim(payment, destination);
            setClaimAllProgress((prev) =>
              prev ? { ...prev, remaining: Math.max(prev.remaining - 1, 0) } : prev,
            );
            if (result.success) {
              claimed++;
              return "continue";
            }
            // Sent and unmined past its window: a property of that op, not of the
            // caller, so the rest of the list is still worth claiming.
            if (result.pending) {
              pending++;
              return "continue";
            }
            failed++;
            // Both of these are properties of the caller or the deployment rather
            // than of this payment, so every remaining iteration would fail the same
            // way. Stop rather than walk the rest of the list.
            //
            // `claim_rate_limited` is the obvious one: continuing burns budget the
            // user needs for the retry.
            //
            // `claim_op_unverified` costs more than budget. Its realistic causes are
            // systemic (a solver predating Riddler #847, a userOpHash or EntryPoint drift,
            // an announcement format change), and by the time it fires the prepare
            // has already succeeded, which consumed a `claim_prepare` token, a slot
            // in Riddler's per-counterfactual limiter, and a real Pimlico
            // sponsorship. Walking N payments spends all three N times over to
            // collect the same refusal. This is the harm shape of #468.
            //
            // `claim_unavailable` (stealth claims switched off) is the deployment's,
            // and every later prepare would spend a rate-limit token on it.
            //
            // `free_claims_exhausted` is the user's daily limit: every later row
            // would be refused until 00:00 UTC. The rest stay claimable.
            return result.errorCategory === "claim_rate_limited" ||
              result.errorCategory === FREE_CLAIMS_EXHAUSTED ||
              result.errorCategory === "claim_op_unverified" ||
              result.errorCategory === "claim_authority_revoked" ||
              result.errorCategory === "claim_unavailable"
              ? "stop"
              : "continue";
          },
          { now: !spaced, signal: controller.signal, ...options.spacing },
        );
      } finally {
        if (claimAllRef.current === controller) claimAllRef.current = null;
        setClaimAllProgress(null);
      }

      return { claimed, failed, pending };
    },
    [scanner.payments, claim, claimState.settled, requiresClaimCli, isAlreadyClaimed],
  );

  return {
    payments: scanner.payments,
    held: scanner.held,
    moved: scanner.moved,
    getHeldKeys: scanner.getHeldKeys,
    arriving: scanner.arriving,
    arrivalFor(payment, action) {
      const row = scanner.arrivalChecks.get(eventId(payment.chainId, payment.announcement));
      if (
        !row ||
        currentAuthorityRef.current !== authority ||
        !currentPayments.current.includes(payment)
      )
        return;
      const source = sourceId(payment);
      const eligible =
        !isAlreadyClaimed(payment) &&
        !requiresClaimCli(payment) &&
        !reviewedSources.current.has(source) &&
        !isClaimingSource(source) &&
        (action !== "send" || !usedSources.current.has(source)) &&
        payment.amount !== undefined &&
        BigInt(payment.amount) > 0n &&
        !!announcedPayout(payment) &&
        sourceIsUnique(payment) &&
        payment.stealthPrivKey.some((byte) => byte !== 0);
      return {
        ...row,
        token: payment.tokenAddress ?? row.token,
        amount: payment.amount,
        status: row.status === "matched" ? (eligible ? "ready" : "confirmed") : row.status,
      };
    },
    receipts:
      claimState.authority === authority
        ? claimState.receipts.map((receipt) =>
            scanner.soleAnnouncements.has(receipt.id) ? receipt : { ...receipt, fill: null },
          )
        : [],
    settledPayments:
      claimState.authority === authority
        ? reviewedSources.current.size
          ? new Set([
              ...claimState.settled,
              ...scanner.payments.filter((payment) =>
                reviewedSources.current.has(sourceId(payment)),
              ),
            ])
          : claimState.settled
        : NO_PAYMENTS,
    claimedTo,
    isScanning: scanner.isScanning,
    isClaiming: claimState.authority === authority && claimState.isClaiming,
    isConfirming: claimState.authority === authority && claimState.isConfirming,
    error: (claimState.authority === authority ? claimState.error : null) || stealth.error,
    scanError: scanner.error,
    authority,
    lastScannedBlock: scanner.lastScannedBlock,
    hasScanned: scanner.hasScanned,
    isInitialized: stealth.isInitialized,
    keysReady: keys !== null,
    keyStatus: stealth.keyStatus,
    isRegistered: stealth.isRegistered,
    isLoading: stealth.isLoading,
    isRegistering: stealth.isRegistering,
    initializeKeys: stealth.initializeKeys,
    scan,
    scanHistory: scanner.scanHistory,
    claim,
    preparePayout,
    confirmPayout,
    discardPayout,
    claimAll,
    claimAllProgress,
    requiresClaimCli,
    claimBlock,
    isAlreadyClaimed,
    reconciliationRevision:
      claimState.authority === authority ? claimState.reconciliationRevision : 0,
    sweepLeftovers,
    sweepBlock,
    stopClaimAll,
    clearPayments: scanner.clearPayments,
  };
}
