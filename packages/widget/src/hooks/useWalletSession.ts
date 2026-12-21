/**
 * useWalletSession
 *
 * Manages the sign-in-with-wallet session that authorizes wallet-scoped reads
 * and durable Tron-origin quote allocation. It does NOT prompt on connect:
 * callers invoke `ensureSession` only at an explicit gated action, such as
 * viewing Activity or requesting a deposit route.
 *
 * The hook keeps the local `state` in sync with the stored session (reflecting
 * an existing one on mount, clearing a stale one when the wallet changes or
 * disconnects) but never triggers a wallet popup on its own.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAccount, useConfig, useSignMessage } from "wagmi";
import { getAccount, watchAccount } from "wagmi/actions";
import {
  ensureWalletSession,
  getWalletSessionAddress,
  getWalletToken,
  hasWalletSession,
  clearWalletSession,
  getWalletSessionGeneration,
  subscribeWalletSession,
} from "../lib/walletSession.js";
import { firstPartyHostOrigin, hostBridge } from "../lib/hostBridge.js";
import { HOST_WALLET_ID } from "../wagmi.js";

/**
 * The origin the wallet sees, which the EIP-4361 sign-in names as its domain:
 * this page's, or a first-party embedding page's when the wallet is relayed
 * from it. Null for a wallet relayed by a third-party host. That host asking
 * for a Xochi sign-in is what the wallet's domain-mismatch warning exists for,
 * so the sign-in is refused instead (as `refusesStealth` refuses Stealth).
 */
export function walletSignInOrigin(connector: { readonly id: string } | undefined): string | null {
  if (connector?.id !== HOST_WALLET_ID) return window.location.origin;
  return hostBridge === null ? null : firstPartyHostOrigin(hostBridge);
}

export type WalletSessionState = "idle" | "signing" | "active" | "rejected";

export interface UseWalletSessionReturn {
  state: WalletSessionState;
  /** True once a wallet-bound session exists for the connected wallet. */
  isActive: boolean;
  /** Ensure a session for the connected wallet, prompting a signature if needed. */
  ensureSession: () => Promise<string | null>;
}

export function useWalletSession(): UseWalletSessionReturn {
  const { address } = useAccount();
  const config = useConfig();
  const { signMessageAsync } = useSignMessage();
  const wallet = address?.toLowerCase();
  const generation = useSyncExternalStore(
    subscribeWalletSession,
    getWalletSessionGeneration,
    getWalletSessionGeneration,
  );
  const [attempt, setAttempt] = useState<{
    wallet: string;
    generation: number;
    state: "signing" | "rejected";
  } | null>(null);
  const requestRef = useRef(0);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    const currentWallet = getAccount(config).address?.toLowerCase();
    const bound = getWalletSessionAddress();
    if (!currentWallet || (bound && bound !== currentWallet)) clearWalletSession();
    const unsubscribe = watchAccount(config, {
      onChange: (account, previous) => {
        if (
          account.address?.toLowerCase() !== previous.address?.toLowerCase() ||
          account.connector?.uid !== previous.connector?.uid
        ) {
          requestRef.current += 1;
          // Invalidate pending first sign-ins too: they have no stored bound wallet yet.
          clearWalletSession();
        }
      },
    });
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      unsubscribe();
    };
  }, [config]);

  const state: WalletSessionState =
    wallet && hasWalletSession(wallet)
      ? "active"
      : attempt && attempt.wallet === wallet && attempt.generation === generation
        ? attempt.state
        : "idle";

  const ensureSession = useCallback(async (): Promise<string | null> => {
    const account = getAccount(config);
    if (!mountedRef.current || !wallet || account.address?.toLowerCase() !== wallet) return null;
    if (hasWalletSession(wallet)) return getWalletToken();
    const request = ++requestRef.current;
    const origin = walletSignInOrigin(account.connector);
    const startedGeneration = getWalletSessionGeneration();
    const isCurrent = (): boolean => {
      const current = getAccount(config);
      return (
        mountedRef.current &&
        requestRef.current === request &&
        current.address?.toLowerCase() === wallet &&
        current.connector?.uid === account.connector?.uid
      );
    };
    if (origin === null || account.chainId === undefined) {
      setAttempt({ wallet, generation: startedGeneration, state: "rejected" });
      return null;
    }
    setAttempt({ wallet, generation: startedGeneration, state: "signing" });
    try {
      const token = await ensureWalletSession(
        wallet,
        ({ message }) => signMessageAsync({ message }),
        isCurrent,
        { chainId: account.chainId, origin },
      );
      if (
        !isCurrent() ||
        getWalletSessionGeneration() !== startedGeneration + 1 ||
        getWalletToken() !== token
      ) {
        return null;
      }
      return token;
    } catch {
      // User rejection stays actionable; an obsolete wallet/session answer is discarded.
      if (isCurrent() && getWalletSessionGeneration() === startedGeneration) {
        setAttempt({ wallet, generation: startedGeneration, state: "rejected" });
      }
      return null;
    }
  }, [wallet, config, signMessageAsync]);

  return { state, isActive: state === "active", ensureSession };
}
