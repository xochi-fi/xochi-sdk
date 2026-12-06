/**
 * The oracle receipt, as a pure function of the credential state: one
 * collapsed line and, once an attestation exists, a small expanded card.
 * Every string is unit-tested here without a wallet; `OracleReceipt.tsx`
 * only lays it out.
 *
 *     [ok] KYC basic (test) - Provider 1 - Base Sepolia - 23h 59m
 *     [..] proving - 4.1 s
 *     [!]  KYC basic (test) - Provider 1 - Base Sepolia - expires in 1h 12m
 *     [x]  KYC basic (test) - Provider 1 - Base Sepolia - expired | withdrawn | invalidated
 *
 * The provider, type and root are the public inputs of the transaction that
 * recorded the attestation (`receipt.ts`); without that transaction on this
 * device they are shown as unknown, never guessed from the session.
 */

import type { CredentialStatus } from "./flow.js";
import { credentialTypeLabel } from "./disclosure.js";
import type { ReceiptRecord } from "./receipt.js";
import type { CredentialPhase } from "./useCredentialProof.js";

export type ReceiptTone = "ok" | "busy" | "warn" | "bad" | "idle";

export interface ReceiptLine {
  /** ASCII state mark: `[ok]`, `[..]`, `[!]`, `[x]`, `[ ]`. */
  mark: string;
  tone: ReceiptTone;
  /**
   * Claim, provider and chain, shown joined with " - ". On a narrow line the
   * chain (also in the section's testnet tag) is dropped first, then the rest
   * is cut short.
   */
  subject: readonly string[];
  /** Time left, elapsed proving time or the end state; never cut short. */
  tail: string | null;
}

export interface ReceiptLink {
  text: string;
  href: string | null;
}

export interface ReceiptCard {
  proven: string;
  by: { provider: string; root: string | null };
  on: { network: string; oracle: ReceiptLink; tx: ReceiptLink | null };
  shared: { public: string; private: string };
  expires: {
    at: string;
    left: string;
    /** Share of the attestation's lifetime left, 0..1, for the bar. */
    fraction: number;
    /** What the end state means, when it ended early or ran out. */
    note: string | null;
  };
  unlocks: string;
}

export interface ReceiptView {
  line: ReceiptLine | null;
  card: ReceiptCard | null;
}

export interface ReceiptInput {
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
  providerNames: Readonly<Record<string, string>>;
  /** What the server says a valid proof unlocks (`unlocks.ts`), or null. */
  unlocks: readonly string[] | null;
  /** Xochi's `TRUST_ECONOMICS_LIVE`: whether proofs can change fees at all. */
  trustEconomicsLive: boolean;
  formatTime: (seconds: number) => string;
}

const BUSY_LABELS: Record<Exclude<CredentialPhase, "idle">, string> = {
  switching: "switching network",
  requesting: "sign the request",
  proving: "proving",
  confirming: "review, then send",
  submitting: "recording on chain",
};

const END_TAILS = { expired: "expired", revoked: "withdrawn", invalid: "invalidated" } as const;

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

/** The short claim for the line: `KYC basic (test)`. */
export function claimLabel(credentialType: number | null, test: boolean): string {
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

/** `Xochi test issuer (provider 1)` when named in config, else `Provider 1`. */
export function providerName(
  providerId: bigint,
  names: Readonly<Record<string, string>>,
): { short: string; long: string } {
  const id = providerId.toString();
  const name = names[id];
  return name === undefined
    ? { short: `Provider ${id}`, long: `Provider ${id}` }
    : { short: name, long: `${name} (provider ${id})` };
}

function explorerLink(base: string | null, kind: "tx" | "address", value: string): ReceiptLink {
  return { text: shortHex(value), href: base === null ? null : `${base}/${kind}/${value}` };
}

function unlocksText(input: ReceiptInput, live: boolean): string {
  const quiet = input.trustEconomicsLive ? "" : " Does not change fees or privacy.";
  if (!live) return `Nothing while the proof does not count.${quiet}`;
  return input.unlocks === null ? `Nothing yet.${quiet}` : input.unlocks.join(", ");
}

export function receiptView(input: ReceiptInput): ReceiptView {
  const { status, phase, record, network, testnet } = input;
  if (phase !== "idle") {
    const tail = phase === "proving" ? `${(input.phaseElapsedMs / 1000).toFixed(1)} s` : null;
    const line = { mark: "[..]", tone: "busy" as const, subject: [BUSY_LABELS[phase]], tail };
    return {
      line,
      card: status === undefined ? null : receiptView({ ...input, phase: "idle" }).card,
    };
  }
  if (status === undefined) return { line: null, card: null };
  if (status.state === "none") {
    return {
      line: { mark: "[ ]", tone: "idle", subject: ["No proof", network], tail: null },
      card: null,
    };
  }

  const provider = record === null ? null : providerName(record.providerId, input.providerNames);
  const claim = claimLabel(record?.credentialType ?? null, testnet);
  const subject = provider === null ? [claim, network] : [claim, provider.short, network];
  const left = input.checkedAt === null ? null : status.expiresAt - input.checkedAt;
  const lifetime = Math.max(1, status.expiresAt - status.recordedAt);
  const live = status.state === "valid";

  const line: ReceiptLine =
    status.state === "valid"
      ? status.renewDue
        ? {
            mark: "[!]",
            tone: "warn",
            subject,
            tail: left === null ? "expires soon" : `expires in ${formatLeft(left)}`,
          }
        : { mark: "[ok]", tone: "ok", subject, tail: left === null ? null : formatLeft(left) }
      : { mark: "[x]", tone: "bad", subject, tail: END_TAILS[status.state] };

  const proven =
    record === null
      ? testnet
        ? "a test credential; no KYC was done"
        : "a credential; its type is in the transaction, not on this device"
      : `${claim}: ${credentialTypeLabel(record.credentialType, testnet)}`;

  const note =
    status.state === "expired"
      ? `The old record stays on ${network}.`
      : status.state === "revoked"
        ? "Withdrawn on chain, e.g. a retired key. Nothing is wrong with your wallet."
        : status.state === "invalid"
          ? "This proof no longer counts."
          : null;

  return {
    line,
    card: {
      proven,
      by: {
        provider: provider?.long ?? "Unknown: the transaction is not on this device",
        root: record === null ? null : shortHex(record.credentialRoot),
      },
      on: {
        network,
        oracle: explorerLink(input.explorerUrl, "address", input.oracle),
        tx: record === null ? null : explorerLink(input.explorerUrl, "tx", record.txHash),
      },
      shared: {
        public: "wallet, provider, type, jurisdiction slot, proof time, credential root",
        private: "credential attribute and expiry, tree position, documents, trades",
      },
      expires: {
        at: input.formatTime(status.expiresAt),
        left: live ? (left === null ? "" : formatLeft(left)) : END_TAILS[status.state],
        fraction: live && left !== null ? Math.min(1, Math.max(0, left / lifetime)) : 0,
        note,
      },
      unlocks: unlocksText(input, live),
    },
  };
}
