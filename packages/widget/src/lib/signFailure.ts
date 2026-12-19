/**
 * Whether a wallet signature has failed in this page for a reason other than
 * the user declining it (EIP-1193 4001), or stalled with no answer for
 * `SIGN_STALL_MS` (the documented case: a WalletConnect request that never
 * reaches the wallet hangs rather than rejects): a lost session, a browser
 * that blocks the wallet connection. The mobile signing tip
 * (`MobileSigningBanner`) waits for this before it shows. Kept in memory
 * only; a reload starts clean.
 */

import { useSyncExternalStore } from "react";

let failed = false;
const listeners = new Set<() => void>();

/** True when `error`, or any error in its `cause` chain, is the user declining (4001). */
export function isUserRejection(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth++) {
    const { code, name, cause } = current as { code?: unknown; name?: unknown; cause?: unknown };
    if (code === 4001 || name === "UserRejectedRequestError") return true;
    current = cause;
  }
  return false;
}

/** What a wallet decline says: the user's own no, never the library's text. */
export const WALLET_DECLINED = "You declined in your wallet. Nothing was sent.";

/** How long a sign request may go unanswered before it counts as stalled. */
export const SIGN_STALL_MS = 45_000;

/**
 * Watch a sign request: no answer within `SIGN_STALL_MS` counts as a failure.
 * Call the returned function when it settles (answered, declined or failed).
 */
export function watchSignStall(): () => void {
  const timer = setTimeout(() => noteSignFailure(new Error("sign request stalled")), SIGN_STALL_MS);
  return () => clearTimeout(timer);
}

/** Record a failed signature; a decline is not a failure. */
export function noteSignFailure(error: unknown): void {
  if (failed || isUserRejection(error)) return;
  failed = true;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True once a signature has failed in this page (`noteSignFailure`). */
export function useSignFailed(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => failed,
    () => false,
  );
}

/** Forget a recorded failure (tests). */
export function resetSignFailure(): void {
  failed = false;
  for (const listener of listeners) listener();
}
