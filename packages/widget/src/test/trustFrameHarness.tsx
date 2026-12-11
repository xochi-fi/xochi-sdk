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
import { TrustPicker } from "../credential/TrustRow.js";
import type { CredentialProofState, ProofChoice } from "../credential/useCredentialProof.js";
import type { HostBridgeLease } from "../lib/hostBridge.js";
import { useHostResize } from "../lib/hostResize.js";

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
  "sending",
  "error",
  "saved",
] as const;
export type TrustFrameStep = (typeof TRUST_FRAME_STEPS)[number];

declare global {
  interface Window {
    trustFrameConfig: HarnessConfig;
    trustFrame: { step: (next: TrustFrameStep) => void };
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

/** The longest error the flow shows: a contract revert's first line, as on staging. */
const REVERT =
  'The contract function "submitCompliance" reverted with the following reason: insufficient funds for gas * price + value';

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
      return base;
    case "signing":
      return { ...base, phase: "requesting" };
    case "proving":
      return { ...base, phase: "proving" };
    case "confirm":
      return { ...base, phase: "confirming", pending };
    case "sending":
      return { ...base, phase: "submitting" };
    case "error":
      return { ...base, error: REVERT };
    case "saved":
      return { ...base, status: valid, record };
  }
}

function Frame({ lease }: { lease: HostBridgeLease }) {
  const [step, setStep] = useState<TrustFrameStep>("closed");
  const [choice, setChoice] = useState<ProofChoice>({
    proofType: settings.proofTypes[0] ?? 4,
    jurisdictionId: settings.jurisdictionId,
  });
  window.trustFrame = { step: setStep };
  useHostResize(lease);
  const state = useMemo(() => hookState(step), [step]);
  return (
    <>
      <div className="harness-card" style={{ height: `${String(config.cardHeight)}px` }} />
      {step !== "closed" && (
        <TrustPicker
          settings={settings}
          choice={choice}
          onChoice={setChoice}
          state={state}
          nowMs={NOW_MS}
          holder={HOLDER}
          onBack={() => setStep("closed")}
        />
      )}
    </>
  );
}

const bridge = connectToHost({ hostOrigin: config.hostOrigin });
const lease: HostBridgeLease = { bridge, active: true, stop: () => bridge?.destroy() };
const root = document.getElementById("root");
if (root === null) throw new Error("no #root");
createRoot(root).render(<Frame lease={lease} />);
