/**
 * What the credential section says, as a pure function of the hook's state, so
 * every status and error case is unit-tested without a wallet.
 *
 * A status refresh that fails is always shown: before the first load it is the
 * summary; after it, a stale-status warning next to the last known status
 * (react-query keeps the previous data on a failed refetch).
 */

import type { CredentialStatus } from "./flow.js";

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
