/**
 * The oracle receipt, as a pure function of the credential state: one
 * collapsed line and, once an attestation exists, a small expanded card.
 * Every string is unit-tested here without a wallet; `OracleReceipt.tsx`
 * only lays it out.
 *
 *     [ok] Test (no KYC) - Provider 1   23h 59m
 *     [..] proving                         4.1 s
 *     [!]  Test (no KYC) - Provider 1   expires in 1h 12m
 *     [x]  Test (no KYC) - Provider 1   expired | withdrawn | invalidated
 *
 * The chain is the section header's chip, not part of the line. Under the
 * line, `record` says in one line what the Oracle record makes public; it
 * expands into the card. A 0x09 receipt reads `[ok] Compliance US (test) -
 * Providers 1, 2`, its card BY `Providers 1, 2 (2 of 3)`.
 *
 * The provider, type and root (0x04) or signing providers (0x09) are the
 * public inputs of the transaction that recorded the attestation
 * (`receipt.ts`: kept on this device, else found from the Oracle's log); when
 * neither yields it they are shown as unknown, never guessed from the session.
 */

import {
  jurisdictionLabel,
  providerName,
  signersLabel,
  signersText,
  type ProviderNames,
} from "./disclosure.js";

export { providerName } from "./disclosure.js";
import type { CredentialPhase, CredentialStatus } from "./flow.js";
import type { ReceiptRecord } from "./receipt.js";

export type ReceiptTone = "ok" | "busy" | "warn" | "bad" | "idle";

export interface ReceiptLine {
  /** ASCII state mark: `[ok]`, `[..]`, `[!]`, `[x]`, `[ ]`. */
  mark: string;
  tone: ReceiptTone;
  /** The claim, never cut before the provider. */
  claim: string;
  /** The provider(s), when the recording tx was read; cut first on a narrow line. */
  provider: string | null;
  /** Time left, elapsed proving time or the end state; never cut short. */
  tail: string | null;
  /**
   * The state in a sentence for the polite live region. It changes only when
   * the state does (no ticking seconds or minutes), so it is read once.
   */
  announce: string;
}

export interface ReceiptLink {
  text: string;
  href: string | null;
}

/** The expanded card: one short line per row at 390 px. */
export interface ReceiptCard {
  /** The credential type; the claim itself is already on the line. */
  proven: string;
  /** Provider, and the credential root when the tx is on this device. */
  by: { provider: string; root: string | null };
  /** The Oracle, and the tx: a link, or why there is none. */
  on: { oracle: ReceiptLink; tx: ReceiptLink | "missing" | "read-failed" };
  shared: { public: string; private: string };
  expires: {
    /** Time left (`23h 59m left`) or the end state; never cut on a narrow card. */
    left: string | null;
    /** When it expires (`Dec 7, 1:23 AM`); cut before `left`. */
    at: string;
    /** Share of the attestation's lifetime left, 0..1, for the bar. */
    fraction: number;
  };
  unlocks: string;
}

export interface ReceiptView {
  line: ReceiptLine | null;
  card: ReceiptCard | null;
  /** The one line under the receipt that opens the card; null without a card. */
  record: string | null;
}

/** What each proof's Oracle record makes public and keeps private (the card's rows). */
export const RECORD_SHARES = {
  // `rules`: the jurisdiction id, public on chain (the picker's word for it).
  4: {
    public: "wallet, provider, type, root, rules, time",
    private: "attribute, expiry, docs, trades",
  },
  9: { public: "wallet, providers, signer count, rules, time", private: "scores, docs, trades" },
} as const;

/** What the Oracle record makes public, in one line. */
export const RECORD_LINES = {
  4: "Oracle record: wallet and provider public, credential private.",
  9: "Oracle record: wallet and providers public, scores private.",
} as const;

export interface ReceiptInput {
  /** The proof the receipt is for (default 0x04). */
  proofType?: 4 | 9;
  /** The jurisdiction slot (named on a 0x09 claim). */
  jurisdictionId?: number;
  /** Providers registered on the deployment (N, for a 0x09's `2 of 3`). */
  providerCount?: number;
  /** The jurisdiction's floor on M (0x09), shown in the card when no tx was read. */
  thresholdM?: number;
  status: CredentialStatus | undefined;
  phase: CredentialPhase;
  /** Milliseconds spent in the current phase (shown while proving). */
  phaseElapsedMs: number;
  /** Chain seconds the status was judged at. */
  checkedAt: number | null;
  network: string;
  /**
   * The chain is a testnet. Every chain the credential proof accepts is one,
   * and their only issuer is the Xochi test issuer, so the claim is marked
   * "(test)" and the card says no KYC was done.
   */
  testnet: boolean;
  oracle: string;
  /** The chain's block explorer, without a trailing slash; null when unknown. */
  explorerUrl: string | null;
  record: ReceiptRecord | null;
  /** Reading the kept tx failed (RPC error): shown as retryable, not as missing. */
  recordError: boolean;
  providerNames: ProviderNames;
  /** World ID's provider id where the chain sets one: its record reads "Human (World ID)". */
  worldProviderId?: string | null;
  /** The record's signer is a stand-in test key: its credential reads "Test (no KYC)" on any chain. */
  testSigner?: boolean;
  /** What the server says a valid proof unlocks (`unlocks.ts`), or null. */
  unlocks: readonly string[] | null;
  /** Xochi's `TRUST_ECONOMICS_LIVE`: whether proofs can change fees at all. */
  trustEconomicsLive: boolean;
  formatTime: (seconds: number) => string;
}

const BUSY: Record<Exclude<CredentialPhase, "idle">, { label: string; announce: string }> = {
  switching: { label: "switching network", announce: "Switching network." },
  requesting: {
    label: "sign the request",
    announce: "Sign the request in your wallet.",
  },
  proving: { label: "proving", announce: "Proving in your browser." },
  confirming: {
    label: "proof ready",
    announce: "Proof ready: review it, then send.",
  },
  submitting: { label: "recording on chain", announce: "Recording the proof on chain." },
};

const END_TAILS = { expired: "expired", revoked: "withdrawn", invalid: "invalidated" } as const;

const END_ANNOUNCE = {
  expired: "Credential proof expired. The old record stays on chain.",
  revoked:
    "Credential proof withdrawn on chain, for example a retired key. Nothing is wrong with your wallet.",
  invalid: "Credential proof no longer counts.",
} as const;

/** `0xC07a..8386`: a hash or address short enough for one line. */
export function shortHex(value: string): string {
  return `${value.slice(0, 6)}..${value.slice(-4)}`;
}

/** `23h 59m`, `12m`, `<1m`; zero or less is `0m`. */
export function formatLeft(seconds: number): string {
  if (seconds <= 0) return "0m";
  if (seconds < 60) return "<1m";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? `${String(hours)}h ${String(minutes)}m` : `${String(minutes)}m`;
}

/** The short claim for the line: `Test (no KYC)`, `Human (World ID)`, `KYC basic`. */
export function claimLabel(credentialType: number | null, test: boolean, worldId = false): string {
  // One honest label with the receipt and the confirm: never "KYC" for a
  // human check or a test credential.
  if (worldId) return "Human (World ID)";
  if (test && (credentialType === null || credentialType === 1)) return "Test (no KYC)";
  const base =
    credentialType === null
      ? "Credential"
      : credentialType === 1
        ? "KYC basic"
        : credentialType === 4
          ? "Institutional"
          : `Type ${String(credentialType)}`;
  return test ? `${base} (test)` : base;
}

/**
 * PROVEN: the on-chain type, and for a test credential that no KYC was done
 * (ERC-8262 has no test type, so it is recorded as type 1).
 */
export function provenText(credentialType: number | null, test: boolean, worldId = false): string {
  const type = credentialType === null ? null : `type ${String(credentialType)}`;
  // A human check, never "basic KYC"; a test credential says no KYC was done.
  if (worldId) return "Human (World ID)";
  if (test) return "Test (no KYC)";
  if (type === null) return "type unknown";
  return credentialType === 1
    ? `${type}, basic KYC`
    : credentialType === 4
      ? `${type}, institutional`
      : type;
}

function explorerLink(base: string | null, kind: "tx" | "address", value: string): ReceiptLink {
  return { text: shortHex(value), href: base === null ? null : `${base}/${kind}/${value}` };
}

/** One line in every state. */
function unlocksText(input: ReceiptInput, live: boolean): string {
  if (!live) return "nothing (proof not live)";
  if (input.unlocks !== null) return input.unlocks.join(", ");
  return input.trustEconomicsLive ? "nothing yet" : "nothing yet; fees unchanged";
}

export function receiptView(input: ReceiptInput): ReceiptView {
  const { status, phase, record, network, testnet } = input;
  if (phase === "confirming" && status?.state === "valid") {
    // A renewal: the confirm card says it; the line keeps showing the proof on chain.
    const idle = receiptView({ ...input, phase: "idle" });
    return {
      ...idle,
      line: idle.line === null ? null : { ...idle.line, announce: BUSY.confirming.announce },
    };
  }
  if (phase !== "idle") {
    const tail = phase === "proving" ? `${(input.phaseElapsedMs / 1000).toFixed(1)} s` : null;
    const line: ReceiptLine = {
      mark: "[..]",
      tone: "busy",
      claim: BUSY[phase].label,
      provider: null,
      tail,
      announce: BUSY[phase].announce,
    };
    const idle = status === undefined ? null : receiptView({ ...input, phase: "idle" });
    return { line, card: idle?.card ?? null, record: idle?.record ?? null };
  }
  if (status === undefined) return { line: null, card: null, record: null };
  if (status.state === "none") {
    const multi = (input.proofType ?? 4) === 9;
    return {
      line: {
        mark: "[ ]",
        tone: "idle",
        claim: multi ? "No compliance proof" : "No credential proof",
        provider: null,
        tail: null,
        announce: `No ${multi ? "compliance" : "credential"} proof on ${network}.`,
      },
      card: null,
      record: null,
    };
  }

  const multi = (input.proofType ?? 4) === 9;
  const noun = multi ? "Compliance proof" : "Credential proof";
  const multiRecord = record !== null && record.proofType === 9 ? record : null;
  const credentialRecord = record !== null && record.proofType === 4 ? record : null;
  const provider = multi
    ? multiRecord === null
      ? null
      : {
          short: signersText(multiRecord.signers, input.providerNames),
          long: signersLabel(
            multiRecord.signers,
            input.providerCount ?? multiRecord.signers.length,
            input.providerNames,
          ),
        }
    : credentialRecord === null
      ? null
      : providerName(credentialRecord.providerId, input.providerNames);
  const jurisdiction = jurisdictionLabel(input.jurisdictionId ?? 0);
  const claim = multi
    ? `Compliance ${jurisdiction}${testnet ? " (test)" : ""}`
    : claimLabel(
        credentialRecord?.credentialType ?? null,
        testnet || input.testSigner === true,
        input.worldProviderId != null &&
          credentialRecord !== null &&
          String(credentialRecord.providerId) === input.worldProviderId,
      );
  const shown = { claim, provider: provider?.short ?? null };
  const left = input.checkedAt === null ? null : status.expiresAt - input.checkedAt;
  const lifetime = Math.max(1, status.expiresAt - status.recordedAt);
  const live = status.state === "valid";
  const at = input.formatTime(status.expiresAt);

  const line: ReceiptLine =
    status.state === "valid"
      ? status.renewDue
        ? {
            mark: "[!]",
            tone: "warn",
            ...shown,
            tail: left === null ? "expires soon" : `expires in ${formatLeft(left)}`,
            announce: `${noun} expires soon, at ${at}. Renew to stay verified.`,
          }
        : {
            mark: "[ok]",
            tone: "ok",
            ...shown,
            tail: left === null ? null : formatLeft(left),
            announce: `${noun} recorded on ${network}, valid until ${at}.`,
          }
      : {
          mark: "[x]",
          tone: "bad",
          ...shown,
          tail: END_TAILS[status.state],
          announce: multi
            ? END_ANNOUNCE[status.state].replace("Credential proof", noun)
            : END_ANNOUNCE[status.state],
        };

  const state = live ? (left === null ? null : formatLeft(left)) : END_TAILS[status.state];
  const thresholdM = multiRecord?.thresholdM ?? input.thresholdM ?? null;
  return {
    line,
    record: RECORD_LINES[multi ? 9 : 4],
    card: {
      proven: multi
        ? (thresholdM === null
            ? ""
            : `${String(thresholdM)} of ${String(input.providerCount ?? thresholdM)}: `) +
          `risk under ${jurisdiction} threshold` +
          (testnet ? "; test signals" : "")
        : provenText(
            credentialRecord?.credentialType ?? null,
            testnet || input.testSigner === true,
            input.worldProviderId != null &&
              credentialRecord !== null &&
              String(credentialRecord.providerId) === input.worldProviderId,
          ),
      by: {
        provider: provider?.long ?? "unknown",
        root: credentialRecord === null ? null : shortHex(credentialRecord.credentialRoot),
      },
      on: {
        oracle: explorerLink(input.explorerUrl, "address", input.oracle),
        tx: input.recordError
          ? "read-failed"
          : record === null
            ? "missing"
            : explorerLink(input.explorerUrl, "tx", record.txHash),
      },
      shared: RECORD_SHARES[multi ? 9 : 4],
      expires: {
        left: state === null ? null : live ? `${state} left` : state,
        at,
        fraction: live && left !== null ? Math.min(1, Math.max(0, left / lifetime)) : 0,
      },
      unlocks: unlocksText(input, live),
    },
  };
}
