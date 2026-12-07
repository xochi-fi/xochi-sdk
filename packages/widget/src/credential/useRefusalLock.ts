/**
 * The issuer's last refusal and the prove lock it sets, held per wallet and
 * chain (each chain has its own issuer).
 *
 * A refusal belongs to the wallet that asked: switching to another address
 * drops it at once (no stale copy, no lock), and switching back does not
 * bring it back. Switching chain keeps it: back on that chain, the same
 * wallet still sees it and stays locked. While the issuer's retry time is
 * pending, `waiting` is true; the hook ticks once a second until then, so
 * the lock lifts on time.
 */

import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";

import type { CredentialRefusal } from "./request.js";

export interface RefusalLock {
  /** The issuer's last refusal for the current wallet, if any. */
  refusal: CredentialRefusal | null;
  /** Device milliseconds from which a retry may succeed, when the issuer said. */
  retryAtMs: number | null;
  /** The retry time has not passed yet: proving stays disabled. */
  waiting: boolean;
  /** Device milliseconds at the last tick. */
  nowMs: number;
  /** Record a refusal for `holder` (the wallet that made the request) on this chain. */
  refuse: (holder: Address, refusal: CredentialRefusal, retryAtMs: number | null) => void;
  /** Forget this chain's refusal (a new attempt starts). */
  clear: () => void;
  /** Whether proving is locked right now (reads the clock, for event handlers). */
  locked: () => boolean;
}

interface Held {
  holder: Address;
  chainId: number;
  refusal: CredentialRefusal;
  retryAtMs: number | null;
}

const TICK_MS = 1_000;

export function useRefusalLock(holder: Address | undefined, chainId = 0): RefusalLock {
  const [held, setHeld] = useState<readonly Held[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // Keyed on wallet and chain: another address sees nothing, in the same render.
  const current =
    held.find((entry) => entry.holder === holder && entry.chainId === chainId) ?? null;

  // Another wallet drops every chain's refusal, so switching back restores none.
  useEffect(() => {
    if (held.some((entry) => entry.holder !== holder)) setHeld([]);
  }, [held, holder]);

  const retryAtMs = current?.retryAtMs ?? null;
  useEffect(() => {
    if (retryAtMs === null || Date.now() >= retryAtMs) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= retryAtMs) clearInterval(timer);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [retryAtMs]);

  const refuse = useCallback(
    (by: Address, refusal: CredentialRefusal, at: number | null): void => {
      setHeld((list) => [
        ...list.filter((entry) => entry.chainId !== chainId),
        { holder: by, chainId, refusal, retryAtMs: at },
      ]);
      setNowMs(Date.now());
    },
    [chainId],
  );
  const clear = useCallback(
    (): void => setHeld((list) => list.filter((entry) => entry.chainId !== chainId)),
    [chainId],
  );
  const locked = useCallback(
    (): boolean => retryAtMs !== null && Date.now() < retryAtMs,
    [retryAtMs],
  );

  return {
    refusal: current?.refusal ?? null,
    retryAtMs,
    waiting: retryAtMs !== null && nowMs < retryAtMs,
    nowMs,
    refuse,
    clear,
    locked,
  };
}
