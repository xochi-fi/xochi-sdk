/**
 * What the credential section says, as a pure function of the hook's state, so
 * every status, error and issuer refusal is unit-tested without a wallet.
 *
 * A status refresh that fails is always shown: before the first load it is the
 * summary; after it, a stale-status warning next to the last known status
 * (react-query keeps the previous data on a failed refetch).
 */

import type { CredentialStatus } from "./flow.js";
import type { CredentialRefusal } from "./request.js";

export interface CredentialSummaryInput {
  refused: boolean;
  status: CredentialStatus | undefined;
  /** The latest status refresh error, if the latest refresh failed. */
  statusError: string | null;
  /** Chain seconds the shown status was judged at. */
  checkedAt: number | null;
  network: string;
  formatTime: (seconds: number) => string;
}

export interface CredentialSummary {
  summary: string;
  /** Shown under the summary (renewal hint). */
  note: string | null;
  /** Shown as an error with a retry (status refresh failure). */
  refreshError: string | null;
  /** Label of the prove action, or null when there is nothing to prove. */
  action: string | null;
}

export function formatRemaining(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? `${String(hours)} h ${String(minutes)} min` : `${String(minutes)} min`;
}

export function credentialSummary(input: CredentialSummaryInput): CredentialSummary {
  const { status, statusError, checkedAt, network, formatTime } = input;
  if (input.refused) {
    return {
      summary:
        "Credential proofs need a wallet connected in the widget; this site's wallet cannot be used.",
      note: null,
      refreshError: null,
      action: null,
    };
  }
  if (status === undefined) {
    return statusError === null
      ? { summary: "Checking your credential...", note: null, refreshError: null, action: null }
      : {
          summary: "Could not check your credential.",
          note: null,
          refreshError: statusError,
          action: null,
        };
  }
  const refreshError =
    statusError === null
      ? null
      : `Could not refresh: ${statusError}. Showing the status as of ${
          checkedAt === null ? "the last check" : formatTime(checkedAt)
        }.`;
  switch (status.state) {
    case "none":
      return {
        summary: `No credential proof on ${network} yet.`,
        note: null,
        refreshError,
        action: "Prove credential",
      };
    case "expired":
      return {
        summary: `Your credential proof expired ${formatTime(status.expiresAt)}.`,
        note: null,
        refreshError,
        action: "Renew",
      };
    case "revoked":
      return {
        summary: `Your credential proof on ${network} was revoked.`,
        note: "Prove your credential again to be verified.",
        refreshError,
        action: "Prove again",
      };
    case "invalid":
      return {
        summary: `Your credential proof on ${network} is not valid.`,
        note: "Prove your credential again to be verified.",
        refreshError,
        action: "Prove again",
      };
    case "valid": {
      const left = checkedAt === null ? null : status.expiresAt - checkedAt;
      return {
        summary:
          `Verified on ${network} until ${formatTime(status.expiresAt)}` +
          (left === null ? "." : ` (${formatRemaining(left)} left).`),
        note: status.renewDue ? "Expires soon: renew to stay verified." : null,
        refreshError,
        action: status.renewDue ? "Renew" : null,
      };
    }
  }
}

export interface CredentialRefusalNoticeInput {
  refusal: CredentialRefusal;
  /** Device milliseconds from which a retry may succeed, when the issuer said. */
  retryAtMs: number | null;
  /** Device milliseconds now. */
  nowMs: number;
  network: string;
  formatTime: (seconds: number) => string;
}

export interface CredentialRefusalNotice {
  /** What happened and what the user can do, in plain language. */
  message: string;
  /** For support: the issuer's code and HTTP status. */
  detail: string;
}

/** A wait this short reads better as "in a minute" than as a clock time. */
const SHORT_WAIT_MS = 90_000;

/**
 * The copy for an issuer refusal. Each code says what happened and what the
 * user can do; the raw code stays in `detail` for support.
 */
export function credentialRefusalNotice(
  input: CredentialRefusalNoticeInput,
): CredentialRefusalNotice {
  const { refusal, retryAtMs, nowMs, network, formatTime } = input;
  const retry =
    retryAtMs === null
      ? null
      : retryAtMs - nowMs <= SHORT_WAIT_MS
        ? "in a minute"
        : `after ${formatTime(Math.ceil(retryAtMs / 1_000))}`;
  const tryAgain = (fallback: string): string => `Try again ${retry ?? fallback}.`;
  const message = ((): string => {
    switch (refusal.code) {
      case "RATE_LIMITED_IP_DAILY_NEW_HOLDER":
        return `Too many new credentials from your network today. ${tryAgain("tomorrow")}`;
      case "RATE_LIMITED_IP":
        return `Too many credential requests from your network. ${tryAgain("later")}`;
      case "RATE_LIMITED_REJECTS":
        return `Too many failed credential requests from your network. ${tryAgain("later")}`;
      case "RATE_LIMITED_HOLDER":
        return `Too many credential requests for this wallet. ${tryAgain("later")}`;
      case "RATE_LIMITED_GLOBAL":
        return `The credential service is handling too many requests. ${tryAgain("later")}`;
      case "RATE_LIMITED":
        return `Too many credential requests. ${tryAgain("later")}`;
      case "ISSUER_BUSY":
        return `The credential service is busy; try again ${retry ?? "in a minute"}.`;
      case "ISSUER_FULL":
        return "The credential service has no room for new wallets right now. Try again later: room frees up as unused credentials lapse.";
      case "UNAVAILABLE":
        return `The credential service is unavailable right now. ${tryAgain("later")}`;
      case "INTERNAL":
        return "The credential service failed while issuing your credential. Try again; if it keeps failing, contact support.";
      case "REQUEST_EXPIRED":
        return "Your request took too long to reach the credential service. Try again and approve the signature promptly.";
      case "NONCE_REPLAYED":
        return "This request was already used. Try again to send a fresh one.";
      case "BAD_SIGNATURE":
        return "The signature did not come from the connected wallet. Check which wallet signs, then try again.";
      case "WRONG_DEPLOYMENT":
        return `The credential service does not serve ${network}. Contact the site's operator.`;
      case "WRONG_ISSUER":
        return "The request named a different credential service. Reload the page and try again; if it keeps failing, contact the site's operator.";
      case "ORIGIN_NOT_ALLOWED":
        return "This site is not allowed to request credentials from the credential service. Contact the site's operator.";
      case "NOT_FOUND":
        return "The credential service address is misconfigured. Contact the site's operator.";
      case "CLIENT_ADDRESS_MISSING":
        return "The credential service could not identify your connection. Try again later; if it keeps failing, contact support.";
      case "MALFORMED":
        return "The credential service could not read the request. Reload the page and try again; if it keeps failing, contact support.";
      case "UNKNOWN":
        return `The credential service refused the request. ${tryAgain("later")}`;
    }
  })();
  return {
    message,
    detail: `Code ${refusal.rawCode ?? refusal.code} (HTTP ${String(refusal.status)})`,
  };
}
