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
 *    re-prepared or re-signed. See claimSubmitPoll.
 */

import { diagCode, reportDiag } from "../lib/diagnostics.js";
import { useState, useCallback, useEffect, useRef } from "react";
import {
  decodeAnnouncementMetadata,
  decodeStandardAnnouncementMetadata,
  signEip7702Authorization,
  signUserOpHash,
  verifyClaimUserOp,
  verifyEip7702ClaimUserOp,
  type Eip7702AuthorizationRequest,
  type StealthKeys,
  type UserOperationV08,
} from "@xochi/signer";
import { TRUSTED_7702_DELEGATES } from "@xochi/client";
import { STEALTH_EIP7702_PAYOUT } from "../config.js";
import { bytesToHex, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { useStealth, type StealthKeyStatus } from "./useStealth.js";
import { useStealthScanner, type ChainStealthPayment } from "./useStealthScanner.js";
import { apiPost } from "../lib/api.js";
import {
  CLAIM_PREPARE_WINDOW_MS,
  submitClaimUntilSettled,
  type ClaimSubmitBody,
} from "../lib/claimSubmitPoll.js";
import { markStealthClaim } from "../lib/stealthClaimMarks.js";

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
  payout?: { token: string; amount: bigint; announcedAmount: bigint };
  /**
   * The op was accepted and was still unconfirmed when polling ended -- its
   * pending window closed, or the server stopped answering for it. Not a
   * failure: it may yet land, so the UI shows it as pending rather than as an
   * error. `error` is unset; `opHash` names it.
   */
  pending?: boolean;
}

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
  /** Error from scanning or claiming */
  error: string | null;
  /** Last scanned block number */
  lastScannedBlock: bigint | null;
  /** A scan has completed at least once this session (see useStealthScanner) */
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
  registerMetaAddress: () => Promise<string | null>;
  /**
   * Scan for incoming stealth payments. Locked keys are unlocked first (one
   * wallet signature), then the scan runs under the unlocked authority.
   */
  scan: () => Promise<void>;
  /** Claim a specific stealth payment on the chain it settled on */
  claim: (payment: ChainStealthPayment, recipientAddress: string) => Promise<ClaimResult>;
  /** Payments this session already claimed or sent (still confirming): not claimable again. */
  settledPayments: ReadonlySet<ChainStealthPayment>;
  /**
   * Lowercase wallets this tab paid a claim out to (sent or still confirming).
   * In memory only: a reload, or a claim made elsewhere, is not known here.
   */
  claimedTo: ReadonlySet<string>;
  /** Claim all matched payments */
  claimAll: (
    recipientAddress: string,
  ) => Promise<{ claimed: number; failed: number; pending: number }>;
  /** Clear found payments */
  clearPayments: () => void;
}

const NO_PAYMENTS: ReadonlySet<ChainStealthPayment> = new Set();

interface PreparedClaimData {
  userOpHash: Hex;
  chainId: number;
  userOperation?: UserOperationV08;
  entryPoint?: string;
}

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
  if (payment.accountScheme === "eip7702") {
    // The scanner yields these only while the flag is on; refuse rather than sign
    // a 7702 op on a deploy whose server is not making 7702 payouts.
    if (!STEALTH_EIP7702_PAYOUT) {
      return { ok: false, reason: "The operation names an unexpected account factory." };
    }
    return verifyEip7702ClaimUserOp({
      ...common,
      stealthAddress: payment.announcement.stealthAddress,
      trustedDelegates: TRUSTED_7702_DELEGATES[payment.chainId] ?? [],
      announced: decodeStandardAnnouncementMetadata(payment.announcement.metadata),
    });
  }
  const verified = verifyClaimUserOp({
    ...common,
    counterfactualAddress: payment.announcement.stealthAddress,
    announced: decodeAnnouncementMetadata(payment.announcement.metadata),
  });
  return verified.ok ? { ...verified, authorization: null } : verified;
}

interface ClaimState {
  /** The scanner authority this state belongs to. */
  authority: object;
  isClaiming: boolean;
  isConfirming: boolean;
  error: string | null;
  settled: ReadonlySet<ChainStealthPayment>;
}

export function useStealthClaim(): UseStealthClaimReturn {
  const stealth = useStealth();
  const keys = stealth.getKeys();
  const scanner = useStealthScanner({
    keys,
    getKeys: stealth.getKeys,
    autoScan: false,
  });

  const authority = scanner.authority;
  const currentAuthorityRef = useRef(authority);
  currentAuthorityRef.current = authority;
  const activeClaimRef = useRef<object | null>(null);
  // Not reset with the authority: a claim already paid out stays paid out.
  const [claimedTo, setClaimedTo] = useState<ReadonlySet<string>>(() => new Set());
  const [claimState, setClaimState] = useState<ClaimState>({
    authority,
    isClaiming: false,
    isConfirming: false,
    error: null,
    settled: new Set(),
  });
  if (claimState.authority !== authority) {
    activeClaimRef.current = null;
    setClaimState({
      authority,
      isClaiming: false,
      isConfirming: false,
      error: null,
      settled: new Set(),
    });
  }

  // Keys unlocked by `scan`, held until the render whose scanner owns them.
  const [unlockedForScan, setUnlockedForScan] = useState<StealthKeys | null>(null);
  const scanUnlocked = scanner.scan;
  useEffect(() => {
    if (!unlockedForScan) return;
    setUnlockedForScan(null);
    if (unlockedForScan === keys) void scanUnlocked();
  }, [unlockedForScan, keys, scanUnlocked]);

  const { getKeys, initializeKeys } = stealth;
  const scan = useCallback(async () => {
    if (currentAuthorityRef.current !== authority) return;
    setClaimState((prev) => ({ ...prev, error: null }));
    if (getKeys()) {
      await scanner.scan();
      return;
    }
    if (!(await initializeKeys())) return;
    setUnlockedForScan(getKeys());
  }, [authority, scanner, getKeys, initializeKeys]);

  const claimOnce = useCallback(
    async (payment: ChainStealthPayment, recipientAddress: string): Promise<ClaimResult> => {
      const revoked = (): ClaimResult => ({
        success: false,
        error: "Wallet, unlocked keys, or sign-in session changed. Scan again before claiming.",
        errorCategory: "claim_authority_revoked",
      });
      if (!scanner.isPaymentAuthorized(payment)) return revoked();
      if (!payment.stealthPrivKey || payment.stealthPrivKey.length === 0) {
        return { success: false, error: "Stealth spending key not derived" };
      }
      const operation = {};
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
        settled: prev.authority === authority ? prev.settled : new Set(),
      }));

      // Taken before prepare, so the poll deadline below falls inside the
      // server's window (which starts when it serves the prepare) rather than
      // after it.
      const preparedAt = Date.now();

      try {
        // Phase 1 -- prepare: Riddler builds the sponsored UserOp and returns its
        // hash. Keyed on the announced address (the counterfactual SimpleAccount,
        // or address(P') itself for an eip7702 payment, which Riddler records as
        // both) AND chain: the same address can exist on Ethereum and Base, so
        // omitting the chain could resolve a different settlement. No private
        // material is sent.
        const prepared = await apiPost<{
          userOpHash: Hex;
          chainId: number;
          stealthAddress: string;
          counterfactualAddress: string;
          userOperation?: UserOperationV08;
          entryPoint?: string;
        }>("/api/stealth/claim/prepare", {
          counterfactualAddress: payment.announcement.stealthAddress,
          recipientAddress,
          chainId: payment.chainId,
        });

        // Preparing is not authorization: the wallet/key/session may have changed
        // while the backend was building the operation.
        if (!scanner.isPaymentAuthorized(payment)) return revoked();
        if (!prepared.success) {
          const errorMsg = prepared.error || "Claim prepare failed";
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
        const verified = verifyPrepared(payment, prepared.data, recipientAddress, stealthPrivHex);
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
        };

        // Sign the raw 32-byte userOpHash locally with the per-payment stealth
        // spending key, plus the EIP-7702 authorization when the op carries one
        // (built by the verifier from the pinned delegate and the scanned chain,
        // never from served bytes). The key never leaves the client.
        if (!scanner.isPaymentAuthorized(payment)) return revoked();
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
        const outcome = await submitClaimUntilSettled(body, {
          post: apiPost,
          deadline: preparedAt + CLAIM_PREPARE_WINDOW_MS,
          now: Date.now,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          onPending: () => {
            if (canUpdateUI()) setClaimState((prev) => ({ ...prev, isConfirming: true }));
          },
        });

        if (outcome.kind === "submitted" || outcome.kind === "unconfirmed") {
          setClaimedTo((prev) => new Set(prev).add(recipientAddress.toLowerCase()));
          markStealthClaim(recipientAddress);
          setClaimState((prev) =>
            prev.authority === authority
              ? { ...prev, settled: new Set(prev.settled).add(payment) }
              : prev,
          );
        }
        if (outcome.kind === "submitted") {
          return {
            success: true,
            txHash: outcome.data.txHash,
            opHash: outcome.data.opHash,
            payout,
          };
        }
        if (outcome.kind === "unconfirmed") {
          return {
            success: false,
            pending: true,
            opHash: outcome.opHash,
            errorCategory: "claim_pending",
            payout,
          };
        }
        const errorMsg = outcome.error || "Claim failed";
        setClaimError(errorMsg);
        return { success: false, error: errorMsg, errorCategory: outcome.errorCategory, payout };
      } catch (err) {
        const message = err instanceof Error ? err.message : "Claim failed";
        setClaimError(message);
        return { success: false, error: message };
      } finally {
        if (canUpdateUI()) {
          setClaimState((prev) => ({ ...prev, isConfirming: false, isClaiming: false }));
          activeClaimRef.current = null;
        }
      }
    },
    [authority, scanner.isPaymentAuthorized],
  );

  // A refused claim is reported by its category (lib/diagnostics); a pending one is not a failure.
  const claim = useCallback(
    async (payment: ChainStealthPayment, recipientAddress: string): Promise<ClaimResult> => {
      const result = await claimOnce(payment, recipientAddress);
      if (!result.success && !result.pending)
        reportDiag({
          flow: "claim",
          stage: "submit",
          code: diagCode(result.errorCategory),
          chainId: payment.chainId,
        });
      return result;
    },
    [claimOnce],
  );

  const claimAll = useCallback(
    async (
      recipientAddress: string,
    ): Promise<{ claimed: number; failed: number; pending: number }> => {
      let claimed = 0;
      let failed = 0;
      let pending = 0;
      // One report per Claim all, by its first refusal and without a chain:
      // per-payment reports would reveal how many payments the user holds.
      let firstRefusal: string | undefined;

      for (const payment of scanner.payments) {
        const result = await claimOnce(payment, recipientAddress);
        if (result.success) {
          claimed++;
          continue;
        }
        // Sent and unmined past its window: a property of that op, not of the
        // caller, so the rest of the list is still worth claiming.
        if (result.pending) {
          pending++;
          continue;
        }
        failed++;
        firstRefusal ??= result.errorCategory ?? "other";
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
        if (
          result.errorCategory === "claim_rate_limited" ||
          result.errorCategory === "claim_op_unverified" ||
          result.errorCategory === "claim_authority_revoked"
        ) {
          break;
        }
      }

      if (firstRefusal !== undefined)
        reportDiag({ flow: "claim", stage: "submit", code: diagCode(firstRefusal) });
      return { claimed, failed, pending };
    },
    [scanner.payments, claimOnce],
  );

  return {
    payments: scanner.payments,
    settledPayments: claimState.authority === authority ? claimState.settled : NO_PAYMENTS,
    claimedTo,
    isScanning: scanner.isScanning,
    isClaiming: claimState.authority === authority && claimState.isClaiming,
    isConfirming: claimState.authority === authority && claimState.isConfirming,
    error:
      (claimState.authority === authority ? claimState.error : null) ||
      scanner.error ||
      stealth.error,
    lastScannedBlock: scanner.lastScannedBlock,
    hasScanned: scanner.hasScanned,
    isInitialized: stealth.isInitialized,
    keysReady: stealth.keysReady,
    keyStatus: stealth.keyStatus,
    isRegistered: stealth.isRegistered,
    isLoading: stealth.isLoading,
    isRegistering: stealth.isRegistering,
    initializeKeys: stealth.initializeKeys,
    registerMetaAddress: stealth.registerMetaAddress,
    scan,
    claim,
    claimAll,
    clearPayments: scanner.clearPayments,
  };
}
