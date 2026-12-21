/**
 * useStealth Hook
 *
 * React hook for stealth address key management.
 * Derives stealth keys from wallet signature and manages meta-address registration.
 *
 * SHARED, NOT PER-CALLER. The state lives in one `StealthProvider` and every
 * `useStealth()` reads that same instance. This is load-bearing, not tidiness:
 * the send side (`useSwapPanel`) and the receive side (`useStealthClaim`) both
 * consume it, and when they each owned private `useState` the derived secret
 * keys were invisible across the split.
 *
 * The cost was the whole of xochi#352: selecting Stealth derived keys on the
 * swap-panel instance, so on the receive instance `keysReady` stayed false (the
 * post-settle auto-scan silently no-opped) and `isInitialized` stayed false (the
 * Stealth Payments panel was not rendered at all). A user finished a stealth
 * swap, got scrolled to a panel offering to "Setup" the stealth they had just
 * set up, and was never shown the payment waiting for them. Every claim-clarity
 * fix in #357 was gated behind one of those two flags, so none of them could run.
 *
 * `useStealth` therefore throws outside a provider rather than falling back to a
 * local instance: a silent fallback would restore exactly that failure, and it
 * fails invisibly.
 *
 * Secret keys live only in memory, scoped to the wallet (address + connector):
 * a network switch keeps them; an address or connector change, any status
 * change, a reset or unmount zeroes them. Only the PUBLIC meta-address, which
 * names a chain, is cached to localStorage per `address:chainId`.
 */

import { refusesStealth } from "../wagmi.js";
import {
  useState,
  useCallback,
  useMemo,
  useEffect,
  useRef,
  createContext,
  useContext,
} from "react";
import type { ReactNode } from "react";
import { useAccount, useConfig, useChainId, usePublicClient } from "wagmi";
import { getAccount, signMessage, watchAccount } from "wagmi/actions";
import { recoverMessageAddress } from "viem";
import { isUserRejection, WALLET_DECLINED } from "../lib/signFailure.js";
import {
  deriveStealthKeys,
  computeMetaAddressFromKeys,
  encodeMetaAddress,
  isCompromisedStealthSpendingPubKey,
  ERC6538_REGISTRY,
  STEALTH_DERIVE_MESSAGE,
  STEALTH_SCHEME_ID,
  STEALTH_SIGNER_UNSUPPORTED,
  type StealthKeys,
} from "@xochi/signer";
import { debugLog } from "../lib/debug.js";
import { STEALTH_IDENTITY_V2_LIVE, STEALTH_IDENTITY_RECOVERY_LIVE } from "../config.js";
import {
  StealthIdentityFlowError,
  createStealthIdentity,
  readStealthIdentitySnapshot,
  STEALTH_IDENTITY_STORAGE_PREFIX,
  recoverStealthIdentity,
  stealthSetupPath,
  unlockStealthIdentity,
  type StealthBackupHandoff,
} from "../lib/stealthIdentity.js";
import { STEALTH_IDENTITY_COPY } from "../lib/stealthIdentityCopy.js";
import { browserStealthEnrollmentBlocker } from "../lib/stealthIdentityPlatform.js";
import type { StealthMetaAddress, ChainId } from "@xochi/client";
import { STORAGE_KEYS } from "../constants.js";

/** Said when a wallet's key signature does not recover to its own address. */
const OWN_KEY_REQUIRED =
  "Stealth needs a wallet that signs with its own key; this wallet's signature does not match its address.";
/** The only Error texts setup shows as they are: the widget's and the signer's own reasons. */
const SHOWN_SETUP_ERRORS: ReadonlySet<string> = new Set([
  OWN_KEY_REQUIRED,
  STEALTH_SIGNER_UNSUPPORTED,
]);

// ============================================================
// Constants
// ============================================================

// The key namespace itself, not merely prompt copy: see STEALTH_DERIVE_MESSAGE.
// Imported rather than declared so scripts and the app can never drift (#471).
const STEALTH_SIGN_MESSAGE = STEALTH_DERIVE_MESSAGE;

// A wallet signature prompt that never resolves (a mobile deep-link that failed to
// deliver the request, e.g. DuckDuckGo breaking the WalletConnect relay) must not
// hang the stealth setup forever. Time it out so the caller gets a clear failure
// + a browser hint instead of a stuck spinner.
const STEALTH_SIGN_TIMEOUT_MS = 90_000;

const STORAGE_KEY_PREFIX = STORAGE_KEYS.stealthPrefix;

// ============================================================
// Types
// ============================================================

/** Never set up on this device, set up but locked (not in memory), or unlocked. */
export type StealthKeyStatus = "none" | "locked" | "unlocked";

export interface UseStealthReturn {
  /** Stealth meta-address (public keys for receiving) */
  metaAddress: StealthMetaAddress | null;
  /** Encoded meta-address string (st:eth:0x...) */
  encodedMetaAddress: string | null;
  /** Whether a meta-address is known for this wallet on this chain (keys may still be locked) */
  isInitialized: boolean;
  /**
   * Whether the secret keys are in memory (getKeys() !== null). They are scoped
   * to the wallet (address + connector), survive a network switch, and are
   * never stored: a reload, a different address or connector, a reconnect or a
   * disconnect locks them until the user signs again.
   */
  keysReady: boolean;
  /**
   * Where this wallet's keys stand: never set up on this device, set up but
   * locked (not in memory), or unlocked. "Set up" is any chain's cached
   * meta-address, so a network switch does not turn locked keys into "none".
   */
  keyStatus: StealthKeyStatus;
  /** Whether this wallet's meta-address is the registry entry on the connected chain. */
  isRegistered: boolean;
  /** A key derivation (wallet signature) is in progress. */
  isLoading: boolean;
  /** An on-chain meta-address registration is in progress. */
  isRegistering: boolean;
  /** Error message if any */
  error: string | null;
  /**
   * Derive the keys from a wallet signature. Single-flight: a call while one is
   * pending for the same wallet joins it instead of prompting again.
   */
  initializeKeys: () => Promise<boolean>;
  /** Register meta-address on ERC-6538 */
  getLegacyPublicationAddress: () => string | null;
  identityStorageUnknown: boolean;
  /** Get stealth keys (call initializeKeys first) */
  getKeys: () => StealthKeys | null;
  /** A legacy identity unlocked explicitly for historical scans and claims. */
  getHistoricalKeys: () => StealthKeys | null;
  unlockHistoricalIdentity: () => Promise<boolean>;
  /** True while existing v2 keys may be read but must not be offered for new payments. */
  identityReadOnly: boolean;
  /**
   * Which identity the unlocked keys are: 2 (random seed under a passkey) or 1 (legacy wallet
   * signature); null while locked.
   */
  identityVersion: 1 | 2 | null;
  /**
   * `stealthIdentityV2Live` only: this wallet has no Stealth identity on this device, so
   * `initializeKeys` asked for nothing and `createIdentity` must run first.
   */
  identitySetupRequired: boolean;
  /** Enrolls initial v2 keys after the caller confirms that the backup and code are saved. */
  createIdentity: (
    confirmBackupSaved: (handoff: StealthBackupHandoff, signal?: AbortSignal) => Promise<boolean>,
  ) => Promise<boolean>;
  recoverIdentity: (
    backup: string,
    recoveryCode: string,
    confirmIdentity: (metaAddress: string, signal?: AbortSignal) => Promise<boolean>,
    confirmBackupSaved: (handoff: StealthBackupHandoff, signal?: AbortSignal) => Promise<boolean>,
  ) => Promise<boolean>;
  hasV2Identity: boolean;
  /** Reset all state */
  reset: () => void;
}

// ============================================================
// Local Storage Helpers
// ============================================================

function getStorageKey(address: string, chainId: number): string {
  return `${STORAGE_KEY_PREFIX}${address.toLowerCase()}:${chainId}`;
}

/** The key lifetime: one address on one connector, on any chain. */
function walletScopeOf(account: { address?: string; connector?: { uid: string } }): string | null {
  return account.address
    ? `${account.address.toLowerCase()}:${account.connector?.uid ?? ""}`
    : null;
}

function loadCachedMetaAddress(address: string, chainId: number): StealthMetaAddress | null {
  try {
    const key = getStorageKey(address, chainId);
    const cached = localStorage.getItem(key);
    if (!cached) return null;
    const meta = JSON.parse(cached) as Partial<StealthMetaAddress> | null;
    const compressed = /^0x0[23][a-f0-9]{64}$/iu;
    if (
      meta?.chainId !== chainId ||
      typeof meta.spendingPubKey !== "string" ||
      !compressed.test(meta.spendingPubKey) ||
      typeof meta.viewingPubKey !== "string" ||
      !compressed.test(meta.viewingPubKey)
    )
      return null;
    return meta as StealthMetaAddress;
  } catch {
    return null;
  }
}

function saveCachedMetaAddress(
  address: string,
  chainId: number,
  metaAddress: StealthMetaAddress,
): void {
  try {
    const key = getStorageKey(address, chainId);
    localStorage.setItem(key, JSON.stringify(metaAddress));
  } catch {
    // Ignore storage errors
  }
}

function clearCachedMetaAddress(address: string, chainId: number): void {
  try {
    const key = getStorageKey(address, chainId);
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

/** Whether this device holds a usable meta-address for `address` on any chain. */
function hasCachedMetaAddress(address: string): boolean {
  try {
    const prefix = `${STORAGE_KEY_PREFIX}${address.toLowerCase()}:`;
    return Object.keys(localStorage).some((key) => {
      if (!key.startsWith(prefix)) return false;
      const cached = loadCachedMetaAddress(address, Number(key.slice(prefix.length)));
      return cached !== null && !isCompromisedStealthSpendingPubKey(cached.spendingPubKey);
    });
  } catch {
    return false;
  }
}

/** ERC-6538 entry bytes for a meta-address: spending then viewing key, lowercase. */
function registryBytes({ spendingPubKey, viewingPubKey }: StealthMetaAddress): `0x${string}` {
  const strip = (key: string) => (key.startsWith("0x") ? key.slice(2) : key);
  return `0x${strip(spendingPubKey)}${strip(viewingPubKey)}`.toLowerCase() as `0x${string}`;
}

// ============================================================
// Hook Implementation
// ============================================================

function useStealthState(): UseStealthReturn {
  const { address, connector } = useAccount();
  const stealthRefused = refusesStealth(connector);
  const config = useConfig();
  const chainId = useChainId() as ChainId;
  const publicClient = usePublicClient();
  const [setUpOnDevice, setSetUpOnDevice] = useState(false);

  // State
  const [keys, setKeys] = useState<StealthKeys | null>(null);
  const [identityVersion, setIdentityVersion] = useState<1 | 2 | null>(null);
  const [identitySetupRequired, setIdentitySetupRequired] = useState(false);
  const [metaAddress, setMetaAddress] = useState<StealthMetaAddress | null>(null);
  const [isRegistered, setIsRegistered] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const pendingSetupRef = useRef<{ authority: object; attempt: Promise<boolean> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const walletScope = walletScopeOf({ address, connector });
  const [keyScope, setKeyScope] = useState<string | null>(null);
  const authorityRef = useRef({ walletScope, active: true, controller: new AbortController() });
  const pendingEnrollmentRef = useRef<object | null>(null);
  const [, refreshAuthority] = useState<object>();
  const keysRef = useRef<StealthKeys | null>(null);
  const primarySnapshot = useRef<string | null>(null);
  const primaryVersionRef = useRef<1 | 2 | null>(null);
  const historicalKeysRef = useRef<StealthKeys | null>(null);
  const pendingHistoricalRef = useRef<{ authority: object; attempt: Promise<boolean> } | null>(
    null,
  );
  const revokeKeys = useCallback(() => {
    keysRef.current?.spendingKey.fill(0);
    keysRef.current?.viewingKey.fill(0);
    keysRef.current = null;
    primaryVersionRef.current = null;
    primarySnapshot.current = null;
    historicalKeysRef.current?.spendingKey.fill(0);
    historicalKeysRef.current?.viewingKey.fill(0);
    historicalKeysRef.current = null;
  }, []);
  if (authorityRef.current.walletScope !== walletScope) {
    const previous = authorityRef.current;
    previous.active = false;
    authorityRef.current = { walletScope, active: true, controller: new AbortController() };
    queueMicrotask(() => previous.controller.abort());
    revokeKeys();
  }
  const authority = authorityRef.current;
  useEffect(() => {
    if (!authorityRef.current.active) {
      authorityRef.current = {
        ...authorityRef.current,
        active: true,
        controller: new AbortController(),
      };
      setKeys(null);
      setIsLoading(false);
      refreshAuthority({});
    }
    return () => {
      authorityRef.current.active = false;
      authorityRef.current.controller.abort();
      revokeKeys();
    };
  }, [revokeKeys]);
  useEffect(
    () =>
      watchAccount(config, {
        onChange(account, previous) {
          if (
            account.status !== previous.status ||
            walletScopeOf(account) !== walletScopeOf(previous)
          ) {
            revokeKeys();
            authorityRef.current.active = false;
            authorityRef.current.controller.abort();
            authorityRef.current = {
              walletScope: walletScopeOf(account),
              active: true,
              controller: new AbortController(),
            };
            setKeys(null);
            setIsLoading(false);
            // A same-wallet reconnect can finish inside one React batch, and
            // loading may already be false. Publish the new authority anyway.
            refreshAuthority({});
          }
        },
      }),
    [config, revokeKeys],
  );

  // Stable even in old callers: a reset or wallet event revokes keys immediately.
  const canReadKeys = useCallback(() => {
    const account = getAccount(config);
    return (
      account.status === "connected" &&
      authorityRef.current.active &&
      !refusesStealth(account.connector) &&
      walletScopeOf(account) === authorityRef.current.walletScope
    );
  }, [config]);
  const getKeys = useCallback(() => {
    const currentAddress = getAccount(config).address;
    if (!currentAddress || !canReadKeys()) return null;
    return readStealthIdentitySnapshot(currentAddress) === primarySnapshot.current
      ? keysRef.current
      : null;
  }, [canReadKeys, config]);
  const getHistoricalKeys = useCallback(
    () => (canReadKeys() ? historicalKeysRef.current : null),
    [canReadKeys],
  );
  const snapshot = address ? readStealthIdentitySnapshot(address) : null;
  const identityStorageUnknown = snapshot === undefined;
  const hasV2Record = typeof snapshot === "string";
  // A local record cannot identify the cross-device active identity. Keep both
  // v2 sharing and the legacy cache fallback out of the v2 preparation path.
  const identityReadOnly =
    hasV2Record || identityStorageUnknown || identityVersion === 2 || STEALTH_IDENTITY_V2_LIVE;
  const getLegacyPublicationAddress = useCallback(() => {
    if (
      !address ||
      STEALTH_IDENTITY_V2_LIVE ||
      primaryVersionRef.current === 2 ||
      !canReadKeys() ||
      readStealthIdentitySnapshot(address) !== null
    )
      return null;
    const active = getKeys();
    return active ? encodeMetaAddress(computeMetaAddressFromKeys(active, chainId)) : null;
  }, [address, canReadKeys, chainId, getKeys]);
  const liveLegacyAddress = getLegacyPublicationAddress();
  const cachedLegacyAddress =
    address && !identityReadOnly && !liveLegacyAddress
      ? loadCachedMetaAddress(address, chainId)
      : null;
  const cachedLegacy =
    cachedLegacyAddress && !isCompromisedStealthSpendingPubKey(cachedLegacyAddress.spendingPubKey)
      ? encodeMetaAddress(cachedLegacyAddress)
      : null;
  const currentMetaAddress =
    keyScope === walletScope &&
    !stealthRefused &&
    !identityReadOnly &&
    metaAddress?.chainId === chainId &&
    (liveLegacyAddress ?? cachedLegacy) === encodeMetaAddress(metaAddress)
      ? metaAddress
      : null;
  const [storageRevision, setStorageRevision] = useState(0);
  useEffect(() => {
    if (!address) return;
    const recordKey = STEALTH_IDENTITY_STORAGE_PREFIX + address.toLowerCase();
    const cachedKey = getStorageKey(address, chainId);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== recordKey && event.key !== cachedKey) return;
      if (keysRef.current && readStealthIdentitySnapshot(address) !== primarySnapshot.current) {
        keysRef.current.spendingKey.fill(0);
        keysRef.current.viewingKey.fill(0);
        keysRef.current = null;
        primaryVersionRef.current = null;
        setKeys(null);
        setIdentityVersion(null);
      }
      setStorageRevision((revision) => revision + 1);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [address, chainId]);

  // A new wallet starts locked.
  useEffect(() => {
    setKeyScope(walletScope);
    setKeys(null);
    revokeKeys();
    setError(null);
    setIsLoading(false);
    setSetUpOnDevice(false);
    setIdentityVersion(null);
    setIdentitySetupRequired(false);
  }, [walletScope, stealthRefused, revokeKeys]);

  // The meta-address for the current chain: computed from the keys while they
  // are unlocked, else the public copy cached on this device.
  useEffect(() => {
    setMetaAddress(null);
    if (!address || stealthRefused) return;
    const unlocked = keys === null ? null : getKeys();
    if (unlocked) {
      const meta = computeMetaAddressFromKeys(unlocked, chainId);
      setMetaAddress(meta);
      if (identityVersion === 1) saveCachedMetaAddress(address, chainId, meta);
      setSetUpOnDevice(true);
      return;
    }
    const cached = !identityReadOnly ? loadCachedMetaAddress(address, chainId) : null;
    // A meta-address an older build derived from a `0x` signature has public
    // private keys: drop it so the next setup re-derives (and refuses).
    if (cached && isCompromisedStealthSpendingPubKey(cached.spendingPubKey)) {
      clearCachedMetaAddress(address, chainId);
    } else if (cached) {
      setMetaAddress(cached);
    }
    setSetUpOnDevice(hasCachedMetaAddress(address));
  }, [
    address,
    chainId,
    walletScope,
    stealthRefused,
    keys,
    getKeys,
    identityVersion,
    identityReadOnly,
    storageRevision,
  ]);

  // Check registration status when meta-address changes
  useEffect(() => {
    if (!currentMetaAddress || !publicClient || !address) {
      setIsRegistered(false);
      return;
    }

    const checkRegistration = async () => {
      try {
        // Call ERC-6538 stealthMetaAddressOf(address, schemeId)
        const result = await publicClient.readContract({
          address: ERC6538_REGISTRY,
          abi: [
            {
              name: "stealthMetaAddressOf",
              type: "function",
              stateMutability: "view",
              inputs: [
                { name: "registrant", type: "address" },
                { name: "schemeId", type: "uint256" },
              ],
              outputs: [{ name: "", type: "bytes" }],
            },
          ],
          functionName: "stealthMetaAddressOf",
          args: [address, BigInt(STEALTH_SCHEME_ID)],
        });

        // Registered means these keys: another app's or derivation's entry is not.
        setIsRegistered(result.toLowerCase() === registryBytes(currentMetaAddress));
      } catch {
        // RPC failure; stealthMetaAddressOf returns empty bytes, not a revert, when unregistered.
        debugLog("[useStealth] Registration check failed.");
        setIsRegistered(false);
      }
    };

    checkRegistration();
  }, [currentMetaAddress, publicClient, address]);

  // Derived values
  const isInitialized = currentMetaAddress !== null;
  // Honest scan-readiness: the secret keys are in memory (not merely cached
  // meta-address). False after a reload until the user re-signs.
  const keysReady = keys !== null && getKeys() === keys;
  const encodedMetaAddress = useMemo(
    () => (currentMetaAddress ? encodeMetaAddress(currentMetaAddress) : null),
    [currentMetaAddress],
  );

  const deriveKeys = useCallback(
    async (historical = false): Promise<boolean> => {
      if (authorityRef.current !== authority || !authority.active) return false;
      const account = getAccount(config);
      if (!address || account.status !== "connected" || walletScopeOf(account) !== walletScope) {
        setError("Wallet not connected");
        return false;
      }

      if (refusesStealth(account.connector)) {
        setError("Connect a wallet in the widget to set up Stealth.");
        return false;
      }

      // An existing passkey remains readable during rollback. New wallets sign only
      // in the legacy rollout path or after deliberately choosing historical recovery.
      const expected = readStealthIdentitySnapshot(address);
      if (!historical && expected === undefined) {
        setError(STEALTH_IDENTITY_COPY.storage_unavailable);
        return false;
      }
      const stillCurrent = () => {
        const now = getAccount(config);
        return (
          authorityRef.current === authority &&
          authority.active &&
          now.status === "connected" &&
          walletScopeOf(now) === walletScope &&
          !refusesStealth(now.connector) &&
          (historical || readStealthIdentitySnapshot(address) === expected)
        );
      };
      const path = stealthSetupPath({
        v2Live: STEALTH_IDENTITY_V2_LIVE,
        v2OnDevice: typeof expected === "string",
        v1OnDevice: hasCachedMetaAddress(address),
      });
      if (!historical && path === "create-v2") {
        setIdentitySetupRequired(true);
        setError(STEALTH_IDENTITY_COPY.setupRequired);
        return false;
      }

      setIsLoading(true);
      setError(null);

      let promptTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!historical && path === "unlock-v2") {
          const unlocked = await unlockStealthIdentity(address, {
            signal: authority.controller.signal,
          });
          if (!stillCurrent()) {
            unlocked.spendingKey.fill(0);
            unlocked.viewingKey.fill(0);
            return false;
          }
          keysRef.current?.spendingKey.fill(0);
          keysRef.current?.viewingKey.fill(0);
          keysRef.current = unlocked;
          primaryVersionRef.current = 2;
          primarySnapshot.current = expected ?? null;
          setKeys(unlocked);
          setKeyScope(walletScope);
          setIdentityVersion(2);
          return true;
        }

        // Legacy v1 uses the original wallet signature, including deliberate recovery
        // on a fresh device where no registry entry or cache exists.
        // Bound the prompt: a mobile deep-link that never returns the request
        // would otherwise leave the action spinning with no feedback. The
        // config-level action keeps the signature (the key seed) out of any
        // hook or query state.
        const signature = await Promise.race([
          signMessage(config, { message: STEALTH_SIGN_MESSAGE }),
          new Promise<never>((_, reject) => {
            promptTimer = setTimeout(
              () => reject(new Error("wallet_prompt_timeout")),
              STEALTH_SIGN_TIMEOUT_MS,
            );
          }),
        ]);
        if (!stillCurrent()) return false;

        const derivedKeys = deriveStealthKeys(signature);
        // The keys must come from the wallet's own key: a contract wallet's
        // signature can be chain-bound (different keys per chain) or published.
        let signer: string;
        try {
          signer = await recoverMessageAddress({ message: STEALTH_SIGN_MESSAGE, signature });
        } catch (error) {
          derivedKeys.spendingKey.fill(0);
          derivedKeys.viewingKey.fill(0);
          throw error;
        }
        if (!stillCurrent() || signer.toLowerCase() !== address.toLowerCase()) {
          derivedKeys.spendingKey.fill(0);
          derivedKeys.viewingKey.fill(0);
          if (!stillCurrent()) return false;
          throw new Error(OWN_KEY_REQUIRED);
        }

        if (historical) {
          historicalKeysRef.current = derivedKeys;
          refreshAuthority({});
          return true;
        }

        // The meta-address effect publishes and caches the public half for the
        // current chain.
        keysRef.current?.spendingKey.fill(0);
        keysRef.current?.viewingKey.fill(0);
        keysRef.current = derivedKeys;
        primaryVersionRef.current = 1;
        primarySnapshot.current = null;
        setKeys(derivedKeys);
        setKeyScope(walletScope);
        setIdentityVersion(1);

        debugLog("[useStealth] Keys initialized:", {
          spendingPub: derivedKeys.spendingPubKey.slice(0, 20) + "...",
          viewingPub: derivedKeys.viewingPubKey.slice(0, 20) + "...",
        });
        return true;
      } catch (err) {
        if (authorityRef.current !== authority || !authority.active) return false;
        const timedOut = err instanceof Error && err.message === "wallet_prompt_timeout";
        // Only the widget's own lines reach the user. A wallet, connector or
        // library error's text (request details, library versions) never does.
        const msg =
          err instanceof StealthIdentityFlowError
            ? STEALTH_IDENTITY_COPY[err.code]
            : isUserRejection(err)
              ? WALLET_DECLINED
              : timedOut
                ? "The wallet didn't respond. Some mobile browsers (DuckDuckGo) block the request -- try Safari or Coinbase Wallet."
                : err instanceof Error && SHOWN_SETUP_ERRORS.has(err.message)
                  ? err.message
                  : "Failed to initialize stealth keys";
        setError(msg);
        console.error("[useStealth] Initialize error:", err);
        return false;
      } finally {
        clearTimeout(promptTimer);
        if (authorityRef.current === authority && authority.active) setIsLoading(false);
      }
    },
    [address, authority, config, walletScope],
  );

  const initializeKeys = useCallback((): Promise<boolean> => {
    if (
      pendingEnrollmentRef.current === authority ||
      pendingHistoricalRef.current?.authority === authority
    ) {
      return Promise.resolve(false);
    }
    const pending = pendingSetupRef.current;
    if (pending && pending.authority === authority) return pending.attempt;
    const attempt = deriveKeys().finally(() => {
      if (pendingSetupRef.current?.attempt === attempt) pendingSetupRef.current = null;
    });
    pendingSetupRef.current = { authority, attempt };
    return attempt;
  }, [authority, deriveKeys]);

  const unlockHistoricalIdentity = useCallback((): Promise<boolean> => {
    if (authorityRef.current !== authority || !authority.active) return Promise.resolve(false);
    if (!STEALTH_IDENTITY_V2_LIVE && !hasV2Record && !identityStorageUnknown)
      return Promise.resolve(false);
    if (getHistoricalKeys() || (primaryVersionRef.current === 1 && getKeys()))
      return Promise.resolve(true);
    const pending = pendingHistoricalRef.current;
    if (pending?.authority === authority) return pending.attempt;
    if (
      pendingSetupRef.current?.authority === authority ||
      pendingEnrollmentRef.current === authority
    ) {
      return Promise.resolve(false);
    }
    const attempt = deriveKeys(true).finally(() => {
      if (pendingHistoricalRef.current?.attempt === attempt) pendingHistoricalRef.current = null;
    });
    pendingHistoricalRef.current = { authority, attempt };
    return attempt;
  }, [authority, deriveKeys, getHistoricalKeys, getKeys, hasV2Record, identityStorageUnknown]);

  const installIdentity = useCallback(
    async (
      confirmBackupSaved: Parameters<UseStealthReturn["createIdentity"]>[0],
      recovery?: {
        backup: string;
        recoveryCode: string;
        confirmIdentity: Parameters<UseStealthReturn["recoverIdentity"]>[2];
      },
    ) => {
      const canCommit = () => {
        const account = getAccount(config);
        return (
          (recovery ? STEALTH_IDENTITY_RECOVERY_LIVE : STEALTH_IDENTITY_V2_LIVE) &&
          authorityRef.current === authority &&
          authority.active &&
          account.status === "connected" &&
          walletScopeOf(account) === walletScope &&
          !refusesStealth(account.connector)
        );
      };
      if (
        !address ||
        !canCommit() ||
        browserStealthEnrollmentBlocker() !== null ||
        pendingEnrollmentRef.current === authority ||
        pendingSetupRef.current?.authority === authority ||
        pendingHistoricalRef.current?.authority === authority ||
        (!recovery && hasCachedMetaAddress(address))
      ) {
        return false;
      }

      pendingEnrollmentRef.current = authority;
      setIsLoading(true);
      setError(null);
      try {
        let writtenSnapshot: string | undefined;
        const options = {
          onCommit: (snapshot: string) => {
            writtenSnapshot = snapshot;
          },
          confirmBackupSaved,
          signal: authority.controller.signal,
          canCommit: () =>
            canCommit() && (recovery !== undefined || !hasCachedMetaAddress(address)),
        };
        const created = recovery
          ? await recoverStealthIdentity(address, recovery.backup, recovery.recoveryCode, {
              ...options,
              confirmIdentity: recovery.confirmIdentity,
            })
          : await createStealthIdentity(address, options);
        if (
          !canCommit() ||
          writtenSnapshot === undefined ||
          readStealthIdentitySnapshot(address) !== writtenSnapshot
        ) {
          created.spendingKey.fill(0);
          created.viewingKey.fill(0);
          return false;
        }
        const previous = keysRef.current;
        if (previous && primaryVersionRef.current === 1 && !historicalKeysRef.current) {
          historicalKeysRef.current = previous;
        } else {
          previous?.spendingKey.fill(0);
          previous?.viewingKey.fill(0);
        }
        keysRef.current = created;
        primaryVersionRef.current = 2;
        primarySnapshot.current = writtenSnapshot;
        setKeys(created);
        setKeyScope(walletScope);
        setIdentityVersion(2);
        setIdentitySetupRequired(false);
        return true;
      } catch (err) {
        if (!canCommit()) return false;
        setError(
          err instanceof StealthIdentityFlowError
            ? STEALTH_IDENTITY_COPY[err.code]
            : STEALTH_IDENTITY_COPY.unlock_failed,
        );
        return false;
      } finally {
        if (pendingEnrollmentRef.current === authority) pendingEnrollmentRef.current = null;
        if (authorityRef.current === authority && authority.active) setIsLoading(false);
      }
    },
    [address, authority, config, walletScope],
  );
  const createIdentity = useCallback<UseStealthReturn["createIdentity"]>(
    (confirmBackupSaved) => installIdentity(confirmBackupSaved),
    [installIdentity],
  );
  const recoverIdentity = useCallback<UseStealthReturn["recoverIdentity"]>(
    (backup, recoveryCode, confirmIdentity, confirmBackupSaved) =>
      installIdentity(confirmBackupSaved, { backup, recoveryCode, confirmIdentity }),
    [installIdentity],
  );

  // Reset all state
  const reset = useCallback(() => {
    if (authorityRef.current !== authority || !authority.active) return;
    authorityRef.current.active = false;
    authorityRef.current.controller.abort();
    authorityRef.current = { walletScope, active: true, controller: new AbortController() };
    revokeKeys();
    if (address) {
      clearCachedMetaAddress(address, chainId);
    }
    setSetUpOnDevice(address ? hasCachedMetaAddress(address) : false);
    setKeys(null);
    setMetaAddress(null);
    setIsRegistered(false);
    setIsLoading(false);
    setError(null);
    setIdentityVersion(null);
    setIdentitySetupRequired(false);
    refreshAuthority({});
  }, [address, authority, chainId, walletScope, revokeKeys]);

  return {
    metaAddress: currentMetaAddress,
    encodedMetaAddress,
    isInitialized,
    keysReady,
    keyStatus: keysReady
      ? "unlocked"
      : isInitialized || setUpOnDevice || hasV2Record
        ? "locked"
        : "none",
    isRegistered,
    isLoading: keyScope === walletScope && isLoading,
    isRegistering: false,
    error,
    initializeKeys,
    getLegacyPublicationAddress,
    identityStorageUnknown,
    getKeys,
    getHistoricalKeys,
    unlockHistoricalIdentity,
    identityReadOnly,
    identityVersion: keysReady ? identityVersion : null,
    identitySetupRequired,
    createIdentity,
    recoverIdentity,
    hasV2Identity: hasV2Record,
    reset,
  };
}

// ============================================================
// Shared Instance
// ============================================================

const StealthContext = createContext<UseStealthReturn | null>(null);

/**
 * Owns the single stealth key state for the app. Mount above anything that
 * derives, registers, scans, or claims -- in practice the app root, so the send
 * and receive sides cannot drift apart again.
 */
export function StealthProvider({ children }: { children: ReactNode }) {
  const value = useStealthState();
  return <StealthContext.Provider value={value}>{children}</StealthContext.Provider>;
}

/**
 * Read the shared stealth state. Throws outside a `StealthProvider`: the
 * alternative (a private instance per caller) is the exact bug this replaced,
 * and it fails silently rather than loudly.
 */
export function useStealth(): UseStealthReturn {
  const ctx = useContext(StealthContext);
  if (!ctx) {
    throw new Error("useStealth must be used within a StealthProvider");
  }
  return ctx;
}
