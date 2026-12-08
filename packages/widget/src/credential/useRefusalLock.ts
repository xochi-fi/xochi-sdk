/**
 * The issuer's last refusal and the prove lock it sets, held per wallet and
 * chain and issuer origin (each chain has its own issuer, and World ID's
 * issuer is apart from the deploy's: a refusal from one never locks the
 * other's proving).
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

export interface RefusalView {
  /** The issuer's last refusal for the current wallet, if any. */
  refusal: CredentialRefusal | null;
  /** Device milliseconds from which a retry may succeed, when the issuer said. */
  retryAtMs: number | null;
  /** The retry time has not passed yet: proving stays disabled. */
  waiting: boolean;
}

export interface RefusalLock extends RefusalView {
  /** Device milliseconds at the last tick. */
  nowMs: number;
  /**
   * Record a refusal for `holder` (the wallet that made the request) on this
   * chain, from `issuer` (an origin; the lock's own issuer when omitted).
   */
  refuse: (
    holder: Address,
    refusal: CredentialRefusal,
    retryAtMs: number | null,
    issuer?: string,
  ) => void;
  /** Forget this chain's refusal from `issuer` (a new attempt starts). */
  clear: (issuer?: string) => void;
  /** Whether proving from `issuer` is locked right now (reads the clock, for event handlers). */
  locked: (issuer?: string) => boolean;
  /** The refusal state of another issuer on this chain (World ID's). */
  at: (issuer: string) => RefusalView;
}

interface Held {
  holder: Address;
  chainId: number;
  issuer: string;
  refusal: CredentialRefusal;
  retryAtMs: number | null;
}

const TICK_MS = 1_000;

/**
 * `issuer` is the origin the lock's plain fields describe (the deploy's
 * issuer); `refuse`, `clear`, `locked` and `at` take another.
 */
export function useRefusalLock(holder: Address | undefined, chainId = 0, issuer = ""): RefusalLock {
  const [held, setHeld] = useState<readonly Held[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // Keyed on wallet, chain and issuer: another address sees nothing, in the same render.
  const find = useCallback(
    (from: string): Held | null =>
      held.find(
        (entry) => entry.holder === holder && entry.chainId === chainId && entry.issuer === from,
      ) ?? null,
    [held, holder, chainId],
  );

  // Another wallet drops every chain's refusal, so switching back restores none.
  useEffect(() => {
    if (held.some((entry) => entry.holder !== holder)) setHeld([]);
  }, [held, holder]);

  // Tick while any of this chain's retry times is pending.
  const pending = held
    .filter((entry) => entry.holder === holder && entry.chainId === chainId)
    .map((entry) => entry.retryAtMs)
    .filter((at): at is number => at !== null)
    .reduce<number | null>((latest, at) => (latest === null || at > latest ? at : latest), null);
  useEffect(() => {
    if (pending === null || Date.now() >= pending) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= pending) clearInterval(timer);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [pending]);

  const refuse = useCallback(
    (by: Address, refusal: CredentialRefusal, at: number | null, from = issuer): void => {
      setHeld((list) => [
        ...list.filter((entry) => !(entry.chainId === chainId && entry.issuer === from)),
        { holder: by, chainId, issuer: from, refusal, retryAtMs: at },
      ]);
      setNowMs(Date.now());
    },
    [chainId, issuer],
  );
  const clear = useCallback(
    (from = issuer): void =>
      setHeld((list) =>
        list.filter((entry) => !(entry.chainId === chainId && entry.issuer === from)),
      ),
    [chainId, issuer],
  );
  const locked = useCallback(
    (from = issuer): boolean => {
      const at = find(from)?.retryAtMs ?? null;
      return at !== null && Date.now() < at;
    },
    [find, issuer],
  );
  const view = useCallback(
    (from: string): RefusalView => {
      const entry = find(from);
      const retryAtMs = entry?.retryAtMs ?? null;
      return {
        refusal: entry?.refusal ?? null,
        retryAtMs,
        waiting: retryAtMs !== null && nowMs < retryAtMs,
      };
    },
    [find, nowMs],
  );

  return { ...view(issuer), nowMs, refuse, clear, locked, at: view };
}
