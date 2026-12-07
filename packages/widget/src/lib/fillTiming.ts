import type { IntentStatus } from "../types/intent.js";

// Ignore implausible route timings, including values read from cached quotes.
const MAX_DISPLAY_FILL_SECONDS = 600;
const DEFAULT_FILL_THRESHOLD_MS = 90_000;

export function quotedFillWindowMs(seconds: number | undefined): number | undefined {
  return typeof seconds === "number" &&
    Number.isSafeInteger(seconds) &&
    seconds > 0 &&
    seconds <= MAX_DISPLAY_FILL_SECONDS
    ? seconds * 1_000
    : undefined;
}

export function fillOverdueThresholdMs(seconds: number | undefined): number {
  return quotedFillWindowMs(seconds) ?? DEFAULT_FILL_THRESHOLD_MS;
}

export function elapsedSincePayment(
  startedAt: number | undefined,
  now: number,
): number | undefined {
  return startedAt !== undefined && Number.isFinite(startedAt)
    ? Math.max(0, now - startedAt)
    : undefined;
}

/** Executing alone can mean a signature or pull is still pending. */
export function hasPaymentProgress(status: IntentStatus, substatus?: string | null): boolean {
  return (
    status === "bridging" ||
    status === "settling" ||
    (status === "executing" && substatus === "pulled")
  );
}
