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
/**
 * How long a recorded proof counts, in hours: the Oracle's attestation TTL,
 * 24 h on the deployments this widget reads. `Oracle.attestationTTL()` is the
 * source of truth: an account holding `CONFIG_ROLE` can change it with
 * `updateAttestationTTL` (1 hour to 30 days). Every "24h" the widget shows
 * comes from here, so a change is one edit.
 */
export const ATTESTATION_TTL_HOURS = 24;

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
 * The public credential type, honestly: a test credential is still type 1 on
 * chain (ERC-8262 has no test type), and World ID's says a human verified it,
 * not that KYC was done, so neither is ever called "basic KYC".
 */
export function credentialTypeLabel(
  credentialType: number,
  test: boolean,
  worldId = false,
): string {
  if (worldId) return "human (World ID)";
  if (test) return "test (no KYC)";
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

/** Display names by decimal provider id (`credentialProof.providerNames`). */
export type ProviderNames = Readonly<Record<string, string>>;

/** `Xochi test issuer` and `Xochi test issuer #1` when named in config, else `Provider 1`. */
export function providerName(
  providerId: bigint,
  names: ProviderNames = {},
): { short: string; long: string } {
  const id = providerId.toString();
  const name = names[id];
  return name === undefined
    ? { short: `Provider ${id}`, long: `Provider ${id}` }
    : { short: name, long: `${name} #${id}` };
}

/**
 * The providers that signed, by name: `Xochi test issuer, Test signer B`;
 * with no name configured, `Providers 1, 2` (`Provider 1` for one).
 */
export function signersText(signers: readonly bigint[], names: ProviderNames = {}): string {
  if (signers.some((id) => names[id.toString()] !== undefined)) {
    return signers.map((id) => providerName(id, names).short).join(", ");
  }
  return `${signers.length === 1 ? "Provider" : "Providers"} ${signers.join(", ")}`;
}

export interface SubmitNotice {
  /** The one line shown above the confirm button. */
  headline: string;
  /** "What this reveals": three short lines (public, private, filing). */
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

/**
 * The confirm's one line, read first: what sending does, that it cannot be
 * undone, and that it costs gas. A renewal adds a record and leaves the old one.
 */
function headline(chain: string, renewal = false): string {
  return renewal
    ? `New permanent record on ${chain}; costs gas.`
    : `Permanent public record on ${chain}; costs gas.`;
}

export function submitNotice(input: {
  network: string;
  testnet: boolean;
  jurisdictionId: number;
  /** The proof's `current_timestamp` (chain seconds). */
  proofTimestamp: number;
  /** When the confirm expires (seconds, device clock). */
  sendBy: number;
  formatTime: (seconds: number) => string;
  providerNames?: ProviderNames;
  /** A valid proof is already recorded: this one is a renewal. */
  renewal?: boolean;
  /** World ID's provider id where the chain sets one: its credential is a human check, not KYC. */
  worldProviderId?: string | null;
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
    input.worldProviderId != null && credential.providerId.toString() === input.worldProviderId,
  );
  return {
    headline: headline(chain, input.renewal),
    details: [
      `Public: wallet ${shortAddress(credential.submitter)}, ${providerName(credential.providerId, input.providerNames).long}, ${type}, root.`,
      "Private: attribute, expiry, documents, trades.",
      filedLine(input.jurisdictionId),
    ],
    deadline: `send by ${formatTime(input.sendBy)}`,
    confirm: "Send proof",
    decline: "Not now",
  };
}

/**
 * `Providers 1, 2 (2 of 3)`; one signer reads `Provider 1 (1 of 3)`; named
 * providers by name (`signersText`).
 */
export function signersLabel(
  signers: readonly bigint[],
  providerCount: number,
  names: ProviderNames = {},
): string {
  return `${signersText(signers, names)} (${String(signers.length)} of ${String(providerCount)})`;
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

/** The proof segment's (i) note (Candidate D look): what the proof says, in one line. */
export function proofChoiceTip(
  proofType: 4 | 9,
  thresholdM: number,
  providerCount: number,
): string {
  return proofType === 4
    ? "One provider's credential, proven on this device"
    : `Risk under threshold, signed by ${String(thresholdM)} of ${String(providerCount)} providers`;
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
  providerNames?: ProviderNames;
  renewal?: boolean;
}): SubmitNotice {
  const { network, formatTime } = input;
  const chain = input.testnet ? `${network} testnet` : network;
  const jurisdiction = jurisdictionLabel(input.jurisdictionId);
  const signers = signersText(input.signers, input.providerNames);
  const signed = `${String(input.signers.length)} of ${String(input.providerCount)}`;
  return {
    headline: headline(chain, input.renewal),
    details: [
      `Public: wallet ${shortAddress(input.submitter)}, ${signers}` +
        (input.testnet ? "; test signals, no screening done." : "."),
      "Private: scores, documents, trades.",
      // 0x09 proves risk under the jurisdiction's threshold and writes its
      // compliance slot: not a label only, unlike the 0x04 filing.
      `Risk under the ${jurisdiction} threshold, signed by ${signed}; counts ${String(ATTESTATION_TTL_HOURS)} h.`,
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
  names: ProviderNames = {},
): string {
  const issued =
    typeof from === "bigint"
      ? `${providerName(from, names).short} issued a credential, but no proof was recorded.`
      : `${signersText(from.signers, names)} signed, but no proof was recorded.`;
  return outcome === "declined"
    ? `Cancelled. ${issued}`
    : `The proof expired before it was sent. ${issued} Prove again.`;
}
