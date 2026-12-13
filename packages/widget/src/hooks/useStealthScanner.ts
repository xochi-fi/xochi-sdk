/**
 * useStealthScanner Hook
 *
 * Finds incoming ERC-5564 stealth payments by reading the worker's per-chain
 * announcement index, then matching view tags and the announced address locally:
 * the stealth EOA itself (standard payments) or the counterfactual SimpleAccount
 * it owns (legacy Xochi payments). Every locally trusted settlement chain is scanned: solver
 * narrowing stops new quotes, but cannot make an existing payout disappear.
 */

import { useState, useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useAccount, useConfig } from "wagmi";
import { getAccount, getPublicClient, watchAccount } from "wagmi/actions";
import type { Hex } from "viem";
import { z } from "zod";
import { stealthFactoryFor, type StealthPayment, type StealthKeys } from "@xochi/signer";
import {
  isTrustedStealthFactory,
  MAX_ANNOUNCEMENT_LIMIT,
  TRUSTED_7702_DELEGATES,
  TRUSTED_STEALTH_FACTORIES,
  trustedStealthChains,
} from "@xochi/client";
import { scanAnnouncements, StealthScanIncompleteError } from "../lib/stealth.js";
import { apiGet } from "../lib/api.js";
import { debugLog } from "../lib/debug.js";
import {
  getWalletToken,
  hasWalletSession,
  getWalletSessionGeneration,
  subscribeWalletSession,
} from "../lib/walletSession.js";
import { useCapabilities } from "./useCapabilities.js";
import { STEALTH_EIP7702_PAYOUT } from "../config.js";

const DEFAULT_SCAN_LIMIT = 500;
const SCAN_CHAIN_IDS = trustedStealthChains();

/** A matched payment and the chain whose claim operation must sweep it. */
export interface ChainStealthPayment extends StealthPayment {
  chainId: number;
}

interface AnnouncementsResponseBody {
  success: boolean;
  announcements: unknown[];
  count: number;
}

const announcementSchema = z.object({
  schemeId: z.int().nonnegative(),
  stealthAddress: z.string(),
  caller: z.string(),
  ephemeralPubKey: z.string(),
  metadata: z.string(),
  blockNumber: z.int().nonnegative(),
  txHash: z.string(),
  logIndex: z.int().nonnegative(),
});

export interface UseStealthScannerParams {
  /** Stealth keys for scanning (from useStealth) */
  keys: StealthKeys | null;
  /** Live key getter: lets a key lock revoke work before the next render. */
  getKeys?: () => StealthKeys | null;
  /** Whether to auto-scan on mount */
  autoScan?: boolean;
  /** Max announcements to request per chain (default 500). */
  limit?: number;
}

export interface UseStealthScannerReturn {
  /** Discovered stealth payments, tagged with their settlement chain */
  payments: ChainStealthPayment[];
  /** Whether currently scanning */
  isScanning: boolean;
  /** Highest announcement block seen in the last scan (for display) */
  lastScannedBlock: bigint | null;
  /** The latest full scan completed for every configured network. */
  hasScanned: boolean;
  /** Error message if any */
  error: string | null;
  /** Scan every trusted settlement chain. */
  scan: (fromBlock?: bigint) => Promise<void>;
  /** Clear discovered payments */
  clearPayments: () => void;
  /** Opaque, in-memory scope; never persisted or supplied by the backend. */
  authority: object;
  /** Rejects payments not discovered by this scanner's current unlocked scope. */
  isPaymentAuthorized: (payment: ChainStealthPayment) => boolean;
}

interface ChainScanResult {
  chainId: number;
  payments: ChainStealthPayment[];
  maxBlock: number;
  /** Set when some announcements could not be checked; `payments` are still real. */
  incomplete?: unknown;
}

interface ScanAuthority {
  address: string | undefined;
  connectorUid: string | undefined;
  keys: StealthKeys | null;
  token: string | null;
  sessionGeneration: number;
  revoked: boolean;
  payments: Set<ChainStealthPayment>;
}

function revokeAuthority(authority: ScanAuthority): void {
  authority.revoked = true;
  for (const payment of authority.payments) payment.stealthPrivKey?.fill(0);
  authority.payments.clear();
}

export function useStealthScanner({
  keys,
  getKeys,
  autoScan = false,
  limit = DEFAULT_SCAN_LIMIT,
}: UseStealthScannerParams): UseStealthScannerReturn {
  const { address, connector } = useAccount();
  const config = useConfig();
  const { capabilities } = useCapabilities();
  const token = address && hasWalletSession(address) ? getWalletToken() : null;
  const authorityRef = useRef<ScanAuthority | null>(null);
  const subscribeToSession = useCallback(
    (listener: () => void) =>
      subscribeWalletSession(() => {
        if (authorityRef.current) revokeAuthority(authorityRef.current);
        listener();
      }),
    [],
  );
  const sessionGeneration = useSyncExternalStore(
    subscribeToSession,
    getWalletSessionGeneration,
    getWalletSessionGeneration,
  );
  if (
    !authorityRef.current ||
    authorityRef.current.revoked ||
    authorityRef.current.address !== address?.toLowerCase() ||
    authorityRef.current.connectorUid !== connector?.uid ||
    authorityRef.current.keys !== keys ||
    authorityRef.current.token !== token ||
    authorityRef.current.sessionGeneration !== sessionGeneration
  ) {
    if (authorityRef.current) revokeAuthority(authorityRef.current);
    authorityRef.current = {
      address: address?.toLowerCase(),
      connectorUid: connector?.uid,
      keys,
      token,
      sessionGeneration,
      revoked: false,
      payments: new Set(),
    };
  }
  const authority = authorityRef.current;
  const [state, setState] = useState({
    authority,
    payments: [] as ChainStealthPayment[],
    isScanning: false,
    lastScannedBlock: null as bigint | null,
    hasScanned: false,
    error: null as string | null,
  });
  if (state.authority !== authority) {
    setState({
      authority,
      payments: [],
      isScanning: false,
      lastScannedBlock: null,
      hasScanned: false,
      error: null,
    });
  }
  const scanningRef = useRef<ScanAuthority | null>(null);

  const isCurrentAuthority = useCallback(() => {
    const account = getAccount(config);
    const current =
      authorityRef.current === authority &&
      !authority.revoked &&
      !!authority.address &&
      account.status === "connected" &&
      account.address?.toLowerCase() === authority.address &&
      account.connector?.uid === authority.connectorUid &&
      (hasWalletSession(authority.address) ? getWalletToken() : null) === authority.token &&
      getWalletSessionGeneration() === authority.sessionGeneration &&
      (!getKeys || getKeys() === authority.keys);
    if (!current) revokeAuthority(authority);
    return current && !!authority.keys && !!authority.token;
  }, [authority, config, getKeys]);

  useEffect(
    () =>
      watchAccount(config, {
        onChange(account) {
          const active = authorityRef.current;
          if (
            active &&
            (account.status !== "connected" ||
              account.address?.toLowerCase() !== active.address ||
              account.connector?.uid !== active.connectorUid)
          )
            revokeAuthority(active);
        },
      }),
    [config],
  );
  useEffect(() => {
    // React's development effect replay must create a fresh scope too.
    if (authorityRef.current?.revoked) setState((prev) => ({ ...prev }));
    return () => {
      if (authorityRef.current) revokeAuthority(authorityRef.current);
    };
  }, []);

  const isPaymentAuthorized = useCallback(
    (payment: ChainStealthPayment) => isCurrentAuthority() && authority.payments.has(payment),
    [authority, isCurrentAuthority],
  );

  const scan = useCallback(
    async (fromBlock?: bigint) => {
      // Old callbacks cannot start a scan for a newly connected wallet.
      if (authorityRef.current !== authority || authority.revoked) return;
      // Locked keys are unlocked by the caller (useStealthClaim) before it scans.
      if (!isCurrentAuthority()) {
        if (authority.keys && !authority.token) {
          const error = "Sign in with the wallet to scan for stealth payments.";
          setState((prev) => (prev.authority === authority ? { ...prev, error } : prev));
        }
        return;
      }
      if (!keys || SCAN_CHAIN_IDS.length === 0) {
        setState((prev) => ({
          ...prev,
          error: "Can't scan for Stealth payments. Try again later.",
        }));
        return;
      }
      if (scanningRef.current === authority) return;

      scanningRef.current = authority;
      setState((prev) => ({ ...prev, isScanning: true, error: null }));
      const scanChain = async (chainId: number): Promise<ChainScanResult> => {
        const publicClient = getPublicClient(config, { chainId });
        if (!publicClient) {
          throw new Error(`No network connection is configured for chain ${chainId}.`);
        }

        // An advertised factory this build does not trust is an attack or an
        // unstaged rotation. No payment derived against it could be claimed
        // here, so ignore it and match against the trusted factories below
        // rather than fail this chain's scan. No advertisement (loading, the
        // fallback, a server that does not list this chain) scans the same
        // trusted set.
        const advertised = stealthFactoryFor(capabilities, chainId);
        const resolvedFactory =
          advertised && isTrustedStealthFactory(advertised, chainId)
            ? (advertised as Hex)
            : undefined;
        if (advertised && !resolvedFactory) {
          console.error("[useStealthScanner] Ignoring untrusted SimpleAccountFactory advertised", {
            advertised,
            chainId,
          });
        }

        // Prefer the solver's per-chain factory for parity, but retain every
        // locally trusted factory so a rotation cannot hide older payments.
        const trustedFactories = (TRUSTED_STEALTH_FACTORIES[chainId] ?? []) as readonly Hex[];
        const factories = resolvedFactory
          ? [
              resolvedFactory,
              ...trustedFactories.filter(
                (factory) => factory.toLowerCase() !== resolvedFactory.toLowerCase(),
              ),
            ]
          : trustedFactories;

        const pageLimit = Math.min(limit, MAX_ANNOUNCEMENT_LIMIT);
        const params = new URLSearchParams({
          chainId: String(chainId),
          limit: String(pageLimit),
        });
        if (fromBlock !== undefined) params.set("fromBlock", fromBlock.toString());

        const res = await apiGet<AnnouncementsResponseBody>(
          `/api/stealth/announcements?${params.toString()}`,
        );
        if (!res.success) throw new Error(res.error);
        if (!isCurrentAuthority()) throw new Error("Stealth scan authority changed");

        if (res.data?.success === false || !Array.isArray(res.data?.announcements)) {
          throw new Error("The Stealth announcement index is unavailable.");
        }
        const { announcements: rows, count } = res.data;
        const announcements = rows.flatMap((row) => {
          const parsed = announcementSchema.safeParse(row);
          return parsed.success ? [parsed.data] : [];
        });
        debugLog(
          "[useStealthScanner] Loaded",
          announcements.length,
          "announcements from index for chain",
          chainId,
        );
        let discovered: StealthPayment[];
        let incomplete: unknown;
        if (rows.length >= pageLimit || count > rows.length || fromBlock !== undefined) {
          incomplete = new Error("The announcement index returned a limited range.");
        }
        try {
          discovered = await scanAnnouncements(
            announcements,
            keys.spendingKey,
            keys.viewingKey,
            publicClient,
            factories,
            chainId,
            // A standard `address(P')` payout is claimed through an EIP-7702
            // delegate. On a chain that lists none (42161 until that is decided
            // and checked on chain) the claim refuses, so the scan does not list
            // money it cannot claim.
            {
              standardPayouts:
                STEALTH_EIP7702_PAYOUT && (TRUSTED_7702_DELEGATES[chainId] ?? []).length > 0,
            },
          );
        } catch (err) {
          if (!(err instanceof StealthScanIncompleteError)) throw err;
          discovered = err.payments;
          incomplete = err;
        }
        debugLog("[useStealthScanner] Discovered", discovered.length, "payments on chain", chainId);

        const payments = discovered.map((payment) => ({ ...payment, chainId }));
        for (const payment of payments) authority.payments.add(payment);
        if (!isCurrentAuthority()) {
          revokeAuthority(authority);
          throw new Error("Stealth scan authority changed");
        }
        return {
          chainId,
          payments,
          maxBlock: announcements.reduce((max, row) => Math.max(max, row.blockNumber), 0),
          incomplete,
        };
      };

      try {
        const results = await Promise.allSettled(SCAN_CHAIN_IDS.map(scanChain));
        if (!isCurrentAuthority()) return;
        const successful = results.filter(
          (result): result is PromiseFulfilledResult<ChainScanResult> =>
            result.status === "fulfilled",
        );
        // A chain that matched some payments but could not check every
        // announcement keeps its payments and still counts as failed.
        const failures: { reason: unknown }[] = [
          ...results.filter(
            (result): result is PromiseRejectedResult => result.status === "rejected",
          ),
          ...successful
            .filter((result) => result.value.incomplete !== undefined)
            .map((result) => ({ reason: result.value.incomplete })),
        ];

        const error =
          failures.length > 0
            ? failures
                .map((failure) =>
                  failure.reason instanceof Error ? failure.reason.message : "Scan failed",
                )
                .join(" ")
            : null;
        const discovered = successful.flatMap((result) => result.value.payments);
        setState((prevState) => {
          if (prevState.authority !== authority || authority.revoked) return prevState;
          const paymentId = (payment: ChainStealthPayment) =>
            `${payment.chainId}:${payment.announcement.txHash}:${payment.announcement.logIndex}`;
          const previous = new Map(
            prevState.payments.map((payment) => [paymentId(payment), payment]),
          );
          const latest =
            fromBlock === undefined ? new Map<string, ChainStealthPayment>() : previous;
          for (const payment of discovered) {
            const id = paymentId(payment);
            const prior = latest.get(id) ?? previous.get(id);
            if (
              prior &&
              prior.amount === payment.amount &&
              prior.tokenAddress === payment.tokenAddress
            ) {
              latest.set(id, prior);
              authority.payments.delete(payment);
              payment.stealthPrivKey?.fill(0);
            } else {
              latest.set(id, payment);
            }
          }
          const maxBlock = successful
            .filter((result) => result.value.incomplete === undefined)
            .reduce((max, result) => Math.max(max, result.value.maxBlock), 0);
          return {
            ...prevState,
            payments: [...latest.values()],
            error,
            lastScannedBlock: maxBlock > 0 ? BigInt(maxBlock) : prevState.lastScannedBlock,
            // Partial completion cannot assert an empty inbox.
            hasScanned: failures.length === 0 && successful.length === SCAN_CHAIN_IDS.length,
          };
        });
      } finally {
        if (isCurrentAuthority()) {
          setState((prev) =>
            prev.authority === authority ? { ...prev, isScanning: false } : prev,
          );
          if (scanningRef.current === authority) scanningRef.current = null;
        }
      }
    },
    [authority, capabilities, config, isCurrentAuthority, keys, limit],
  );

  const clearPayments = useCallback(() => {
    if (authorityRef.current !== authority) return;
    revokeAuthority(authority);
    setState((prev) => ({
      ...prev,
      payments: [],
      isScanning: false,
      hasScanned: false,
      lastScannedBlock: null,
      error: null,
    }));
  }, [authority]);

  useEffect(() => {
    if (autoScan && keys && address && token && scanningRef.current !== authority) {
      void scan();
    }
  }, [autoScan, keys, address, token, authority, scan]);

  return {
    payments: state.authority === authority ? state.payments : [],
    isScanning: state.authority === authority && state.isScanning,
    lastScannedBlock: state.authority === authority ? state.lastScannedBlock : null,
    hasScanned: state.authority === authority && state.hasScanned,
    error: state.authority === authority ? state.error : null,
    scan,
    clearPayments,
    authority,
    isPaymentAuthorized,
  };
}
