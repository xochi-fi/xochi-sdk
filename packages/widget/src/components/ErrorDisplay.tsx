/**
 * ErrorDisplay Component
 *
 * Displays error messages with retry functionality.
 * Supports both raw string errors and structured error objects
 * with status codes, retry timers, and categorized messaging.
 *
 * The category/copy mapping lives in `../lib/errorCategory` so the swap result
 * view can reuse the exact same friendly copy.
 */

import { useMemo, useRef, useState, useEffect, type ReactNode } from "react";
import type { StructuredError } from "@xochi/client";
import { useLook } from "../hooks/useLook.js";
import {
  getErrorInfo,
  MAY_HAVE_MOVED_NOTICE,
  NO_FUNDS_MOVED_NOTICE,
} from "../lib/errorCategory.js";
import { liquidityCeilingCta, liquidityCeilingTitle } from "../lib/declineGuidance.js";

// ============================================================
// Types
// ============================================================

interface ErrorDisplayProps {
  /** Error message or structured error object */
  error: string | StructuredError | null;
  /** Callback when retry is clicked */
  onRetry?: () => void;
  /** Whether a retry is in progress */
  isRetrying?: boolean;
  /** Optional custom class name */
  className?: string;
  /** Solver-supported origin tokens for the "what you can send" copy. */
  originTokens?: readonly string[];
  /** Machine category from the declined quote or structured HTTP failure. */
  errorCategory?: string;
  /**
   * What the visible route takes right now, in USD (the declined quote's
   * liquidity hint rung); `0` means nothing on this route right now.
   */
  liquidityHintUsd?: number;
  /** Re-quote at the hint ("Use $X"); omitted when no pre-fill is possible. */
  onUseLiquidityHint?: () => void;
  /** Keep quote liquidity guidance focused on changing the amount. */
  quoteFailure?: boolean;
  /**
   * The intent ended `may-have-moved`: show that ending's notice instead of the
   * categorized copy, and never a Retry beside it.
   */
  mayHaveMoved?: boolean;
  /** SDK safe failure verdict; after submission only the worker marker permits it. */
  notExecuted?: boolean;
  /** The caller's own way out, inside the box. */
  action?: ReactNode;
  /** The caller's own button is the retry, and shows its wait: none in the box. */
  retryBelow?: boolean;
}

// ============================================================
// Countdown Hook
// ============================================================

/**
 * Seconds remaining until an ABSOLUTE unix-seconds `retryAfter`, or null when the
 * target is absent or already past. Pure so it can seed the hook's initial state
 * (server render / first paint show the countdown without waiting for an effect).
 */
export function computeRemaining(retryAfter?: number): number | null {
  if (!retryAfter) return null;
  const diff = retryAfter - Math.floor(Date.now() / 1000);
  return diff > 0 ? diff : null;
}

/**
 * Live countdown to an absolute unix-seconds `retryAfter`, read at every render, so
 * an error and its wait show together, and re-rendered each second. Shared by
 * ErrorDisplay, Trade's main button and the swap result view.
 */
export function useCountdown(retryAfter?: number): number | null {
  const [, tick] = useState(0);

  useEffect(() => {
    if (!retryAfter) return;
    const interval = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(interval);
  }, [retryAfter]);

  return computeRemaining(retryAfter);
}

// ============================================================
// Component
// ============================================================

export function ErrorDisplay({
  error,
  onRetry,
  isRetrying = false,
  className = "",
  originTokens,
  errorCategory,
  liquidityHintUsd,
  onUseLiquidityHint,
  quoteFailure = false,
  mayHaveMoved = false,
  notExecuted = false,
  action,
  retryBelow = false,
}: ErrorDisplayProps) {
  const candidateD = useLook() === "candidate-d";
  const errorInfo = useMemo(() => {
    if (!error) return null;
    return getErrorInfo(error, originTokens, errorCategory, quoteFailure);
  }, [error, originTokens, errorCategory, quoteFailure]);

  const countdown = useCountdown(errorInfo?.retryAfter);
  const isWaitingForRetry = countdown !== null && countdown > 0;
  // The length of this error's wait, said once: a figure that ticks is not.
  const wait = useRef<{ error: unknown; seconds: number }>(undefined);
  if (isWaitingForRetry && wait.current?.error !== error) {
    wait.current = { error, seconds: countdown };
  }
  const waited = wait.current?.error === error ? wait.current.seconds : null;

  // Candidate D says it through one region that is there before the failure is, and
  // stays the same element: first here with a failure and without one.
  const withSpoken = (words: readonly (string | null | undefined | false)[], box?: ReactNode) => (
    <>
      {candidateD && (
        <div className="sr-only" role="status">
          {words.filter(Boolean).join(" ")}
        </div>
      )}
      {box}
    </>
  );
  if (!error || !errorInfo) return withSpoken([]);

  // A liquidity decline that names what this route takes replaces the generic
  // copy with one short line (and its "Use $X"), or the `0` state.
  const ceiling =
    !mayHaveMoved && errorCategory === "no_liquidity" && liquidityHintUsd !== undefined
      ? {
          title: liquidityCeilingTitle(liquidityHintUsd),
          cta: onUseLiquidityHint ? liquidityCeilingCta(liquidityHintUsd) : null,
        }
      : null;

  const offersRetry =
    !mayHaveMoved && !ceiling && Boolean(onRetry) && (notExecuted || errorInfo.canRetry);
  const retryLabel = notExecuted ? "New quote" : (errorInfo.retryLabel ?? "Retry");
  // Candidate D: what an unsupported route takes is the message. "Try again" is
  // on the button, so it is not said again; "Sign in again." is something else to do.
  const routeRefused =
    candidateD && errorInfo.message === "Route not supported" && Boolean(errorInfo.suggestion);
  const title = mayHaveMoved
    ? MAY_HAVE_MOVED_NOTICE.title
    : ceiling
      ? ceiling.title
      : routeRefused
        ? errorInfo.suggestion
        : errorInfo.message;
  const suggestion = mayHaveMoved
    ? MAY_HAVE_MOVED_NOTICE.detail
    : ceiling || routeRefused || (candidateD && offersRetry && errorInfo.category !== "auth")
      ? null
      : errorInfo.suggestion;
  const reason = mayHaveMoved || ceiling ? null : errorInfo.reason;
  const safe = !mayHaveMoved && !ceiling && notExecuted ? NO_FUNDS_MOVED_NOTICE : null;

  return withSpoken(
    [
      ...(waited !== null && !isWaitingForRetry ? [] : [title, reason, suggestion, safe]),
      offersRetry && waited !== null && (isWaitingForRetry ? `Retry in ${waited}s` : retryLabel),
    ],
    <div className={`error-display error-display--${errorInfo.category} ${className}`.trim()}>
      <div className="error-content">
        <span className="error-icon" aria-hidden="true">
          {(errorInfo.art || "[!]").trim()}
        </span>
        <div className="error-text">
          {/* The numeric HTTP code is kept off the title: it reads as jargon to a
              normie and SwapResult already omits it, so this stays consistent. */}
          <span className="error-title">{title}</span>
          {reason && <span className="error-reason">{reason}</span>}
          {suggestion && <span className="error-suggestion">{suggestion}</span>}
          {safe && <span className="error-suggestion">{safe}</span>}
          {isWaitingForRetry && !mayHaveMoved && !ceiling && !retryBelow && (
            <span className="error-countdown" role="timer">
              Retry in {countdown}s
            </span>
          )}
        </div>
      </div>
      {action}
      {ceiling?.cta && (
        <button
          type="button"
          className="btn btn--primary btn--sm error-retry-btn"
          onClick={onUseLiquidityHint}
          disabled={isRetrying}
        >
          {ceiling.cta}
        </button>
      )}
      {offersRetry && !retryBelow && (
        <button
          className="btn btn--ghost btn--sm error-retry-btn"
          onClick={onRetry}
          disabled={isRetrying || isWaitingForRetry}
        >
          {/* Candidate D has the seconds beside it already. */}
          {isRetrying ? "..." : isWaitingForRetry && !candidateD ? `${countdown}s` : retryLabel}
        </button>
      )}
    </div>,
  );
}
