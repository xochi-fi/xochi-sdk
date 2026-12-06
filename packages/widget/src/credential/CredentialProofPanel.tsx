/**
 * Credential proof (ERC-8262 0x04) section of the Activity tab, rendered only
 * while `credentialProof.live` is set. Shows the wallet's attestation status
 * and expiry and offers one action: prove (or renew) the credential. The
 * transaction waits for an explicit confirm (`CredentialSubmitNotice`).
 */

import { CredentialSubmitNotice } from "./CredentialSubmitNotice.js";
import { declinedNote, isTestnet, submitNotice } from "./disclosure.js";
import { issuerOrigin } from "./request.js";
import type { CredentialProofConfig } from "./settings.js";
import { credentialSummary } from "./summary.js";
import { useCredentialProof, type CredentialPhase } from "./useCredentialProof.js";

const NETWORK_LABELS: Record<number, string> = {
  84532: "Base Sepolia",
  11155111: "Ethereum Sepolia",
};

const PHASE_COPY: Record<Exclude<CredentialPhase, "idle">, string> = {
  switching: "Switching network...",
  requesting: "Sign the credential request in your wallet...",
  proving: "Proving in your browser...",
  confirming: "Review the proof below",
  submitting: "Confirm the transaction in your wallet...",
};

function formatTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function CredentialProofPanel({ settings }: { settings: CredentialProofConfig }) {
  const state = useCredentialProof(settings);
  const network = NETWORK_LABELS[settings.deployment.chainId] ?? settings.deployment.network;
  const busy = state.phase !== "idle";
  const testnet = isTestnet(settings.deployment.chainId);

  const { summary, note, refreshError, action } = credentialSummary({
    refused: state.refused,
    status: state.status,
    statusError: state.statusError,
    checkedAt: state.checkedAt,
    network,
    formatTime,
  });

  return (
    <section className="credential-proof" aria-label="Credential proof">
      <div className="section-header">
        <div className="section-title">Credential</div>
        {testnet && (
          <span className="credential-proof-tags">
            <span className="credential-proof-tag">{network} testnet</span>
            <span className="credential-proof-tag">Test credential</span>
          </span>
        )}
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
      {action !== null && state.phase !== "confirming" && (
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={busy}
          onClick={() => void state.prove()}
        >
          {busy ? PHASE_COPY[state.phase as Exclude<CredentialPhase, "idle">] : action}
        </button>
      )}
      {state.pendingCredential !== null && (
        <CredentialSubmitNotice
          notice={submitNotice({
            network,
            chainId: settings.deployment.chainId,
            issuerHost: new URL(issuerOrigin(settings.issuerUrl)).host,
            credential: state.pendingCredential,
          })}
          onConfirm={() => state.answerSubmit(true)}
          onDecline={() => state.answerSubmit(false)}
        />
      )}
      {state.declined && <p className="credential-proof-note">{declinedNote(network)}</p>}
      {state.lastProveMs !== null && (
        <p className="credential-proof-note">
          Proved in {(state.lastProveMs / 1000).toFixed(1)} s on this device.
        </p>
      )}
      {state.error && (
        <div className="credential-proof-error" role="alert">
          {state.error}
        </div>
      )}
    </section>
  );
}
