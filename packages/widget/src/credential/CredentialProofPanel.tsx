/**
 * Credential proof (ERC-8262 0x04) section of the Activity tab, rendered only
 * while `credentialProof.live` is set. Top to bottom:
 *
 *     Credential                              [Base Sepolia testnet]
 *     [ Credential ][ Compliance 2 of 3 ][ EU v ]
 *     [ok] Test (no KYC) - Provider 1               23h 59m
 *     Oracle record: wallet and provider public, ...   what it reveals [v]
 *     (card)
 *     [ Prove credential ]
 *
 * With both testnets set, the chain chip is a menu (`[ Base Sepolia v ]`),
 * styled as the jurisdiction's. The proof choice shows only when the
 * settings offer more than one proof or jurisdiction; its labels are fixed
 * (`proofChoiceLabel`), the chosen jurisdiction's own M of N is in the card.
 * Renew is the action whenever the proof is valid. The transaction waits for an
 * explicit confirm (`CredentialSubmitNotice`), during which the card is
 * closed. `CredentialProofView` is the hook-free layout; the panel feeds it
 * `useCredentialProof`. `look` "candidate-d" (a test hook; `look.ts`) sets
 * `data-style` on the section for its stylesheet and opens the confirm
 * step's reveal list; nothing else differs.
 */

import { useEffect, useId, useMemo, useState } from "react";
import type { Chain } from "viem";
import { useAccount } from "wagmi";

import { CredentialSubmitNotice } from "./CredentialSubmitNotice.js";
import { InfoTip, useSharedTip } from "./SharedTip.js";
import {
  chainChip,
  complianceSubmitNotice,
  isTestnet,
  jurisdictionLabel,
  proofChoiceLabel,
  proofChoiceTip,
  submitNotice,
  unsentNote,
  type SubmitNotice,
} from "./disclosure.js";
import { choiceThreshold, multiProviderFloor, type PanelProofType } from "./flow.js";
import { forChain, type CredentialProofConfig } from "./settings.js";
import {
  credentialRefusalNotice,
  credentialSummary,
  proofNoun,
  type CredentialRefusalNotice,
} from "./summary.js";
import { credentialProofChain } from "../wagmi.js";
import type { WidgetLook } from "../look.js";
import {
  ReceiptAnnouncer,
  ReceiptCardView,
  ReceiptLine,
  ReceiptRecordToggle,
} from "./OracleReceipt.js";
import { receiptView } from "./receiptView.js";
import { issuerOrigin } from "./request.js";
import { useRefusalLock, type RefusalLock } from "./useRefusalLock.js";
import {
  useCredentialProof,
  type CredentialProofState,
  type PendingProof,
  type ProofChoice,
} from "./useCredentialProof.js";

export const NETWORK_LABELS: Record<number, string> = {
  84532: "Base Sepolia",
  11155111: "Ethereum Sepolia",
};

/** A device clock time: `9:40 PM`. */
export function formatClock(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString(undefined, { timeStyle: "short" });
}

/**
 * A retry time: the clock alone when it is later today, else with the date
 * (`Dec 8, 5:03 AM`; the new-holder limit waits up to 24 h).
 */
export function formatRetry(seconds: number, nowMs: number = Date.now()): string {
  const at = new Date(seconds * 1000);
  return at.toDateString() === new Date(nowMs).toDateString()
    ? formatClock(seconds)
    : at.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

/** Re-render every `ms` while `active` (the proving clock), returning device milliseconds. */
export function useNow(active: boolean, ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [active, ms]);
  return now;
}

/** `Dec 8, 12:22 AM`: no year, so the card's Expires row stays short. */
export function formatTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * An issuer refusal: what happened, then the raw code for support. A wait is
 * yellow (the action stays, disabled until the retry time); a hard refusal is
 * red and the action is hidden.
 */
export function CredentialRefusalAlert({ notice }: { notice: CredentialRefusalNotice }) {
  return (
    <div
      className="credential-proof-refusal-box"
      data-tone={notice.tone}
      role={notice.tone === "hard" ? "alert" : "status"}
    >
      <p className="credential-proof-refusal">{notice.message}</p>
      {/* The issuer's code and status, for support: behind an (i), never in the line. */}
      <details className="credential-proof-detail">
        <summary aria-label="Details">
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10 9v5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <circle cx="10" cy="6.5" r="1" fill="currentColor" />
          </svg>
        </summary>
        {notice.detail}
      </details>
    </div>
  );
}

/**
 * The proof choice as a segmented control, the jurisdiction as a chip menu at
 * its end; nothing when there is one of each. At 360 px the 0x09 segment
 * reads `Compliance 2/3`.
 */
export function ProofChoiceRow({
  settings,
  choice,
  disabled,
  onChange,
  tips = false,
}: {
  settings: CredentialProofConfig;
  choice: ProofChoice;
  disabled: boolean;
  onChange: (choice: ProofChoice) => void;
  /** Candidate D: an (i) note on each segment and data-tip hints. */
  tips?: boolean;
}) {
  const providerCount = settings.providers.length;
  if (settings.proofTypes.length < 2 && settings.jurisdictionIds.length < 2) return null;
  const thresholdM = choiceThreshold(settings.jurisdictionIds);
  return (
    <div className="credential-proof-choice" role="group" aria-label="Proof">
      {settings.proofTypes.length > 1 &&
        settings.proofTypes.map((type) => {
          const label = proofChoiceLabel(type, thresholdM, providerCount);
          return (
            <button
              key={type}
              type="button"
              className="credential-proof-segment"
              aria-pressed={choice.proofType === type}
              disabled={disabled}
              onClick={() => onChange({ ...choice, proofType: type })}
            >
              {type === 4 ? (
                label
              ) : (
                <>
                  <span className="credential-wide">{label}</span>
                  <span className="credential-narrow">{label.replace(/ of /, "/")}</span>
                </>
              )}
              {tips && <InfoTip text={proofChoiceTip(type, thresholdM, providerCount)} />}
            </button>
          );
        })}
      {settings.jurisdictionIds.length > 1 && (
        <select
          className="credential-proof-jurisdiction"
          aria-label="Jurisdiction"
          data-tip={tips ? "Select jurisdiction" : undefined}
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

export function pendingNotice(
  pending: PendingProof,
  input: {
    network: string;
    testnet: boolean;
    jurisdictionId: number;
    providerCount: number;
    providerNames: CredentialProofConfig["providerNames"];
    renewal: boolean;
    /** World ID's provider id where the chain sets one (`settings.worldId`). */
    worldProviderId?: string | null;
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
  /**
   * Test hook: the look whose markup to render; default classic. No
   * production caller sets it: Trade renders this panel only in the classic
   * look, and the Candidate D look shows the Trust row's own section
   * (`TrustRow.tsx`). The candidate-d markup stays covered here so the
   * credential stylesheet's selectors keep matching it.
   */
  look?: WidgetLook;
}

export function CredentialProofPanel({
  settings,
  unlocks = null,
  trustEconomicsLive = false,
  look = "classic",
}: CredentialProofPanelProps) {
  const [chainId, setChainId] = useState<number>(settings.chainId);
  const [choice, setChoice] = useState<ProofChoice>(() => ({
    proofType: settings.proofTypes[0] ?? 4,
    jurisdictionId: settings.jurisdictionId,
  }));
  const active = useMemo(() => forChain(settings, chainId), [settings, chainId]);
  // Issuer refusals outlive a chain switch (keyed by wallet and chain); the
  // rest of one chain's flow is per mount, so a chain change starts afresh.
  const { address } = useAccount();
  const refusalLock = useRefusalLock(address, active.chainId, issuerOrigin(active.issuerUrl));
  return (
    <ChainSection
      key={active.chainId}
      settings={active}
      refusalLock={refusalLock}
      choice={choice}
      onChoice={setChoice}
      onChain={setChainId}
      unlocks={unlocks}
      trustEconomicsLive={trustEconomicsLive}
      look={look}
    />
  );
}

function ChainSection({
  settings,
  refusalLock,
  choice,
  onChoice,
  onChain,
  unlocks,
  trustEconomicsLive,
  look,
}: CredentialProofPanelProps & {
  refusalLock: RefusalLock;
  choice: ProofChoice;
  onChoice: (choice: ProofChoice) => void;
  onChain: (chainId: number) => void;
}) {
  const state = useCredentialProof(settings, choice, refusalLock);
  const now = useNow(state.phase === "proving", 100);
  return (
    <CredentialProofView
      settings={settings}
      choice={choice}
      onChoice={onChoice}
      onChain={onChain}
      state={state}
      nowMs={now}
      chain={credentialProofChain(settings.chainId)}
      unlocks={unlocks}
      trustEconomicsLive={trustEconomicsLive}
      look={look}
    />
  );
}

export interface CredentialProofViewProps extends CredentialProofPanelProps {
  choice: ProofChoice;
  onChoice: (choice: ProofChoice) => void;
  /** Select another of `settings.chains`; without it no chain menu shows. */
  onChain?: (chainId: number) => void;
  state: CredentialProofState;
  /** Device milliseconds, for the proving clock. */
  nowMs: number;
  chain: Pick<Chain, "testnet" | "blockExplorers"> | undefined;
}

/** The section's layout as a function of the hook's state. */
export function CredentialProofView({
  settings,
  choice,
  onChoice,
  onChain,
  state,
  nowMs,
  chain,
  unlocks = null,
  trustEconomicsLive = false,
  look = "classic",
}: CredentialProofViewProps) {
  const providerCount = settings.providers.length;
  const network = NETWORK_LABELS[settings.deployment.chainId] ?? settings.deployment.network;
  const busy = state.phase !== "idle";
  const confirming = state.phase === "confirming";
  const testnet = isTestnet(chain);
  const chip = chainChip({ network, testnet });
  const [expanded, setExpanded] = useState(false);
  // The confirm step closes the card; it stays closed until opened again.
  useEffect(() => {
    if (confirming) setExpanded(false);
  }, [confirming]);
  const cardId = useId();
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
    ? { line: null, card: null, record: null }
    : receiptView({
        proofType: choice.proofType as PanelProofType,
        jurisdictionId: choice.jurisdictionId,
        providerCount,
        thresholdM: multiProviderFloor(choice.jurisdictionId),
        status: state.status,
        phase: state.phase,
        phaseElapsedMs: Math.max(0, nowMs - state.phaseStartedMs),
        checkedAt: state.checkedAt,
        network,
        testnet,
        oracle: settings.deployment.contracts.ERC8262Oracle,
        explorerUrl: chain?.blockExplorers?.default.url.replace(/\/+$/, "") ?? null,
        record: state.record,
        recordError: state.recordError,
        providerNames: settings.providerNames,
        worldProviderId: settings.worldId?.providerId ?? null,
        unlocks,
        trustEconomicsLive,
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
          formatTime: (seconds) => formatRetry(seconds, state.nowMs),
        });
  // A hard refusal hides the action; a wait keeps it, disabled, naming when.
  const shownAction = notice?.tone === "hard" ? null : action;
  const actionLabel =
    shownAction === null
      ? null
      : waiting && notice?.retry
        ? `${shownAction} ${notice.retry}`
        : shownAction;
  // A valid proof renews any time, through the same confirm step; the button
  // stays quiet until the renew window.
  const valid = state.status?.state === "valid";
  const quiet = state.status?.state === "valid" && !state.status.renewDue;
  const cardOpen = expanded && !confirming && view.card !== null && view.line !== null;
  const candidateD = look === "candidate-d";
  const shared = useSharedTip(candidateD);

  return (
    <section
      ref={candidateD ? shared.rootRef : undefined}
      className="credential-proof"
      aria-label="Credential proof"
      data-style={candidateD ? "candidate-d" : undefined}
    >
      {/* State changes, read once each: the line itself ticks (seconds, minutes). */}
      <ReceiptAnnouncer text={view.line?.announce ?? summary} />
      <div className="section-header">
        <div className="section-title">Credential</div>
        {settings.chains.length > 1 && onChain !== undefined ? (
          <select
            className="credential-proof-jurisdiction credential-proof-network"
            aria-label="Network"
            {...(candidateD ? { "data-tip": chip.wide } : { title: chip.wide })}
            value={settings.chainId}
            disabled={busy}
            onChange={(event) => onChain(Number(event.target.value))}
          >
            {/* Every chain offered is a testnet (settings refuse others): say so in each option. */}
            {settings.chains.map(({ chainId, deployment }) => (
              <option key={chainId} value={chainId}>
                {
                  chainChip({ network: NETWORK_LABELS[chainId] ?? deployment.network, testnet })
                    .wide
                }
              </option>
            ))}
          </select>
        ) : (
          <span
            className="credential-proof-chip"
            {...(candidateD
              ? { "data-tip": chip.wide, tabIndex: 0, role: "note", "aria-label": chip.wide }
              : { title: chip.wide })}
          >
            <span className="credential-wide">{chip.wide}</span>
            <span className="credential-narrow">{chip.narrow}</span>
          </span>
        )}
      </div>
      <ProofChoiceRow
        settings={settings}
        choice={choice}
        disabled={busy}
        tips={candidateD}
        onChange={(next) => {
          onChoice(next);
          setExpanded(false);
        }}
      />
      {view.line === null ? (
        <p className="credential-proof-status">{summary}</p>
      ) : (
        <ReceiptLine line={view.line} />
      )}
      {view.record !== null && view.card !== null && !confirming && (
        <ReceiptRecordToggle
          text={view.record}
          cardId={cardId}
          expanded={cardOpen}
          onToggle={() => setExpanded((open) => !open)}
        />
      )}
      {cardOpen && view.card !== null && view.line !== null && (
        <ReceiptCardView
          card={view.card}
          id={cardId}
          tone={view.line.tone}
          onRetry={state.retryRecord}
          tips={candidateD}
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
      {/* Above the action it is about: Prove here; a failed send's reason
          goes in the confirm step, above Send proof. */}
      {state.error && state.pending === null && (
        <div className="credential-proof-error" role="alert">
          {state.error}
        </div>
      )}
      {/* While busy the receipt line says what is happening; the action only waits. */}
      {actionLabel !== null && !confirming && (
        <button
          type="button"
          className={
            waiting && !busy
              ? "btn btn--primary btn--sm credential-proof-action credential-proof-action--wait"
              : quiet
                ? "btn btn--secondary btn--sm credential-proof-action"
                : "btn btn--primary btn--sm credential-proof-action"
          }
          disabled={busy || waiting}
          onClick={() => void state.prove()}
        >
          {actionLabel}
        </button>
      )}
      {state.pending !== null && confirming && (
        <CredentialSubmitNotice
          notice={pendingNotice(state.pending, {
            network,
            testnet,
            jurisdictionId: choice.jurisdictionId,
            providerCount,
            providerNames: settings.providerNames,
            renewal: valid,
            worldProviderId: settings.worldId?.providerId ?? null,
          })}
          onConfirm={() => state.answerSubmit(true)}
          onDecline={() => state.answerSubmit(false)}
          revealOpen={candidateD}
          error={state.error}
        />
      )}
      {state.unsent !== null &&
        (choice.proofType === 9
          ? state.lastSignals !== null && (
              <p className="credential-proof-note">
                {unsentNote(
                  state.unsent,
                  { signers: state.lastSignals.signers },
                  settings.providerNames,
                )}
              </p>
            )
          : state.lastCredential !== null && (
              <p className="credential-proof-note">
                {unsentNote(state.unsent, state.lastCredential.providerId, settings.providerNames)}
              </p>
            ))}
      {state.lastProveMs !== null && view.line?.tone !== "ok" && (
        <p className="credential-proof-note">
          Proved in {(state.lastProveMs / 1000).toFixed(1)} s on this device.
        </p>
      )}
      {notice !== null && <CredentialRefusalAlert notice={notice} />}
      {shared.element}
    </section>
  );
}
