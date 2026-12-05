/**
 * Credential proof (ERC-8262 0x04) section of the Activity tab, rendered only
 * while `credentialProof.live` is set. Shows the wallet's attestation status
 * and expiry and offers one action: prove (or renew) the credential.
 */

import type { CredentialProofConfig } from "./settings.js";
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

function formatRemaining(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? `${String(hours)} h ${String(minutes)} min` : `${String(minutes)} min`;
}

export function CredentialProofPanel({ settings }: { settings: CredentialProofConfig }) {
  const state = useCredentialProof(settings);
  const network = NETWORK_LABELS[settings.deployment.chainId] ?? settings.deployment.network;
  const busy = state.phase !== "idle";
  const { status, checkedAt } = state;

  let summary: string;
  let action: string | null;
  if (state.refused) {
    summary =
      "Credential proofs need a wallet connected in the widget; this site's wallet cannot be used.";
    action = null;
  } else if (status === undefined) {
    summary = state.statusError ?? "Checking your credential...";
    action = null;
  } else if (status.state === "none") {
    summary = `No credential proof on ${network} yet.`;
    action = "Prove credential";
  } else if (status.state === "expired") {
    summary = `Your credential proof expired ${formatTime(status.expiresAt)}.`;
    action = "Renew";
  } else {
    const left = checkedAt === null ? null : status.expiresAt - checkedAt;
    summary =
      `Verified on ${network} until ${formatTime(status.expiresAt)}` +
      (left === null ? "." : ` (${formatRemaining(left)} left).`);
    action = status.renewDue ? "Renew" : null;
  }

  return (
    <section className="credential-proof" aria-label="Credential proof">
      <div className="section-header">
        <div className="section-title">Credential</div>
      </div>
      <p className="credential-proof-status" role="status">
        {summary}
      </p>
      {status?.state === "valid" && status.renewDue && (
        <p className="credential-proof-note">Expires soon: renew to stay verified.</p>
      )}
      {action !== null && (
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={busy}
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
      {state.error && <div className="credential-proof-error">{state.error}</div>}
    </section>
  );
}
