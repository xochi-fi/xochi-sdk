/**
 * useStealthScanner Hook
 *
 * Finds incoming ERC-5564 stealth payments by reading the worker's per-chain
 * announcement index, then matching view tags and the announced address locally:
 * the stealth EOA itself (standard payments) first, then the counterfactual
 * SimpleAccount it owns (legacy Xochi payments). Both matchers stay for good (SPEC
 * §2.4). Every locally trusted settlement chain is scanned: solver narrowing stops new
 * quotes, but cannot make an existing payout disappear.
 *
 * Two more lists ride on the same scan (item 416 stage 0):
 * - `held`: funds a private-default claim moved to a restealth `P''` of the user's own
 *   keys. Nothing announces those, so they are recomputed (`../lib/restealth.ts`).
 * - `arriving`: payments announced but not final yet (announce v1 on 42161 waits for
 *   L1 finality). A scan must match and verify the payment before it can be used.
 */

import { useState, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useAccount, useConfig } from "wagmi";
import { getAccount, getPublicClient, watchAccount } from "wagmi/actions";
import { sha256, stringToBytes, type Hex } from "viem";
import { z } from "zod";
import {
  stealthFactoryFor,
  type StealthAnnouncement,
  type StealthPayment,
  type StealthKeys,
} from "@xochi/signer";
import {
  isTrustedStealthFactory,
  MAX_ANNOUNCEMENT_LIMIT,
  TRUSTED_7702_DELEGATES,
  TRUSTED_STEALTH_FACTORIES,
  trustedStealthChains,
} from "@xochi/client";
import {
  scanAnnouncements,
  StealthScanIncompleteError,
  type MatchedSource,
  type ScannedStealthPayment,
} from "../lib/stealth.js";
import { readStealthHistory, type StealthHistoryRange } from "../lib/stealthHistory.js";
import {
  announcementMarkId,
  clearStealthSettled,
  readStealthSettled,
  settledScheme,
} from "../lib/stealthSettled.js";
import { scanRestealth, type HeldPayment } from "../lib/restealth.js";
import { apiGet } from "../lib/api.js";
import { debugLog } from "../lib/debug.js";
import {
  getWalletToken,
  hasWalletSession,
  getWalletSessionGeneration,
  subscribeWalletSession,
} from "../lib/walletSession.js";
import {
  eventId,
  reconcileArrivals,
  type Arrival,
  type ChainCheck,
} from "../lib/stealthArrival.js";
import { useCapabilities } from "./useCapabilities.js";

const DEFAULT_SCAN_LIMIT = 500;
/** Chains with a trusted factory: their legacy payouts exist, so a scan must reach them. */
const FACTORY_CHAIN_IDS = trustedStealthChains();
/** Chains with only a pinned delegate (84532): scanned when this build has an RPC for them. */
const DELEGATE_ONLY_CHAIN_IDS = trustedStealthChains(TRUSTED_7702_DELEGATES).filter(
  (chainId) => !FACTORY_CHAIN_IDS.includes(chainId),
);

export type { HeldPayment };

export type ArrivingPayment = Omit<Arrival, "status"> & {
  status: Exclude<Arrival["status"], "matched"> | "ready";
};

/** A matched payment and the chain whose claim operation must sweep it. */
export interface ChainStealthPayment extends ScannedStealthPayment {
  chainId: number;
}

/** Local eligibility is only a prerequisite. The sponsor may still refuse preparation. */
export function hasStealthSponsorPath(payment: ChainStealthPayment): boolean {
  return (
    payment.accountScheme !== "eip7702" ||
    (TRUSTED_7702_DELEGATES[payment.chainId] ?? []).length > 0
  );
}

interface AnnouncementsResponseBody {
  success: boolean;
  announcements: unknown[];
  count: number;
}

const addressPattern = /^0x[0-9a-f]{40}$/iu;
const bytesPattern = /^0x(?:[0-9a-f]{2})*$/iu;
const transactionSchema = z.object({
  txHash: z.string().regex(/^0x[0-9a-f]{64}$/iu),
});
const eventSchema = transactionSchema.extend({
  logIndex: z.int().nonnegative(),
});
const announcementSchema = eventSchema.extend({
  chainId: z.int().positive().optional(),
  schemeId: z.int().nonnegative(),
  stealthAddress: z.string().regex(addressPattern),
  caller: z.string().regex(addressPattern),
  ephemeralPubKey: z.string().regex(bytesPattern),
  metadata: z.string().regex(bytesPattern),
  blockNumber: z.int().nonnegative(),
  /** Announce v1 row not final yet (`includePending=1`); absent on an older worker. */
  pending: z.boolean().optional(),
});

export interface UseStealthScannerParams {
  /** Stealth keys for scanning (from useStealth) */
  keys: StealthKeys | null;
  /** Live key getter: lets a key lock revoke work before the next render. */
  getKeys?: () => StealthKeys | null;
  historicalKeys?: StealthKeys | null;
  requireIndexedFinality?: boolean;
  getHistoricalKeys?: () => StealthKeys | null;
  /** Whether to auto-scan on mount */
  autoScan?: boolean;
  /** Max announcements to request per chain (default 500). */
  limit?: number;
}

export interface UseStealthScannerReturn {
  /** Discovered stealth payments, tagged with their settlement chain */
  payments: ChainStealthPayment[];
  /** Funds at the user's own restealth destinations (private-default claims). */
  held: HeldPayment[];
  /** Own restealth addresses that have sent an op, empty or not (`scanRestealth`). */
  moved: HeldPayment[];
  /** Read-only rows, including unresolved checks after an earlier match. */
  arriving: ArrivingPayment[];
  arrivalChecks: ReadonlyMap<string, Arrival>;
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
  scanHistory: (range: StealthHistoryRange) => Promise<void>;
  /** Clear discovered payments */
  clearPayments: () => void;
  /** In-memory scope. Account and session changes can revoke it before the next render. */
  authority: ScanLifetime;
  /** Check a late result without retaining its payment and spending key. */
  isCurrentAuthority: () => boolean;
  /** Mark ids whose transaction had exactly one announcement in a complete scan. */
  soleAnnouncements: ReadonlySet<string>;
  /** Rejects payments not discovered by this scanner's current unlocked scope. */
  isPaymentAuthorized: (payment: ChainStealthPayment) => boolean;
  getPaymentKeys: (payment: ChainStealthPayment) => StealthKeys | null;
  /** The keys that found this held row, while this scanner's scope is current. */
  getHeldKeys: (row: HeldPayment) => StealthKeys | null;
}

interface ChainScanResult extends ChainCheck {
  payments: ChainStealthPayment[];
  held: HeldPayment[];
  /** Own restealth addresses that have sent an op, empty or not (`scanRestealth`). */
  moved: HeldPayment[];
  maxBlock: number;
}

export type ScanLifetime = Readonly<Pick<ScanAuthority, "revoked">>;

interface ScanAuthority {
  address: string | undefined;
  connectorUid: string | undefined;
  keys: StealthKeys | null;
  historicalKeys: StealthKeys | null;
  requireIndexedFinality: boolean;
  historical: Set<string>;
  /** Session-only digests. A sibling or discarded row permanently rules out a sole match. */
  fills: Map<Hex, { logIndex: number; verifiedMark?: string } | "ambiguous">;
  owners: WeakMap<ChainStealthPayment, StealthKeys>;
  heldOwners: WeakMap<HeldPayment, StealthKeys>;
  token: string | null;
  sessionGeneration: number;
  revoked: boolean;
  payments: Set<ChainStealthPayment>;
}

function revokeAuthority(authority: ScanAuthority): void {
  authority.revoked = true;
  for (const payment of authority.payments) payment.stealthPrivKey?.fill(0);
  authority.payments.clear();
  authority.historical.clear();
  authority.fills.clear();
}

const fillTransaction = (chainId: number, tx: string) =>
  sha256(stringToBytes(`${chainId}:${tx.toLowerCase()}`));

// A swap has no log index. Check every accepted row, including pending, settled
// and empty siblings. Rejected rows can only disqualify a match during parsing.
function recordFillEvidence(
  authority: ScanAuthority,
  chainId: number,
  rows: readonly StealthAnnouncement[],
  matched: ReadonlySet<StealthAnnouncement>,
  payments: readonly ChainStealthPayment[],
  complete: boolean,
): void {
  for (const row of matched) {
    const tx = fillTransaction(chainId, row.txHash);
    if (!authority.fills.has(tx)) authority.fills.set(tx, { logIndex: row.logIndex });
  }
  for (const row of rows) {
    const tx = fillTransaction(chainId, row.txHash);
    const prior = authority.fills.get(tx);
    if (!prior || prior === "ambiguous") continue;
    if (prior.logIndex !== row.logIndex) authority.fills.set(tx, "ambiguous");
    else if (!complete) authority.fills.set(tx, { logIndex: row.logIndex });
  }
  if (!complete) return;
  for (const payment of payments) {
    const { announcement, accountScheme } = payment;
    const owner = authority.owners.get(payment);
    const tx = fillTransaction(chainId, announcement.txHash);
    const prior = authority.fills.get(tx);
    if (!prior || prior === "ambiguous" || !owner || !accountScheme) continue;
    authority.fills.set(tx, {
      logIndex: announcement.logIndex,
      verifiedMark: announcementMarkId(owner.viewingKey, chainId, announcement, accountScheme),
    });
  }
}

export function useStealthScanner({
  keys,
  getKeys,
  historicalKeys = null,
  requireIndexedFinality = false,
  getHistoricalKeys,
  autoScan = false,
  limit = DEFAULT_SCAN_LIMIT,
}: UseStealthScannerParams): UseStealthScannerReturn {
  const { address, connector } = useAccount();
  const config = useConfig();
  const { capabilities } = useCapabilities();
  const scanChainIds = useMemo(
    () =>
      [
        ...FACTORY_CHAIN_IDS,
        ...DELEGATE_ONLY_CHAIN_IDS.filter((id) => config.chains.some((c) => c.id === id)),
      ].sort((a, b) => a - b),
    [config],
  );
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
    authorityRef.current.historicalKeys !== historicalKeys ||
    authorityRef.current.requireIndexedFinality !== requireIndexedFinality ||
    authorityRef.current.token !== token ||
    authorityRef.current.sessionGeneration !== sessionGeneration
  ) {
    if (authorityRef.current) revokeAuthority(authorityRef.current);
    authorityRef.current = {
      address: address?.toLowerCase(),
      connectorUid: connector?.uid,
      keys,
      historicalKeys,
      requireIndexedFinality,
      historical: new Set(),
      fills: new Map(),
      owners: new WeakMap(),
      heldOwners: new WeakMap(),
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
    held: [] as HeldPayment[],
    moved: [] as HeldPayment[],
    arrivalChecks: new Map<string, Arrival>(),
    isScanning: false,
    lastScannedBlock: null as bigint | null,
    hasScanned: false,
    error: null as string | null,
  });
  if (state.authority !== authority) {
    setState({
      authority,
      payments: [],
      held: [],
      moved: [],
      arrivalChecks: new Map(),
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
      (!getKeys || getKeys() === authority.keys) &&
      (!getHistoricalKeys || getHistoricalKeys() === authority.historicalKeys);
    if (!current) revokeAuthority(authority);
    return current && !!(authority.keys || authority.historicalKeys) && !!authority.token;
  }, [authority, config, getKeys, getHistoricalKeys]);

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

  const getPaymentKeys = useCallback(
    (payment: ChainStealthPayment) =>
      isPaymentAuthorized(payment) ? (authority.owners.get(payment) ?? null) : null,
    [authority, isPaymentAuthorized],
  );

  const getHeldKeys = useCallback(
    (row: HeldPayment) => (isCurrentAuthority() ? (authority.heldOwners.get(row) ?? null) : null),
    [authority, isCurrentAuthority],
  );

  const scan = useCallback(
    async (fromBlock?: bigint, history?: StealthHistoryRange) => {
      // Old callbacks cannot start a scan for a newly connected wallet.
      if (authorityRef.current !== authority || authority.revoked) return;
      // Locked keys are unlocked by the caller (useStealthClaim) before it scans.
      if (!isCurrentAuthority()) {
        if ((authority.keys || authority.historicalKeys) && !authority.token) {
          const error = "Sign in with the wallet to scan for stealth payments.";
          setState((prev) => (prev.authority === authority ? { ...prev, error } : prev));
        }
        return;
      }
      const identities = [keys, historicalKeys].filter(
        (candidate): candidate is StealthKeys => candidate !== null,
      );
      if (
        identities.length === 2 &&
        identities[0]!.spendingPubKey === identities[1]!.spendingPubKey &&
        identities[0]!.viewingPubKey === identities[1]!.viewingPubKey
      ) {
        identities.pop();
      }
      const chains = history
        ? scanChainIds.filter((chain) => chain === history.chainId)
        : scanChainIds;
      if (!identities.length || chains.length === 0) {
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

        let announcements: StealthAnnouncement[];
        let pendingRows: StealthAnnouncement[] = [];
        const confirmed = new Set<string>();
        let incomplete: unknown;
        let checkedAt: number;
        if (history) {
          announcements = await readStealthHistory(publicClient, history);
          checkedAt = Date.now();
        } else {
          const pageLimit = Math.min(limit, MAX_ANNOUNCEMENT_LIMIT);
          const params = new URLSearchParams({
            chainId: String(chainId),
            limit: String(pageLimit),
            includePending: "1",
          });
          if (fromBlock !== undefined) params.set("fromBlock", fromBlock.toString());

          const res = await apiGet<AnnouncementsResponseBody>(
            `/api/stealth/announcements?${params.toString()}`,
            { cache: "no-store" },
          );
          if (!res.success) throw new Error(res.error);
          if (!isCurrentAuthority()) throw new Error("Stealth scan authority changed");

          if (
            (res.data?.success !== undefined && res.data.success !== true) ||
            !Array.isArray(res.data?.announcements)
          ) {
            throw new Error("The Stealth announcement index is unavailable.");
          }
          checkedAt = Date.now();
          const { announcements: rows, count } = res.data;
          const seen = new Set<string>();
          // Never let response order settle conflicting versions of the same log,
          // even if one version has an invalid payload.
          const duplicates = new Set<string>();
          // A discarded sibling can precede our first local match or arrive after a
          // receipt. Remember only negative evidence under the requested chain.
          const disqualify = (txHash: string) => {
            authority.fills.set(fillTransaction(chainId, txHash), "ambiguous");
          };
          const candidates = rows.flatMap((row) => {
            const parsed = announcementSchema.safeParse(row);
            const event = parsed.success ? parsed : eventSchema.safeParse(row);
            if (!event.success) {
              const tx = transactionSchema.safeParse(row);
              if (tx.success) disqualify(tx.data.txHash);
              return [];
            }
            const id = eventId(chainId, event.data);
            if (seen.has(id)) duplicates.add(id);
            seen.add(id);
            if (
              duplicates.has(id) ||
              !parsed.success ||
              (parsed.data.chainId !== undefined && parsed.data.chainId !== chainId) ||
              (parsed.data.schemeId === 1 &&
                (!/^0x0[23][0-9a-f]{64}$/iu.test(parsed.data.ephemeralPubKey) ||
                  parsed.data.metadata.length < 4))
            ) {
              disqualify(event.data.txHash);
              return [];
            }
            return [parsed.data];
          });
          const parsedRows = candidates.filter((row) => !duplicates.has(eventId(chainId, row)));
          if (
            parsedRows.length !== rows.length ||
            !Number.isSafeInteger(count) ||
            count < rows.length
          ) {
            incomplete = new Error(
              "The Stealth announcement index returned malformed or duplicate data.",
            );
          }
          if (requireIndexedFinality && parsedRows.some((row) => row.pending === undefined)) {
            incomplete ??= new Error("The Stealth announcement index did not confirm finality.");
          }
          announcements = parsedRows.filter(
            (row) =>
              row.pending === false || (!requireIndexedFinality && row.pending === undefined),
          );
          for (const row of parsedRows) {
            if (row.pending === false) confirmed.add(eventId(chainId, row));
            if (requireIndexedFinality && row.pending === undefined) disqualify(row.txHash);
          }
          pendingRows = parsedRows.filter((row) => row.pending === true);
          debugLog(
            "[useStealthScanner] Loaded",
            announcements.length,
            "announcements from index for chain",
            chainId,
          );
          if (rows.length >= pageLimit || count > rows.length || fromBlock !== undefined) {
            incomplete ??= new Error("The announcement index returned a limited range.");
          }
        }
        const matchedAnnouncements = new Set<StealthAnnouncement>();
        const payments: ChainStealthPayment[] = [];
        const held: HeldPayment[] = [];
        const moved: HeldPayment[] = [];
        const arriving: Arrival[] = [];
        // Finality may have arrived while fetching this page. History ignores marks.
        const settled = readStealthSettled();
        const empty = new Set<string>();
        const disproved: Hex[] = [];
        for (const identity of identities) {
          if (!isCurrentAuthority()) throw new Error("Stealth scan authority changed");
          const sources: MatchedSource[] = [];
          let discovered: ScannedStealthPayment[];
          try {
            discovered = await scanAnnouncements(
              announcements,
              identity.spendingKey,
              identity.viewingKey,
              publicClient,
              factories,
              chainId,
              {
                standardPayouts: true,
                sources,
                onEmpty: (row) => empty.add(eventId(chainId, row)),
                matchedAnnouncements,
                settled,
                ignoreSettled: history !== undefined,
                disproved,
                isCurrent: isCurrentAuthority,
              },
            );
          } catch (err) {
            if (!(err instanceof StealthScanIncompleteError)) throw err;
            discovered = err.payments;
            incomplete = err;
          }
          clearStealthSettled(disproved.splice(0));

          for (const discoveredPayment of discovered) {
            const payment = { ...discoveredPayment, chainId };
            authority.payments.add(payment);
            authority.owners.set(payment, identity);
            payments.push(payment);
          }
          if (!isCurrentAuthority()) throw new Error("Stealth scan authority changed");

          // Funds a private-default claim parked at the user's own `P''`. An unread
          // hop cannot be reported as empty.
          const walked: HeldPayment[] = [];
          try {
            for (const row of await scanRestealth(
              sources,
              identity,
              publicClient,
              chainId,
              walked,
            )) {
              authority.heldOwners.set(row, identity);
              held.push(row);
            }
          } catch (err) {
            incomplete ??=
              err instanceof Error ? err : new Error("Some balances could not be checked.");
          }
          for (const row of walked) {
            authority.heldOwners.set(row, identity);
            moved.push(row);
          }

          // Announced, not final yet: listed as arriving. Keys are dropped at once.
          if (pendingRows.length > 0) {
            let pendingMatches: StealthPayment[];
            try {
              pendingMatches = await scanAnnouncements(
                pendingRows,
                identity.spendingKey,
                identity.viewingKey,
                publicClient,
                factories,
                chainId,
                { standardPayouts: true, matchedAnnouncements },
              );
            } catch (err) {
              pendingMatches = err instanceof StealthScanIncompleteError ? err.payments : [];
              incomplete ??= err;
            }
            for (const payment of pendingMatches) {
              payment.stealthPrivKey.fill(0);
              arriving.push({
                id: eventId(chainId, payment.announcement),
                status: "waiting",
                chainId,
                token: payment.tokenAddress,
                amount: payment.amount,
              });
            }
          }
        }
        debugLog("[useStealthScanner] Discovered", payments.length, "payments on chain", chainId);
        if (!isCurrentAuthority()) {
          revokeAuthority(authority);
          throw new Error("Stealth scan authority changed");
        }
        recordFillEvidence(
          authority,
          chainId,
          [...announcements, ...pendingRows],
          matchedAnnouncements,
          payments,
          incomplete === undefined,
        );
        return {
          chainId,
          payments,
          held,
          moved,
          arriving,
          confirmed,
          empty,
          matched: new Set(
            payments
              .filter((payment) => payment.amount !== undefined && BigInt(payment.amount) > 0n)
              .map((payment) => eventId(chainId, payment.announcement)),
          ),
          checkedAt,
          maxBlock: announcements.reduce((max, row) => Math.max(max, row.blockNumber), 0),
          incomplete,
        };
      };

      try {
        const results = await Promise.allSettled(chains.map(scanChain));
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
        // A final mark also covers logs outside a truncated page or on a failed chain.
        // Snapshot marks outside React's updater, after the network requests finish.
        const finalMarks = readStealthSettled();
        const isSettled = ({ id, chainId }: Arrival) => {
          if (!finalMarks.size) return false;
          const [, txHash, index] = id.split(":");
          const event = { txHash, logIndex: Number(index) };
          return identities.some(
            ({ viewingKey }) => settledScheme(finalMarks, viewingKey, chainId, event) !== null,
          );
        };
        setState((prevState) => {
          if (prevState.authority !== authority || authority.revoked) return prevState;
          const paymentId = (payment: ChainStealthPayment) =>
            eventId(payment.chainId, payment.announcement);
          const arrivalChecks =
            history || fromBlock !== undefined
              ? new Map(prevState.arrivalChecks)
              : reconcileArrivals(
                  prevState.arrivalChecks,
                  successful.map(({ value }) => value),
                  isSettled,
                );
          const pendingIds = new Set(
            successful.flatMap(({ value }) => value.arriving.map((row) => row.id)),
          );
          const previous = new Map(
            prevState.payments.map((payment) => [paymentId(payment), payment]),
          );
          const latest = new Map(
            [...previous].filter(([id, payment]) => {
              if (history) {
                return (
                  failures.length > 0 ||
                  payment.chainId !== history.chainId ||
                  BigInt(payment.announcement.blockNumber) < history.fromBlock ||
                  BigInt(payment.announcement.blockNumber) > history.toBlock
                );
              }
              // A new pending observation overrides even a cached history payment.
              if (pendingIds.has(id)) return false;
              // Re-add tracked payments only from this scan's explicit confirmations.
              // A failed or truncated scan keeps the retry row, never an old action.
              if (prevState.arrivalChecks.has(id) && fromBlock === undefined) return false;
              return fromBlock !== undefined || failures.length > 0 || authority.historical.has(id);
            }),
          );
          if (history && failures.length === 0) {
            for (const id of previous.keys()) if (!latest.has(id)) authority.historical.delete(id);
          }
          for (const payment of discovered) {
            const id = paymentId(payment);
            if (history) {
              // History independently proves finality via the chain's finalized
              // block. Retire only this event's index label, never date other rows.
              authority.historical.add(id);
              arrivalChecks.delete(id);
            }
            // Once the index has marked an event pending, a legacy response
            // without a finality flag cannot make it actionable.
            if (
              !history &&
              prevState.arrivalChecks.has(id) &&
              !successful.some(({ value }) => value.confirmed.has(id))
            ) {
              authority.payments.delete(payment);
              payment.stealthPrivKey.fill(0);
              continue;
            }
            const prior = latest.get(id) ?? previous.get(id);
            if (
              prior &&
              authority.owners.get(prior) === authority.owners.get(payment) &&
              prior.amount === payment.amount &&
              prior.serviceClaimed === payment.serviceClaimed &&
              prior.tokenAddress === payment.tokenAddress
            ) {
              latest.set(id, prior);
              authority.payments.delete(payment);
              payment.stealthPrivKey?.fill(0);
            } else {
              latest.set(id, payment);
            }
          }
          for (const [id, prior] of previous) {
            if (latest.get(id) !== prior) {
              authority.payments.delete(prior);
              prior.stealthPrivKey.fill(0);
            }
          }
          const maxBlock = successful
            .filter((result) => result.value.incomplete === undefined)
            .reduce((max, result) => Math.max(max, result.value.maxBlock), 0);
          return {
            ...prevState,
            payments: [...latest.values()],
            held: successful.flatMap((result) => result.value.held),
            moved: successful.flatMap((result) => result.value.moved),
            arrivalChecks,
            error,
            lastScannedBlock: maxBlock > 0 ? BigInt(maxBlock) : prevState.lastScannedBlock,
            // Partial completion cannot assert an empty inbox.
            hasScanned: !history && failures.length === 0 && successful.length === chains.length,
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
    [
      authority,
      capabilities,
      config,
      historicalKeys,
      isCurrentAuthority,
      keys,
      limit,
      requireIndexedFinality,
      scanChainIds,
    ],
  );

  const scanHistory = useCallback((range: StealthHistoryRange) => scan(undefined, range), [scan]);

  const clearPayments = useCallback(() => {
    if (authorityRef.current !== authority) return;
    revokeAuthority(authority);
    setState((prev) => ({
      ...prev,
      payments: [],
      held: [],
      moved: [],
      arrivalChecks: new Map(),
      isScanning: false,
      hasScanned: false,
      lastScannedBlock: null,
      error: null,
    }));
  }, [authority]);

  useEffect(() => {
    if (
      autoScan &&
      (keys || historicalKeys) &&
      address &&
      token &&
      scanningRef.current !== authority
    ) {
      void scan();
    }
  }, [autoScan, keys, historicalKeys, address, token, authority, scan]);

  const arrivalChecks =
    state.authority === authority ? state.arrivalChecks : new Map<string, Arrival>();
  const listed = new Set(
    state.payments.map((payment) => eventId(payment.chainId, payment.announcement)),
  );
  return {
    payments: state.authority === authority ? state.payments : [],
    held: state.authority === authority ? state.held : [],
    moved: state.authority === authority ? state.moved : [],
    arrivalChecks,
    arriving: [...arrivalChecks.values()].flatMap((row): ArrivingPayment[] =>
      listed.has(row.id) || row.status === "matched" ? [] : [{ ...row, status: row.status }],
    ),
    isScanning: state.authority === authority && state.isScanning,
    lastScannedBlock: state.authority === authority ? state.lastScannedBlock : null,
    hasScanned: state.authority === authority && state.hasScanned,
    error: state.authority === authority ? state.error : null,
    scan,
    scanHistory,
    clearPayments,
    authority,
    isCurrentAuthority,
    soleAnnouncements: new Set(
      Array.from(authority.fills.values()).flatMap((fill) =>
        fill !== "ambiguous" && fill.verifiedMark ? [fill.verifiedMark] : [],
      ),
    ),
    isPaymentAuthorized,
    getPaymentKeys,
    getHeldKeys,
  };
}
