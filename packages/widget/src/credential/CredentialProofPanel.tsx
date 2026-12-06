/**
 * Credential proof (ERC-8262 0x04) section of the Activity tab, rendered only
 * while `credentialProof.live` is set. Shows the wallet's attestation as an
 * oracle receipt (`OracleReceipt`) and offers one action: prove (or renew)
 * the credential. When the settings offer more than one proof or
 * jurisdiction, a compact choice picks them (0x04 first; 0x09 reads
 * `Compliance (2 of 3 providers)`). The transaction waits for an explicit
 * confirm (`CredentialSubmitNotice`).
 */

import { useEffect, useId, useState } from "react";

import { CredentialSubmitNotice } from "./CredentialSubmitNotice.js";
import {
  complianceSubmitNotice,
  credentialTags,
  isTestnet,
  jurisdictionLabel,
  proofChoiceLabel,
  submitNotice,
  unsentNote,
  type SubmitNotice,
} from "./disclosure.js";
import { multiProviderFloor, type PanelProofType } from "./flow.js";
import type { CredentialProofConfig } from "./settings.js";
import {
  credentialRefusalNotice,
  credentialSummary,
  proofNoun,
  type CredentialRefusalNotice,
} from "./summary.js";
import { credentialProofChain } from "../wagmi.js";
import {
  ReceiptAnnouncer,
  ReceiptCardView,
  ReceiptLine,
  type ReceiptRenew,
} from "./OracleReceipt.js";
import { receiptView } from "./receiptView.js";
import {
  useCredentialProof,
  type CredentialPhase,
  type PendingProof,
  type ProofChoice,
} from "./useCredentialProof.js";

const NETWORK_LABELS: Record<number, string> = {
  84532: "Base Sepolia",
  11155111: "Ethereum Sepolia",
};

/** The action button is hidden while the confirm card is up. */
const PHASE_COPY: Record<Exclude<CredentialPhase, "idle" | "confirming">, string> = {
  switching: "Switching network...",
  requesting: "Sign the request in your wallet...",
  proving: "Proving in your browser...",
  submitting: "Confirm the transaction in your wallet...",
};

function formatClock(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString(undefined, { timeStyle: "short" });
}

/** Re-render every `ms` while `active` (the proving clock), returning device milliseconds. */
function useNow(active: boolean, ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [active, ms]);
  return now;
}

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

/** The proof and jurisdiction pickers; nothing when there is one of each. */
function ProofChoiceRow({
  settings,
  choice,
  disabled,
  onChange,
}: {
  settings: CredentialProofConfig;
  choice: ProofChoice;
  disabled: boolean;
  onChange: (choice: ProofChoice) => void;
}) {
  const providerCount = settings.deployment.providers.length;
  if (settings.proofTypes.length < 2 && settings.jurisdictionIds.length < 2) return null;
  return (
    <div className="credential-proof-choice">
      {settings.proofTypes.length > 1 && (
        <select
          aria-label="Proof"
          value={choice.proofType}
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...choice, proofType: Number(event.target.value) as PanelProofType })
          }
        >
          {settings.proofTypes.map((type) => (
            <option key={type} value={type}>
              {proofChoiceLabel(type, multiProviderFloor(choice.jurisdictionId), providerCount)}
            </option>
          ))}
        </select>
      )}
      {settings.jurisdictionIds.length > 1 && (
        <select
          aria-label="Jurisdiction"
          value={choice.jurisdictionId}
          disabled={disabled}
          onChange={(event) => onChange({ ...choice, jurisdictionId: Number(event.target.value) })}
        >
          {settings.jurisdictionIds.map((id) => (
            <option key={id} value={id}>
              {jurisdictionLabel(id)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function pendingNotice(
  pending: PendingProof,
  input: {
    network: string;
    testnet: boolean;
    jurisdictionId: number;
    providerCount: number;
  },
): SubmitNotice {
  const common = {
    ...input,
    proofTimestamp: pending.proofTimestamp,
    sendBy: pending.sendBy,
    formatTime: formatClock,
  };
  return pending.proofType === 9
    ? complianceSubmitNotice({
        ...common,
        submitter: pending.signals.submitter,
        signers: pending.signals.signers,
        thresholdM: pending.signals.thresholdM,
      })
    : submitNotice({ ...common, credential: pending.credential });
}

export interface CredentialProofPanelProps {
  settings: CredentialProofConfig;
  /** What the server says a valid proof unlocks (`unlocks.ts`), or null. */
  unlocks?: readonly string[] | null;
  /** Xochi's `TRUST_ECONOMICS_LIVE`: whether a proof can change fees at all. */
  trustEconomicsLive?: boolean;
}

export function CredentialProofPanel({
  settings,
  unlocks = null,
  trustEconomicsLive = false,
}: CredentialProofPanelProps) {
  const [choice, setChoice] = useState<ProofChoice>(() => ({
    proofType: settings.proofTypes[0] ?? 4,
    jurisdictionId: settings.jurisdictionId,
  }));
  const state = useCredentialProof(settings, choice);
  const providerCount = settings.deployment.providers.length;
  const network = NETWORK_LABELS[settings.deployment.chainId] ?? settings.deployment.network;
  const busy = state.phase !== "idle";
  const chain = credentialProofChain();
  const testnet = isTestnet(chain);
  const [expanded, setExpanded] = useState(false);
  const cardId = useId();
  const now = useNow(state.phase === "proving", 100);
  const tags = credentialTags({
    network,
    testnet,
    lastCredential: choice.proofType === 4 ? state.lastCredential : null,
  });
  const { waiting } = state;

  const { summary, refreshError, action } = credentialSummary({
    proof: proofNoun(choice.proofType, multiProviderFloor(choice.jurisdictionId), providerCount),
    refused: state.refused,
    status: state.status,
    statusError: state.statusError,
    checkedAt: state.checkedAt,
    network,
    formatTime,
  });
  const view = state.refused
    ? { line: null, card: null }
    : receiptView({
        proofType: choice.proofType,
        jurisdictionId: choice.jurisdictionId,
        providerCount,
        status: state.status,
        phase: state.phase,
        phaseElapsedMs: Math.max(0, now - state.phaseStartedMs),
        checkedAt: state.checkedAt,
        network,
        testnet,
        oracle: settings.deployment.contracts.ERC8262Oracle,
        explorerUrl: chain?.blockExplorers?.default.url.replace(/\/+$/, "") ?? null,
        record: state.record,
        recordError: state.recordError,
        providerNames: settings.providerNames,
        unlocks,
        trustEconomicsLive,
        formatTime,
      });
  // Renew lives in the card while the proof is valid and not due; otherwise
  // the action is the section's own button, visible without expanding.
  const inCard = state.status?.state === "valid" && !state.status.renewDue;
  const renew: ReceiptRenew | null =
    inCard && action !== null && state.phase !== "confirming"
      ? { label: action, disabled: busy || waiting, onClick: () => void state.prove() }
      : null;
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
      {/* State changes, read once each: the line itself ticks (seconds, minutes). */}
      <ReceiptAnnouncer text={view.line?.announce ?? summary} />
      <div className="section-header">
        {view.line === null ? (
          <div className="section-title">Credential</div>
        ) : (
          <ReceiptLine
            line={view.line}
            cardId={view.card === null ? null : cardId}
            expanded={expanded}
            onToggle={() => setExpanded((open) => !open)}
          />
        )}
        {tags.length > 0 && (
          <span className="credential-proof-tags">
            {tags.map((tag) => (
              <span key={tag} className="credential-proof-tag">
                {tag}
              </span>
            ))}
          </span>
        )}
      </div>
      <ProofChoiceRow
        settings={settings}
        choice={choice}
        disabled={busy}
        onChange={(next) => {
          setChoice(next);
          setExpanded(false);
        }}
      />
      {view.line === null && <p className="credential-proof-status">{summary}</p>}
      {expanded && view.card !== null && view.line !== null && (
        <ReceiptCardView
          card={view.card}
          id={cardId}
          tone={view.line.tone}
          renew={renew}
          onRetry={state.retryRecord}
        />
      )}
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
      {action !== null && !inCard && state.phase !== "confirming" && (
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={busy || waiting}
          onClick={() => void state.prove()}
        >
          {busy
            ? PHASE_COPY[state.phase as Exclude<CredentialPhase, "idle" | "confirming">]
            : action}
        </button>
      )}
      {state.pending !== null && (
        <CredentialSubmitNotice
          notice={pendingNotice(state.pending, {
            network,
            testnet,
            jurisdictionId: choice.jurisdictionId,
            providerCount,
          })}
          onConfirm={() => state.answerSubmit(true)}
          onDecline={() => state.answerSubmit(false)}
        />
      )}
      {state.unsent !== null &&
        (choice.proofType === 9
          ? state.lastSignals !== null && (
              <p className="credential-proof-note">
                {unsentNote(state.unsent, { signers: state.lastSignals.signers })}
              </p>
            )
          : state.lastCredential !== null && (
              <p className="credential-proof-note">
                {unsentNote(state.unsent, state.lastCredential.providerId)}
              </p>
            ))}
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
