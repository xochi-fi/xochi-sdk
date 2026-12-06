/**
 * Credential proof (ERC-8262 0x04) section of the Activity tab, rendered only
 * while `credentialProof.live` is set. Shows the wallet's attestation status
 * and expiry and offers one action: prove (or renew) the credential.
 */

import type { CredentialProofConfig } from "./settings.js";
import {
  credentialRefusalNotice,
  credentialSummary,
  type CredentialRefusalNotice,
} from "./summary.js";
import { useCredentialProof, type CredentialPhase } from "./useCredentialProof.js";

const NETWORK_LABELS: Record<number, string> = {
  84532: "Base Sepolia",
  11155111: "Ethereum Sepolia",
};

const PHASE_COPY: Record<Exclude<CredentialPhase, "idle">, string> = {
  switching: "Switching network...",
  requesting: "Sign the credential request in your wallet...",
  proving: "Proving in your browser...",
  submitting: "Confirm the transaction in your wallet...",
};

function formatTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** An issuer refusal: what happened and what to do, then the raw code for support. */
export function CredentialRefusalAlert({ notice }: { notice: CredentialRefusalNotice }) {
  return (
    <div className="credential-proof-error" role="alert">
      <p className="credential-proof-refusal">{notice.message}</p>
      <p className="credential-proof-detail">{notice.detail}</p>
    </div>
  );
}

export function CredentialProofPanel({ settings }: { settings: CredentialProofConfig }) {
  const state = useCredentialProof(settings);
  const network = NETWORK_LABELS[settings.deployment.chainId] ?? settings.deployment.network;
  const busy = state.phase !== "idle";
  const { waiting } = state;

  const { summary, note, refreshError, action } = credentialSummary({
    refused: state.refused,
    status: state.status,
    statusError: state.statusError,
    checkedAt: state.checkedAt,
    network,
    formatTime,
  });
  const notice =
    state.refusal === null
      ? null
      : credentialRefusalNotice({
          refusal: state.refusal,
          retryAtMs: state.retryAtMs,
          nowMs: state.nowMs,
          network,
          formatTime,
        });

  return (
    <section className="credential-proof" aria-label="Credential proof">
      <div className="section-header">
        <div className="section-title">Credential</div>
      </div>
      <p className="credential-proof-status" role="status">
        {summary}
      </p>
      {note !== null && <p className="credential-proof-note">{note}</p>}
      {refreshError !== null && (
        <div className="credential-proof-error" role="alert">
          {refreshError}{" "}
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={state.refreshing}
            onClick={state.refresh}
          >
            {state.refreshing ? "Checking..." : "Check again"}
          </button>
        </div>
      )}
      {action !== null && (
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={busy || waiting}
          title={waiting && notice !== null ? notice.message : undefined}
          onClick={() => void state.prove()}
        >
          {busy ? PHASE_COPY[state.phase as Exclude<CredentialPhase, "idle">] : action}
        </button>
      )}
      {state.lastProveMs !== null && (
        <p className="credential-proof-note">
          Proved in {(state.lastProveMs / 1000).toFixed(1)} s on this device.
        </p>
      )}
      {notice !== null && <CredentialRefusalAlert notice={notice} />}
      {state.error && (
        <div className="credential-proof-error" role="alert">
          {state.error}
        </div>
      )}
    </section>
  );
}
