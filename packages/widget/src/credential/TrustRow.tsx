/**
 * Candidate D's Trust row and its picker (staging only, `panelStyle:
 * "candidate-d"`): the From wallet's ERC-8262 proof as a compact button
 * beside the order type, opening a sub-page in the token picker's pattern.
 *
 *     Market                    [stamp] Trust: Verified (H)(Z)
 *
 *     [<]  Trust · From                                0x7a3F…9c21
 *     ○ No proof · Standard tier, 0.22% fee            (none)
 *     Prove [Credential|2 of 3 signed] [EU v]
 *     Screening providers                Xochi picks 2 · change
 *     (H) Human Passport (test signer)   KYC, ...            [x]
 *     Record: wallet and providers public, ...   what it reveals
 *     [        Prove · unlocks Verified        ]
 *     Next: confirm one public, permanent record on Base Sepolia.
 *
 * The flow is the credential section's (`useCredentialProof`): the same
 * prove, confirm step, refusals and receipt; `trustRowState.ts` holds the row's
 * states. Providers are the issuer's pick today (the request names none), so
 * their checkboxes show the pick and cannot change it.
 */

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAccount } from "wagmi";

import { credentialProofChain } from "../wagmi.js";
import {
  CredentialRefusalAlert,
  formatRetry,
  formatTime,
  NETWORK_LABELS,
  pendingNotice,
  useNow,
} from "./CredentialProofPanel.js";
import { CredentialSubmitNotice } from "./CredentialSubmitNotice.js";
import { isTestnet, jurisdictionLabel, unsentNote } from "./disclosure.js";
import { choiceThreshold, multiProviderFloor, type PanelProofType } from "./flow.js";
import { ReceiptAnnouncer } from "./OracleReceipt.js";
import type { ProviderDisplay } from "./providerCatalog.js";
import { RECORD_SHARES, receiptView } from "./receiptView.js";
import { forChain, type CredentialProofConfig } from "./settings.js";
import { useSharedTip } from "./SharedTip.js";
import { credentialRefusalNotice, credentialSummary, proofNoun } from "./summary.js";
import {
  signerIds,
  trustRowView,
  PROOF_TIER,
  BASE_TIER,
  tierFee,
  type TrustRowView,
} from "./trustRowState.js";
import {
  useCredentialProof,
  type CredentialProofState,
  type ProofChoice,
} from "./useCredentialProof.js";
import { useRefusalLock } from "./useRefusalLock.js";

/** `6h`, `12m`, `<1m`: how long ago a provider signed, coarse. */
export function agoText(seconds: number): string {
  if (seconds < 60) return "<1m";
  return seconds < 3600
    ? `${String(Math.floor(seconds / 60))}m`
    : `${String(Math.floor(seconds / 3600))}h`;
}

/** `0x7a3F…9c21`. */
export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** The stamp: a document with a check (valid), a clock (expiring), or dashed (none). */
function Stamp({ state }: { state: TrustRowView["state"] }) {
  const dashed = state === "none" || state === "checking";
  return (
    <svg
      className="trust-stamp"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={dashed ? "3 3" : undefined}
      aria-hidden="true"
    >
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      {state === "valid" && <path d="m9 14 2 2 4-4" />}
      {state === "expiring" && (
        <>
          <circle cx="12" cy="14.5" r="3.5" />
          <path d="M12 13v1.8l1.1 1" />
        </>
      )}
    </svg>
  );
}

/** A provider's badge: initials in a circle, filled once it signed. */
export function ProviderBadge({
  provider,
  filled,
  size = "row",
}: {
  provider: ProviderDisplay;
  filled: boolean;
  size?: "row" | "list";
}) {
  return (
    <span className={`trust-badge trust-badge--${size}`} data-filled={filled} aria-hidden="true">
      {provider.initials}
    </span>
  );
}

/** The compact row button: stamp, `Trust:`, tier, signers' badges, and the state's tail. */
export function TrustRowButton({
  view,
  onOpen,
  buttonRef,
}: {
  view: TrustRowView;
  onOpen: () => void;
  buttonRef?: (element: HTMLButtonElement | null) => void;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="trust-row"
      data-state={view.state}
      aria-label={view.label}
      aria-haspopup="dialog"
      data-tip={view.tip.join("\n")}
      onClick={onOpen}
    >
      <Stamp state={view.state} />
      <span className="trust-row__key">Trust:</span>
      <span className="trust-row__tier">{view.state === "checking" ? "..." : view.tier}</span>
      {view.badges.length > 0 && (
        <span className="trust-row__badges">
          {view.badges.map((provider) => (
            <ProviderBadge key={provider.id} provider={provider} filled />
          ))}
        </span>
      )}
      {view.state === "expiring" && view.left !== null && (
        <span className="trust-row__left">{view.left}</span>
      )}
      {view.state === "none" && <span className="trust-row__prove">· Prove</span>}
    </button>
  );
}

export interface TrustRowProps {
  settings: CredentialProofConfig;
  unlocks?: readonly string[] | null;
  trustEconomicsLive?: boolean;
}

/**
 * The stateful row: the default chain's flow for the connected From wallet,
 * and the picker when opened. Mounted only for a connected wallet.
 */
export function TrustRow({ settings: all, trustEconomicsLive = false }: TrustRowProps) {
  const settings = useMemo(() => forChain(all, all.chainId), [all]);
  const [choice, setChoice] = useState<ProofChoice>(() => ({
    proofType: settings.proofTypes[0] ?? 4,
    jurisdictionId: settings.jurisdictionId,
  }));
  const { address } = useAccount();
  const refusalLock = useRefusalLock(address, settings.chainId);
  const state = useCredentialProof(settings, choice, refusalLock);
  const nowMs = useNow(state.phase === "proving", 100);
  const [open, setOpen] = useState(false);
  const rowButton = useRef<HTMLButtonElement | null>(null);
  const tip = useSharedTip(true, "end");
  const view = trustRowView({
    status: state.status ?? null,
    record: state.record,
    checkedAt: state.checkedAt,
    providers: settings.providers,
    feesLive: trustEconomicsLive,
  });
  // Renew re-proves what is on record.
  const recorded = state.record?.proofType;
  useEffect(() => {
    if (recorded !== undefined) setChoice((current) => ({ ...current, proofType: recorded }));
  }, [recorded]);

  return (
    <span ref={tip.rootRef} className="trust-row-wrap">
      <TrustRowButton
        view={view}
        onOpen={() => setOpen(true)}
        buttonRef={(element) => {
          rowButton.current = element;
        }}
      />
      {tip.element}
      {open && (
        <TrustPicker
          settings={settings}
          choice={choice}
          onChoice={setChoice}
          state={state}
          nowMs={nowMs}
          holder={address ?? null}
          trustEconomicsLive={trustEconomicsLive}
          onBack={() => {
            setOpen(false);
            rowButton.current?.focus();
          }}
        />
      )}
    </span>
  );
}

export interface TrustPickerProps {
  settings: CredentialProofConfig;
  choice: ProofChoice;
  onChoice: (choice: ProofChoice) => void;
  state: CredentialProofState;
  nowMs: number;
  holder: string | null;
  trustEconomicsLive?: boolean;
  onBack: () => void;
  /** Render in place instead of a portal (screenshots, tests). */
  inline?: boolean;
}

/** The picker sub-page: no proof (choose and prove) or a proof (receipt and renew). */
export function TrustPicker({
  settings,
  choice,
  onChoice,
  state,
  nowMs,
  holder,
  trustEconomicsLive = false,
  onBack,
  inline = false,
}: TrustPickerProps) {
  const titleId = useId();
  const revealId = useId();
  const back = useRef<HTMLButtonElement | null>(null);
  const [revealOpen, setRevealOpen] = useState(false);
  const tip = useSharedTip(true);
  useEffect(() => {
    back.current?.focus();
  }, []);

  const chain = credentialProofChain(settings.chainId);
  const network = NETWORK_LABELS[settings.deployment.chainId] ?? settings.deployment.network;
  const testnet = isTestnet(chain);
  const providerCount = settings.deployment.providers.length;
  const thresholdM = multiProviderFloor(choice.jurisdictionId);
  const busy = state.phase !== "idle";
  const confirming = state.phase === "confirming";
  const row = trustRowView({
    status: state.status ?? null,
    record: state.record,
    checkedAt: state.checkedAt,
    providers: settings.providers,
    feesLive: trustEconomicsLive,
  });
  const proven = row.state === "valid" || row.state === "expiring";
  const receipt = state.refused
    ? { line: null, card: null, record: null }
    : receiptView({
        proofType: choice.proofType as PanelProofType,
        jurisdictionId: choice.jurisdictionId,
        providerCount,
        thresholdM,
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
        unlocks: null,
        trustEconomicsLive,
        formatTime,
      });
  const { summary } = credentialSummary({
    proof: proofNoun(choice.proofType, thresholdM, providerCount),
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
          formatTime: (seconds) => formatRetry(seconds, state.nowMs),
        });
  const hard = notice?.tone === "hard";
  const waitLabel = state.waiting && notice?.retry ? notice.retry : null;
  const signed = new Set(signerIds(state.record));
  // Xochi's pick before a proof: the issuer chooses; shown as the first M
  // (0x09) or the first provider (0x04) of the deployment.
  const pickCount = choice.proofType === 9 ? thresholdM : 1;
  const picked = new Set(settings.providers.slice(0, pickCount).map((provider) => provider.id));
  const fraction = receipt.card?.expires.fraction ?? 0;
  const ago =
    state.status?.state === "valid" && state.checkedAt !== null
      ? `${agoText(state.checkedAt - state.status.recordedAt)} ago`
      : null;
  const shares = RECORD_SHARES[choice.proofType === 9 ? 9 : 4];

  const strip = proven ? (
    <div className="trust-strip" data-state={row.state}>
      <div className="trust-strip__line">
        <span className="trust-strip__state">
          {row.state === "expiring"
            ? `! ${PROOF_TIER} · ends in ${row.left ?? ""}`
            : `✓ ${PROOF_TIER} · ${receipt.card?.expires.left ?? ""}`}
        </span>
        <span className="trust-strip__chain">{network}</span>
      </div>
      <span
        className="trust-strip__bar"
        role="meter"
        aria-label="Time left"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
      >
        <span style={{ width: `${String(fraction * 100)}%` }} />
      </span>
    </div>
  ) : (
    <div className="trust-strip" data-state={busy ? "busy" : "none"}>
      <div className="trust-strip__line">
        {busy && receipt.line !== null ? (
          <span className="trust-strip__state">
            {receipt.line.mark} {receipt.line.claim}
            {receipt.line.tail !== null ? ` · ${receipt.line.tail}` : ""}
          </span>
        ) : (
          <span className="trust-strip__state">
            <span aria-hidden="true">○ </span>
            {`No proof · ${BASE_TIER} tier${trustEconomicsLive ? `, ${tierFee(BASE_TIER)} fee` : ""}`}
          </span>
        )}
      </div>
    </div>
  );

  const providers = (
    <section className="trust-providers" aria-labelledby={`${titleId}-providers`}>
      <div className="trust-section-head">
        <h3 id={`${titleId}-providers`} className="trust-label">
          Screening providers
        </h3>
        {!proven && (
          <span className="trust-pick">
            Xochi picks {pickCount} ·{" "}
            <button
              type="button"
              className="trust-link"
              aria-disabled="true"
              data-tip="The issuer picks providers for now"
              onClick={(event) => event.preventDefault()}
            >
              change
            </button>
          </span>
        )}
      </div>
      <ul className="trust-provider-list">
        {settings.providers.map((provider) => {
          const isSigned = signed.has(provider.id);
          const on = proven ? isSigned : picked.has(provider.id);
          const nameLine = (
            <span className="trust-provider__nameline">
              <span className="trust-provider__name">{provider.name}</span>
              {provider.testSigner && <span className="trust-provider__tag">test signer</span>}
            </span>
          );
          return (
            <li key={provider.id} className="trust-provider" data-on={on}>
              {proven ? (
                <div className="trust-provider__row">
                  <ProviderBadge provider={provider} filled={isSigned} size="list" />
                  <span className="trust-provider__text">{nameLine}</span>
                  <span className="trust-provider__status">
                    {isSigned ? `✓ signed ${ago ?? ""}`.trim() : "not used"}
                  </span>
                </div>
              ) : (
                <label className="trust-provider__row">
                  <ProviderBadge provider={provider} filled={false} size="list" />
                  <span className="trust-provider__text">
                    {nameLine}
                    {provider.caption !== null && (
                      <span className="trust-provider__caption">{provider.caption}</span>
                    )}
                  </span>
                  <input type="checkbox" checked={on} disabled readOnly />
                </label>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );

  const card = receipt.card;
  const grid =
    proven && card !== null ? (
      <dl className="trust-receipt">
        <Row term="Unlocks">
          {`${PROOF_TIER} · ${trustEconomicsLive ? `${tierFee(PROOF_TIER)} fee` : "fees unchanged"}`}
        </Row>
        <Row term="Proven">
          {choice.proofType === 9
            ? card.proven
            : `${card.proven} · ${jurisdictionLabel(choice.jurisdictionId)} rules`}
        </Row>
        <Row term="By">{card.by.provider}</Row>
        <Row term="Record">
          <LinkText link={card.on.oracle} label={`Oracle ${card.on.oracle.text} on the explorer`} />
          {" · "}
          {card.on.tx === "missing" ? (
            "tx not found"
          ) : card.on.tx === "read-failed" ? (
            <>
              tx unread{" "}
              <button type="button" className="trust-link" onClick={state.retryRecord}>
                retry
              </button>
            </>
          ) : (
            <>
              tx{" "}
              <LinkText
                link={card.on.tx}
                label={`Transaction ${card.on.tx.text} on the explorer`}
              />
            </>
          )}
        </Row>
        <Row term="Public">{card.shared.public}</Row>
        <Row term="Private">{card.shared.private}</Row>
      </dl>
    ) : null;

  const action =
    state.pending !== null ? (
      <CredentialSubmitNotice
        notice={pendingNotice(state.pending, {
          network,
          testnet,
          jurisdictionId: choice.jurisdictionId,
          providerCount,
          providerNames: settings.providerNames,
          renewal: proven,
        })}
        onConfirm={() => state.answerSubmit(true)}
        onDecline={() => state.answerSubmit(false)}
        revealOpen
      />
    ) : hard ? null : proven ? (
      <div className="trust-cta">
        <button
          type="button"
          className={
            row.state === "expiring" ? "trust-button trust-button--primary" : "trust-button"
          }
          disabled={busy || state.waiting}
          onClick={() => void state.prove()}
        >
          {waitLabel !== null ? `Renew ${waitLabel}` : "Renew"}
        </button>
        <p className="trust-foot">Renewing adds a new record; the old one stays.</p>
      </div>
    ) : (
      <div className="trust-cta">
        <button
          type="button"
          className="trust-button trust-button--primary"
          disabled={busy || state.waiting || state.refused}
          onClick={() => void state.prove()}
        >
          {waitLabel !== null ? `Prove ${waitLabel}` : `Prove · unlocks ${PROOF_TIER}`}
        </button>
        <p className="trust-foot">{`Next: confirm one public, permanent record on ${network}.`}</p>
      </div>
    );

  const body = (
    <div
      ref={tip.rootRef}
      className={inline ? "trust-picker trust-picker--inline" : "trust-picker"}
      role="dialog"
      aria-modal={inline ? undefined : true}
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onBack();
        }
      }}
    >
      <div className="credential-proof trust-picker__panel" data-style="candidate-d">
        <ReceiptAnnouncer text={receipt.line?.announce ?? summary} />
        <div className="trust-head">
          <button
            ref={back}
            type="button"
            className="trust-back"
            aria-label="Back"
            onClick={onBack}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <h2 id={titleId} className="trust-title">
            Trust <span className="trust-title__from">· From</span>
          </h2>
          {holder !== null && <span className="trust-holder">{shortAddress(holder)}</span>}
        </div>
        {strip}
        {grid}
        {!proven && !confirming && (
          <section className="trust-prove" aria-labelledby={`${titleId}-prove`}>
            <h3 id={`${titleId}-prove`} className="trust-label">
              Prove
            </h3>
            <div className="trust-prove__row">
              {settings.proofTypes.length > 1 && (
                <div className="trust-segments" role="group" aria-label="Proof">
                  {settings.proofTypes.map((type) => (
                    <button
                      key={type}
                      type="button"
                      className="trust-segment"
                      aria-pressed={choice.proofType === type}
                      disabled={busy}
                      onClick={() => onChoice({ ...choice, proofType: type })}
                    >
                      {type === 4
                        ? "Credential"
                        : `${String(choiceThreshold(settings.jurisdictionIds))} of ${String(providerCount)} signed`}
                    </button>
                  ))}
                </div>
              )}
              {settings.jurisdictionIds.length > 1 && (
                <select
                  className="trust-rules"
                  aria-label="Rules"
                  value={choice.jurisdictionId}
                  disabled={busy}
                  onChange={(event) =>
                    onChoice({ ...choice, jurisdictionId: Number(event.target.value) })
                  }
                >
                  {settings.jurisdictionIds.map((id) => (
                    <option key={id} value={id}>
                      {jurisdictionLabel(id)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </section>
        )}
        {!confirming && providers}
        {!proven && !confirming && (
          <div className="trust-record">
            <p className="trust-record__line">
              Record: wallet and providers public, credential private.
            </p>
            <button
              type="button"
              className="credential-receipt-expander trust-record__toggle"
              aria-expanded={revealOpen}
              aria-controls={revealId}
              onClick={() => setRevealOpen((value) => !value)}
            >
              what it reveals
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d={revealOpen ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} />
              </svg>
            </button>
            {revealOpen && (
              <dl id={revealId} className="trust-receipt">
                <Row term="Public">{shares.public}</Row>
                <Row term="Private">{shares.private}</Row>
              </dl>
            )}
          </div>
        )}
        {notice !== null && <CredentialRefusalAlert notice={notice} />}
        {state.error && (
          <div className="credential-proof-error" role="alert">
            {state.error}
          </div>
        )}
        {state.unsent !== null && state.lastCredential !== null && choice.proofType === 4 && (
          <p className="credential-proof-note">
            {unsentNote(state.unsent, state.lastCredential.providerId, settings.providerNames)}
          </p>
        )}
        {action}
        {tip.element}
      </div>
    </div>
  );
  return inline ? body : createPortal(body, document.body);
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="trust-receipt__row">
      <dt>{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function LinkText({ link, label }: { link: { text: string; href: string | null }; label: string }) {
  return link.href === null ? (
    <span>{link.text}</span>
  ) : (
    <a href={link.href} target="_blank" rel="noopener noreferrer" aria-label={label}>
      {link.text}
    </a>
  );
}
