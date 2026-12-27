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

import { useMemo, useState, useEffect, type ReactNode } from "react";
import type { StructuredError } from "@xochi/client";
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
 * Live countdown to an absolute unix-seconds `retryAfter`. Seeds from
 * computeRemaining so the first render already reflects the wait, then ticks each
 * second. Shared by ErrorDisplay and the swap result view.
 */
export function useCountdown(retryAfter?: number): number | null {
  const [remaining, setRemaining] = useState<number | null>(() => computeRemaining(retryAfter));

  useEffect(() => {
    setRemaining(computeRemaining(retryAfter));
    if (!retryAfter) return;

    const interval = setInterval(() => setRemaining(computeRemaining(retryAfter)), 1000);
    return () => clearInterval(interval);
  }, [retryAfter]);

  return remaining;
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
}: ErrorDisplayProps) {
  const errorInfo = useMemo(() => {
    if (!error) return null;
    return getErrorInfo(error, originTokens, errorCategory, quoteFailure);
  }, [error, originTokens, errorCategory, quoteFailure]);

  const countdown = useCountdown(errorInfo?.retryAfter);
  const isWaitingForRetry = countdown !== null && countdown > 0;

  if (!error || !errorInfo) return null;

  // A liquidity decline that names what this route takes replaces the generic
  // copy with one short line (and its "Use $X"), or the `0` state.
  const ceiling =
    !mayHaveMoved && errorCategory === "no_liquidity" && liquidityHintUsd !== undefined
      ? {
          title: liquidityCeilingTitle(liquidityHintUsd),
          cta: onUseLiquidityHint ? liquidityCeilingCta(liquidityHintUsd) : null,
        }
      : null;

  return (
    <div className={`error-display error-display--${errorInfo.category} ${className}`.trim()}>
      <div className="error-content">
        <span className="error-icon" aria-hidden="true">
          {(errorInfo.art || "[!]").trim()}
        </span>
        <div className="error-text">
          {/* The numeric HTTP code is kept off the title: it reads as jargon to a
              normie and SwapResult already omits it, so this stays consistent. */}
          <span className="error-title">
            {mayHaveMoved
              ? MAY_HAVE_MOVED_NOTICE.title
              : ceiling
                ? ceiling.title
                : errorInfo.message}
          </span>
          {mayHaveMoved ? (
            <span className="error-suggestion">{MAY_HAVE_MOVED_NOTICE.detail}</span>
          ) : ceiling ? null : (
            <>
              {errorInfo.reason && <span className="error-reason">{errorInfo.reason}</span>}
              {errorInfo.suggestion && (
                <span className="error-suggestion">{errorInfo.suggestion}</span>
              )}
              {notExecuted && <span className="error-suggestion">{NO_FUNDS_MOVED_NOTICE}</span>}
              {isWaitingForRetry && <span className="error-countdown">Retry in {countdown}s</span>}
            </>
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
      {onRetry && (notExecuted || errorInfo.canRetry) && !mayHaveMoved && !ceiling && (
        <button
          className="btn btn--ghost btn--sm error-retry-btn"
          onClick={onRetry}
          disabled={isRetrying || isWaitingForRetry}
        >
          {isRetrying
            ? "..."
            : isWaitingForRetry
              ? `${countdown}s`
              : notExecuted
                ? "New quote"
                : (errorInfo.retryLabel ?? "Retry")}
        </button>
      )}
    </div>
  );
}
