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
import { WORLD_ID_USED_LINE } from "./worldIdRefusal.js";

/**
 * The proof the section offers, as its copy names it: `noun` in sentences
 * ("Your compliance proof ..."), `label` on the prove button ("Prove
 * compliance (2 of 3)").
 */
export interface ProofNoun {
  noun: string;
  label: string;
}

/** 0x04 is the credential; 0x09 names its M of N (`Prove compliance (2 of 3)`). */
export function proofNoun(proofType: 4 | 9, thresholdM: number, providerCount: number): ProofNoun {
  return proofType === 4
    ? { noun: "credential", label: "credential" }
    : {
        noun: "compliance",
        label: `compliance (${String(thresholdM)} of ${String(providerCount)})`,
      };
}

const CREDENTIAL: ProofNoun = proofNoun(4, 0, 0);

export interface CredentialSummaryInput {
  /** The chosen proof (`proofNoun`); the credential (0x04) when absent. */
  proof?: ProofNoun;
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
  const { noun, label } = input.proof ?? CREDENTIAL;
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
      ? { summary: `Checking your ${noun}...`, note: null, refreshError: null, action: null }
      : {
          summary: `Could not check your ${noun}.`,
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
        summary: `No ${noun} proof on ${network} yet.`,
        note: null,
        refreshError,
        action: `Prove ${label}`,
      };
    case "expired":
      return {
        summary: `Your ${noun} proof expired ${formatTime(status.expiresAt)}.`,
        note: null,
        refreshError,
        action: "Renew",
      };
    case "revoked":
      return {
        summary: `Your ${noun} proof on ${network} was revoked.`,
        note: `Prove your ${noun} again to be verified.`,
        refreshError,
        action: `Prove ${label} again`,
      };
    case "invalid":
      return {
        summary: `Your ${noun} proof on ${network} is not valid.`,
        note: `Prove your ${noun} again to be verified.`,
        refreshError,
        action: `Prove ${label} again`,
      };
    case "valid": {
      const left = checkedAt === null ? null : status.expiresAt - checkedAt;
      return {
        summary:
          `Verified on ${network} until ${formatTime(status.expiresAt)}` +
          (left === null ? "." : ` (${formatRemaining(left)} left).`),
        note: status.renewDue ? "Expires soon: renew to stay verified." : null,
        refreshError,
        // Renewable any time: each renewal is a new public record.
        action: "Renew",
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
  /** For support: a short label, the issuer's code and the HTTP status. */
  detail: string;
  /**
   * `wait`: retrying can succeed (yellow; the action stays, disabled with
   * `retry` until then). `hard`: retrying from here cannot (red; the action is
   * hidden).
   */
  tone: "wait" | "hard";
  /** When to retry, for the disabled action (`after 5:03 AM`); null when the issuer gave no time. */
  retry: string | null;
}

/** Waits up to these lengths read as words, not as a clock time. */
const FEW_SECONDS_MS = 10_000;
const ABOUT_A_MINUTE_MS = 90_000;

/**
 * When to retry, never early: a clock time is rounded up to the next whole
 * minute, since the panel shows hours and minutes only.
 */
function retryPhrase(retryAtMs: number, nowMs: number, formatTime: (s: number) => string): string {
  const wait = retryAtMs - nowMs;
  if (wait <= FEW_SECONDS_MS) return "in a few seconds";
  if (wait <= ABOUT_A_MINUTE_MS) return "in a minute";
  return `after ${formatTime(Math.ceil(retryAtMs / 60_000) * 60)}`;
}

/** A short label per code for the support line, ahead of the raw code. */
const REFUSAL_LABELS: Record<CredentialRefusal["code"], string> = {
  RATE_LIMITED_IP_DAILY_NEW_HOLDER: "Daily limit",
  RATE_LIMITED_IP: "Rate limit",
  RATE_LIMITED_REJECTS: "Rate limit",
  RATE_LIMITED_HOLDER: "Rate limit",
  RATE_LIMITED_GLOBAL: "At capacity",
  RATE_LIMITED: "Rate limit",
  ISSUER_BUSY: "Busy",
  ISSUER_FULL: "Full",
  UNAVAILABLE: "Unavailable",
  PROVIDER_UNAVAILABLE: "Providers down",
  INTERNAL: "Issuer error",
  REQUEST_EXPIRED: "Expired",
  NONCE_REPLAYED: "Replayed",
  BAD_SIGNATURE: "Bad signature",
  WRONG_DEPLOYMENT: "Wrong chain",
  WRONG_ISSUER: "Wrong issuer",
  ORIGIN_NOT_ALLOWED: "Site not allowed",
  NOT_FOUND: "Wrong address",
  CLIENT_ADDRESS_MISSING: "No client address",
  MALFORMED: "Bad request",
  WORLD_ID_INVALID: "Not verified",
  WORLD_ID_EXPIRED: "Expired",
  WORLD_ID_ALREADY_USED: "Already used",
  WORLD_ID_REQUIRED: "Verify first",
  WORLD_ID_UNAVAILABLE: "World down",
  UNKNOWN: "Refused",
};

/** Refusals no retry from this wallet, site and deployment can fix. */
const HARD_REFUSALS = new Set<CredentialRefusal["code"]>([
  "BAD_SIGNATURE",
  "WRONG_DEPLOYMENT",
  "ORIGIN_NOT_ALLOWED",
  "NOT_FOUND",
  "CLIENT_ADDRESS_MISSING",
  "MALFORMED",
  "WORLD_ID_ALREADY_USED",
  "WORLD_ID_REQUIRED",
]);

/**
 * The copy for an issuer refusal: one short sentence per code; the raw code
 * stays in `detail` for support, after a short label. A retry time the issuer
 * gave is in the sentence and on the disabled action (`retry`).
 */
export function credentialRefusalNotice(
  input: CredentialRefusalNoticeInput,
): CredentialRefusalNotice {
  const { refusal, retryAtMs, nowMs, network, formatTime } = input;
  const retry =
    retryAtMs === null || retryAtMs <= nowMs ? null : retryPhrase(retryAtMs, nowMs, formatTime);
  const retryAt = retry?.replace(/^after /, "at ") ?? null;
  const again = (what: string, fallback: string): string =>
    `${what}; try again ${retry ?? fallback}.`;
  const message = ((): string => {
    switch (refusal.code) {
      case "RATE_LIMITED_IP_DAILY_NEW_HOLDER":
        return retryAt === null
          ? "Daily limit reached on your network. Try again tomorrow."
          : `Daily limit reached on your network. Try again ${retryAt}.`;
      case "RATE_LIMITED_IP":
        return retryAt === null
          ? "Limit reached on your network. Try again in an hour."
          : `Limit reached on your network. Try again ${retryAt}.`;
      case "RATE_LIMITED_REJECTS":
        return again("Too many failed requests from your network", "later");
      case "RATE_LIMITED_HOLDER":
        return again("Too many requests for this wallet", "later");
      case "RATE_LIMITED_GLOBAL":
        return again("The credential service is at capacity", "later");
      case "RATE_LIMITED":
        return again("Too many requests", "later");
      case "ISSUER_BUSY":
        return again("The credential service is busy", "in a few seconds");
      case "ISSUER_FULL":
        return "The credential service has no room for new wallets; try again later.";
      case "UNAVAILABLE":
        return again("The credential service is unavailable", "later");
      case "PROVIDER_UNAVAILABLE":
        return again("Too few providers could sign", "later");
      case "INTERNAL":
        return "The credential service failed to issue; try again.";
      case "REQUEST_EXPIRED":
        return "The request expired before it arrived; try again.";
      case "NONCE_REPLAYED":
        return "This request was already used; try again.";
      case "BAD_SIGNATURE":
        return "The signature is not from the connected wallet.";
      case "WRONG_DEPLOYMENT":
        return `The credential service does not serve ${network}.`;
      case "WRONG_ISSUER":
        return "The request named another credential service; reload and try again.";
      case "ORIGIN_NOT_ALLOWED":
        return "This site may not request credentials.";
      case "NOT_FOUND":
        return "The credential service address is wrong.";
      case "CLIENT_ADDRESS_MISSING":
        return "The credential service could not identify your connection.";
      case "MALFORMED":
        return "The credential service could not read the request.";
      case "WORLD_ID_INVALID":
        return "World ID did not accept this proof; verify again.";
      case "WORLD_ID_EXPIRED":
        return "The World ID request expired; verify again.";
      case "WORLD_ID_ALREADY_USED":
        return WORLD_ID_USED_LINE;
      case "WORLD_ID_REQUIRED":
        return "Verify with World ID before renewing from this service.";
      case "WORLD_ID_UNAVAILABLE":
        return again("World ID is not answering", "later");
      case "UNKNOWN":
        return again("The credential service refused the request", "later");
    }
  })();
  return {
    message,
    detail: `${REFUSAL_LABELS[refusal.code]} · ${refusal.rawCode ?? refusal.code} · HTTP ${String(refusal.status)}`,
    tone: HARD_REFUSALS.has(refusal.code) ? "hard" : "wait",
    retry,
  };
}
