/**
 * The issuer's last refusal and the prove lock it sets, held per wallet.
 *
 * A refusal belongs to the wallet that asked: switching to another address
 * drops it at once (no stale copy, no lock), and switching back does not
 * bring it back. While the issuer's retry time is pending, `waiting` is true;
 * the hook ticks once a second until then, so the lock lifts on time.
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
  /** Record a refusal for `holder` (the wallet that made the request). */
  refuse: (holder: Address, refusal: CredentialRefusal, retryAtMs: number | null) => void;
  /** Forget the refusal (a new attempt starts). */
  clear: () => void;
  /** Whether proving is locked right now (reads the clock, for event handlers). */
  locked: () => boolean;
}

interface Held {
  holder: Address;
  refusal: CredentialRefusal;
  retryAtMs: number | null;
}

const TICK_MS = 1_000;

export function useRefusalLock(holder: Address | undefined): RefusalLock {
  const [held, setHeld] = useState<Held | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // Keyed on the wallet: another address sees nothing, in the same render.
  const current = held !== null && held.holder === holder ? held : null;

  useEffect(() => {
    if (held !== null && held.holder !== holder) setHeld(null);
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

  const refuse = useCallback((by: Address, refusal: CredentialRefusal, at: number | null): void => {
    setHeld({ holder: by, refusal, retryAtMs: at });
    setNowMs(Date.now());
  }, []);
  const clear = useCallback((): void => setHeld(null), []);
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
