/**
 * Browser harness for the Trust picker inside a host's frame
 * (`trustFrame.browser.test.tsx`): a real `@xochi/widget-lib` bridge
 * (`connectToHost`), the widget's real height reporter (`useHostResize`),
 * a stand-in trade card of the card's real height in `#root`, and the real
 * `TrustPicker`, portaled to <body> as in the widget. The picker is driven by
 * plain `CredentialProofState` values, one per step of the flow (the hook's
 * own suites cover how it moves between them). Bundled with esbuild and
 * served by the test; never shipped (`src/test` is not built).
 */

import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectToHost } from "@xochi/widget-lib";

import type { CredentialStatus } from "../credential/flow.js";
import type { ReceiptRecord } from "../credential/receipt.js";
import { TEST_CREDENTIAL_ATTRIBUTE } from "../credential/request.js";
import { parseCredentialProofSettings } from "../credential/settings.js";
import { TrustPicker, TrustRowButton } from "../credential/TrustRow.js";
import { pickTrust, trustRowView, withPhase } from "../credential/trustRowState.js";
import type { CredentialProofState, ProofChoice } from "../credential/useCredentialProof.js";
import type { HostBridgeLease } from "../lib/hostBridge.js";
import type { WorldIdConnectState, WorldIdPhase } from "../credential/WorldIdConnect.js";
import { useHostResize, useHostViewport } from "../lib/hostResize.js";
import { frameExtent, onFrameExtent, useOverlayHold } from "../lib/frameExtent.js";

interface HarnessConfig {
  hostOrigin: string;
  settings: unknown;
  /** The trade card's height under the picker, in CSS px. */
  cardHeight: number;
}

export const TRUST_FRAME_STEPS = [
  "closed",
  "choose",
  "signing",
  "proving",
  "confirm",
  "retry",
  "sending",
  "error",
  "saved",
  "row-proving",
  "row-confirm",
  "renewing",
  "renew-confirm",
  "renew-retry",
  "refused",
  "world-disclose",
  "world-qr",
] as const;
export type TrustFrameStep = (typeof TRUST_FRAME_STEPS)[number];

declare global {
  interface Window {
    trustFrameConfig: HarnessConfig;
    trustFrame: {
      step: (next: TrustFrameStep) => void;
      /** Remount the picker, as a network switch does (TrustRow keys it by chain). */
      remount: () => void;
      /** Every frame extent set since the last remount. */
      extents: number[];
    };
  }
}

const config = window.trustFrameConfig;
const settings = parseCredentialProofSettings(config.settings, { staging: true });
const HOLDER = "0x794E000000000000000000000000000000000E22";
const HASH = `0x${"ab".repeat(32)}` as const;
const NOW_S = 1_800_000_000;
const NOW_MS = NOW_S * 1000;

const pending = {
  proofType: 4 as const,
  proofTimestamp: NOW_S,
  sendBy: NOW_S + 2_400,
  credential: {
    providerId: 1n,
    submitter: HOLDER as `0x${string}`,
    credentialType: 1,
    credentialAttribute: BigInt(TEST_CREDENTIAL_ATTRIBUTE),
    expiryTimestamp: 0n,
    credentialRoot: HASH,
    merkleIndex: 0n,
    merklePath: [] as `0x${string}`[],
  },
};

const valid: CredentialStatus = {
  state: "valid",
  recordedAt: NOW_S - 60,
  expiresAt: NOW_S + 24 * 3600 - 60,
  publicInputsHash: HASH,
  proofHash: HASH,
  renewDue: false,
};
const record: ReceiptRecord = {
  proofType: 4,
  txHash: `0x${"cd".repeat(32)}`,
  providerId: 1n,
  credentialType: 1,
  credentialRoot: HASH,
};

/** The failed send's error, as the flow words it (`proofError.ts`). */
const NO_GAS = "Not enough ETH on Base Sepolia to pay the gas. Add some, then send again.";

function hookState(step: TrustFrameStep): CredentialProofState {
  const base: CredentialProofState = {
    holder: HOLDER,
    refused: false,
    status: { state: "none" },
    statusError: null,
    phase: "idle",
    phaseStartedMs: NOW_MS,
    error: null,
    refusal: null,
    retryAtMs: null,
    waiting: false,
    nowMs: NOW_MS,
    lastProveMs: null,
    checkedAt: NOW_S,
    checkedAtMs: NOW_MS,
    refreshing: false,
    prove: async () => ({ kind: "skipped" }),
    refresh: () => undefined,
    pending: null,
    answerSubmit: () => undefined,
    unsent: null,
    lastCredential: null,
    lastSignals: null,
    record: null,
    recordError: false,
    retryRecord: () => undefined,
    refusalAt: () => ({ refusal: null, retryAtMs: null, waiting: false }),
  };
  switch (step) {
    case "closed":
    case "choose":
    case "world-disclose":
    case "world-qr":
      return base;
    case "signing":
      return { ...base, phase: "requesting" };
    case "proving":
    case "row-proving":
      return { ...base, phase: "proving" };
    case "row-confirm":
      return { ...base, phase: "confirming", pending };
    case "confirm":
      return { ...base, phase: "confirming", pending };
    case "retry":
      // A send failed: the same proof is offered again, with the reason.
      return { ...base, phase: "confirming", pending, error: NO_GAS };
    case "sending":
      // Sent: the proof stays on screen until the send settles (useCredentialProof).
      return { ...base, phase: "submitting", pending };
    case "error":
      return { ...base, error: NO_GAS };
    case "saved":
      return { ...base, status: valid, record };
    case "refused": {
      // The issuer's daily limit for new holders, as staging answers it.
      const refusal = {
        status: 429,
        code: "RATE_LIMITED_IP_DAILY_NEW_HOLDER" as const,
        rawCode: null,
        message: "too many new holders",
        retryAfterSeconds: 3_600,
      };
      const retryAtMs = NOW_MS + 3_600_000;
      return {
        ...base,
        refusal,
        retryAtMs,
        waiting: true,
        refusalAt: () => ({ refusal, retryAtMs, waiting: true }),
      };
    }
    case "renew-confirm":
      // Renew on a held proof: its successor proved, waiting to be sent.
      return { ...base, status: valid, record, phase: "confirming", pending };
    case "renew-retry":
      return { ...base, status: valid, record, phase: "confirming", pending, error: NO_GAS };
    case "renewing":
      // Renew pressed on a held proof: sending its successor.
      return { ...base, status: valid, record, phase: "submitting", pending };
  }
}

/** The row's view of a step's state, as `TrustRow` reads it. */
function rowView(state: CredentialProofState) {
  return trustRowView({
    pick: pickTrust(
      [
        {
          proofType: 4,
          jurisdictionId: settings.jurisdictionId,
          status: state.status,
          checkedAt: state.checkedAt,
          checkedAtMs: state.checkedAtMs,
          failed: false,
        },
      ],
      NOW_MS,
      60_000,
    ),
    record: state.record,
    providers: settings.signers,
    tier: { tier: null, fee: null },
    scope: null,
    offer: "one",
    saving: null,
  });
}

/** World ID's row, where the deploy sets it (as staging does): its phase per step. */
function worldState(step: TrustFrameStep): WorldIdConnectState | null {
  if (settings.worldId === null) return null;
  const phase: WorldIdPhase =
    step === "world-disclose"
      ? { kind: "disclosing" }
      : step === "world-qr"
        ? { kind: "connecting", uri: "https://world.org/verify?t=wld&i=harness" }
        : { kind: "idle" };
  const none = () => undefined;
  return { phase, nowMs: NOW_MS, start: none, proceed: none, cancel: none, proveAgain: none };
}

function Frame({ lease }: { lease: HostBridgeLease }) {
  const [step, setStep] = useState<TrustFrameStep>("closed");
  const [choice, setChoice] = useState<ProofChoice>({
    proofType: settings.proofTypes[0] ?? 4,
    jurisdictionId: settings.jurisdictionId,
  });
  const [mount, setMount] = useState(0);
  // Owned here, as TrustRow owns it: the picker's remount keeps it.
  const hold = useOverlayHold();
  window.trustFrame ??= { step: setStep, remount: () => undefined, extents: [] };
  window.trustFrame.step = setStep;
  window.trustFrame.remount = () => {
    window.trustFrame.extents = [];
    setMount((count) => count + 1);
  };
  useHostResize(lease);
  useHostViewport(lease);
  const state = useMemo(() => hookState(step), [step]);
  return (
    <>
      <div className="harness-card" style={{ height: `${String(config.cardHeight)}px` }}>
        {/* The Trust row as the swap card shows it, with the flow's phase. */}
        <div className="trust-order-row" style={{ padding: "16px" }}>
          <span className="trust-order-row__type">Market</span>
          <span className="trust-row-wrap">
            <TrustRowButton
              view={withPhase(
                rowView(state),
                state.phase,
                state.pending === null ? null : "9:40 PM",
              )}
              onOpen={() => setStep("choose")}
            />
          </span>
        </div>
      </div>
      {/* `row-*`: the picker closed mid-flow (Back, Escape); the flow goes on. */}
      {step !== "closed" && !step.startsWith("row-") && (
        <TrustPicker
          key={mount}
          hold={hold}
          settings={settings}
          choice={choice}
          onChoice={setChoice}
          state={state}
          nowMs={NOW_MS}
          holder={HOLDER}
          world={worldState(step)}
          // What staging's server says a proof unlocks: the longest line the
          // receipt draws, wrapped (review SHOULD 5), never cut.
          unlocks={["Verified fee preview (staging)"]}
          onChain={settings.chains.length > 1 ? () => undefined : undefined}
          onBack={() => setStep("closed")}
        />
      )}
    </>
  );
}

// As `startHostBridge` connects: reading the room below the frame.
const bridge = connectToHost({ hostOrigin: config.hostOrigin, viewportRoom: true });
const lease: HostBridgeLease = { bridge, active: true, stop: () => bridge?.destroy() };
const root = document.getElementById("root");
if (root === null) throw new Error("no #root");
onFrameExtent(() => window.trustFrame?.extents.push(frameExtent()));
createRoot(root).render(<Frame lease={lease} />);
