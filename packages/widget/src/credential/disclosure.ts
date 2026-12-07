/**
 * What the widget tells the holder before the 0x04 (or 0x09) transaction, as
 * pure functions so every string is unit-tested without a wallet.
 *
 * Sending the proof writes a public, permanent record on the deployment's
 * chain: the holder's address (the Oracle's subject is `msg.sender`), the
 * provider id, the credential type, the proof time and the credential root
 * are public inputs, filed under the configured jurisdiction slot. The
 * credential's attribute, expiry and tree position stay private, and no
 * identity document or trade data is part of the proof. The panel asks for an
 * explicit confirm before the wallet's transaction prompt; declining or
 * letting the confirm expire submits nothing.
 */

import type { IssuedCredential } from "@xochi/sdk";
import { JURISDICTIONS } from "@xochi/sdk/constants";
import type { Chain } from "viem";

import { isTestCredential } from "./request.js";

/** ERC-8262 Oracle `MAX_PROOF_AGE`: a proof older than this (chain time) reverts. */
export const MAX_PROOF_AGE_SECONDS = 60 * 60;
/**
 * How long after the proof time the holder may still press Send proof. The
 * remaining 20 minutes of `MAX_PROOF_AGE_SECONDS` cover the wallet prompt and
 * inclusion.
 */
export const CONFIRM_WINDOW_SECONDS = 40 * 60;
/** The Oracle's attestation TTL. */
const ATTESTATION_TTL_HOURS = 24;

/** The chain is a testnet by viem's own chain definition. */
export function isTestnet(chain: Pick<Chain, "testnet"> | undefined): boolean {
  return chain?.testnet === true;
}

/**
 * The chain chip in the section header: `Base Sepolia testnet` (`wide`), or
 * the chain alone (`narrow`, at 360 px).
 */
export function chainChip(input: { network: string; testnet: boolean }): {
  wide: string;
  narrow: string;
} {
  return {
    wide: input.testnet ? `${input.network} testnet` : input.network,
    narrow: input.network,
  };
}

/** True while a proof dated `proofTimestamp` may still be sent at chain time `chainNow`. */
export function proofSendable(proofTimestamp: number, chainNow: number): boolean {
  return chainNow >= proofTimestamp && chainNow - proofTimestamp <= CONFIRM_WINDOW_SECONDS;
}

/** The jurisdiction slot's name (`JURISDICTIONS` in `@xochi/sdk`). */
export function jurisdictionLabel(jurisdictionId: number): string {
  const entry = Object.entries(JURISDICTIONS).find(([, id]) => id === jurisdictionId);
  return entry === undefined ? `jurisdiction ${String(jurisdictionId)}` : entry[0];
}

/**
 * The public credential type. A test credential is still type 1 on chain
 * (ERC-8262 has no test type), so it says so in one phrase.
 */
export function credentialTypeLabel(credentialType: number, test: boolean): string {
  if (test) return `type ${String(credentialType)} (test: no KYC done)`;
  switch (credentialType) {
    case 1:
      return "type 1 (basic KYC)";
    case 4:
      return "type 4 (institutional)";
    default:
      return `type ${String(credentialType)}`;
  }
}

/** `0x1234...abcd`, for a line that must stay short. */
export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function providerLabel(providerId: bigint): string {
  return `provider ${providerId.toString()}`;
}

export interface SubmitNotice {
  /** The one line shown above the confirm button. */
  headline: string;
  /** "What this reveals": four short lines (public, private, filing, permanence). */
  details: readonly string[];
  /** Shown under Send proof, after Not now: the confirm expires then. */
  deadline: string;
  confirm: string;
  decline: string;
}

/** The filing line: the jurisdiction is a label, and the record counts 24 h. */
function filedLine(jurisdictionId: number): string {
  return `Filed under ${jurisdictionLabel(jurisdictionId)}, a label only; counts ${String(ATTESTATION_TTL_HOURS)} h.`;
}

const PERMANENT_LINE = "Permanent: cannot be deleted; costs gas.";

export function submitNotice(input: {
  network: string;
  testnet: boolean;
  jurisdictionId: number;
  /** The proof's `current_timestamp` (chain seconds). */
  proofTimestamp: number;
  /** When the confirm expires (seconds, device clock). */
  sendBy: number;
  formatTime: (seconds: number) => string;
  credential: Pick<
    IssuedCredential,
    "providerId" | "submitter" | "credentialType" | "credentialAttribute"
  >;
}): SubmitNotice {
  const { network, credential, formatTime } = input;
  const chain = input.testnet ? `${network} testnet` : network;
  const type = credentialTypeLabel(
    credential.credentialType,
    isTestCredential(credential.credentialAttribute),
  );
  return {
    headline: `Publishes a public, permanent record on ${chain}.`,
    details: [
      `Public: wallet ${shortAddress(credential.submitter)}, ${providerLabel(credential.providerId)}, ${type}, root.`,
      "Private: attribute, expiry, documents, trades.",
      filedLine(input.jurisdictionId),
      PERMANENT_LINE,
    ],
    deadline: `send by ${formatTime(input.sendBy)}`,
    confirm: "Send proof",
    decline: "Not now",
  };
}

/** `Providers 1, 2 (2 of 3)`; one signer reads `Provider 1 (1 of 3)`. */
export function signersLabel(signers: readonly bigint[], providerCount: number): string {
  const ids = signers.map((id) => id.toString()).join(", ");
  const noun = signers.length === 1 ? "Provider" : "Providers";
  return `${noun} ${ids} (${String(signers.length)} of ${String(providerCount)})`;
}

/**
 * The proof choice's fixed labels: `Credential`, `Compliance 2 of 3`. M is the
 * highest floor among the offered jurisdictions (`choiceThreshold`), so the
 * label does not change with the jurisdiction; the chosen one's own M of N is
 * in the receipt card.
 */
export function proofChoiceLabel(
  proofType: 4 | 9,
  thresholdM: number,
  providerCount: number,
): string {
  return proofType === 4
    ? "Credential"
    : `Compliance ${String(thresholdM)} of ${String(providerCount)}`;
}

/** The confirm step before a 0x09 transaction: same shape, its own reveals. */
export function complianceSubmitNotice(input: {
  network: string;
  testnet: boolean;
  jurisdictionId: number;
  proofTimestamp: number;
  sendBy: number;
  formatTime: (seconds: number) => string;
  submitter: string;
  signers: readonly bigint[];
  thresholdM: number;
  providerCount: number;
}): SubmitNotice {
  const { network, formatTime } = input;
  const chain = input.testnet ? `${network} testnet` : network;
  const jurisdiction = jurisdictionLabel(input.jurisdictionId);
  const signers = `${input.signers.length === 1 ? "Provider" : "Providers"} ${input.signers.join(", ")}`;
  const signed = `${String(input.signers.length)} of ${String(input.providerCount)}`;
  return {
    headline: `Publishes a public, permanent record on ${chain}.`,
    details: [
      `Public: wallet ${shortAddress(input.submitter)}, ${signers}` +
        (input.testnet ? "; test signals, no screening done." : "."),
      "Private: scores, documents, trades.",
      // 0x09 proves risk under the jurisdiction's threshold and writes its
      // compliance slot: not a label only, unlike the 0x04 filing.
      `Risk under the ${jurisdiction} threshold, signed by ${signed}; counts ${String(ATTESTATION_TTL_HOURS)} h.`,
      PERMANENT_LINE,
    ],
    deadline: `send by ${formatTime(input.sendBy)}`,
    confirm: "Send proof",
    decline: "Not now",
  };
}

/** How the last confirm step ended without sending. */
export type UnsentOutcome = "declined" | "expired";

/**
 * Shown after a confirm step that sent nothing (plan T9). `from` is the
 * credential's provider (0x04) or the providers that signed (0x09).
 */
export function unsentNote(
  outcome: UnsentOutcome,
  from: bigint | { signers: readonly bigint[] },
): string {
  const issued =
    typeof from === "bigint"
      ? `Provider ${from.toString()} issued a credential, but no proof was recorded.`
      : `${from.signers.length === 1 ? "Provider" : "Providers"} ${from.signers.join(", ")} signed, but no proof was recorded.`;
  return outcome === "declined"
    ? `Cancelled. ${issued}`
    : `The proof expired before it was sent. ${issued} Prove again.`;
}
