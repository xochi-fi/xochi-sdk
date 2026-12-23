/**
 * Failures this page has shown, for the bug report's list (item 531): a quote
 * the venue declined or a swap that failed, with the support code it showed.
 * Newest first, at most three, kept in memory only (nothing is stored).
 */

import { useSyncExternalStore } from "react";

export type FailureScreen = "quote_failed" | "intent_failed";

export interface RecentFailure {
  readonly screen: FailureScreen;
  readonly code?: string;
  /** When it was shown (epoch ms), so the list tells two failures apart. */
  readonly at: number;
}

type Shown = Omit<RecentFailure, "at">;

const LIMIT = 3;
let failures: readonly RecentFailure[] = [];
const listeners = new Set<() => void>();

const same = (a: Shown, b: Shown): boolean => a.screen === b.screen && a.code === b.code;

export function recordFailure(failure: Shown): void {
  if (failures[0] !== undefined && same(failures[0], failure)) return;
  failures = [
    { ...failure, at: Date.now() },
    ...failures.filter((known) => !same(known, failure)),
  ].slice(0, LIMIT);
  for (const listener of listeners) listener();
}

/** Test seam: forget every failure. */
export function clearRecentFailures(): void {
  failures = [];
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRecentFailures(): readonly RecentFailure[] {
  return useSyncExternalStore(
    subscribe,
    () => failures,
    () => failures,
  );
}
