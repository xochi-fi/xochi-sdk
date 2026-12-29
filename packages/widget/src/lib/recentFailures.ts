/**
 * Failures this page has shown, for the bug report's list (item 531): a quote
 * the venue declined or a swap that failed, with the support code it showed.
 * Newest first, at most three, kept in memory only (nothing is stored).
 */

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

const same = (a: Shown, b: Shown): boolean => a.screen === b.screen && a.code === b.code;

export function recordFailure(failure: Shown): void {
  if (failures[0] !== undefined && same(failures[0], failure)) return;
  failures = [
    { ...failure, at: Date.now() },
    ...failures.filter((known) => !same(known, failure)),
  ].slice(0, LIMIT);
}

/** Test seam: forget every failure. */
export function clearRecentFailures(): void {
  failures = [];
}

/** The list as it is now: read when the form opens, not when it last rendered. */
export const recentFailures = (): readonly RecentFailure[] => failures;
