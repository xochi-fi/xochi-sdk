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
 * The section's tags: the chain when it is a testnet, and "Test credential"
 * only once the issuer returned a credential with the test attribute.
 */
export function credentialTags(input: {
  network: string;
  testnet: boolean;
  lastCredential: Pick<IssuedCredential, "credentialAttribute"> | null;
}): string[] {
  const tags = input.testnet ? [`${input.network} testnet`] : [];
  const test =
    input.lastCredential !== null && isTestCredential(input.lastCredential.credentialAttribute);
  return test ? [...tags, "Test credential"] : tags;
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
  if (test) return `type ${String(credentialType)}, recorded as basic KYC; no KYC was done`;
  switch (credentialType) {
    case 1:
      return "type 1, basic KYC";
    case 4:
      return "type 4, institutional";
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
  /** "What this reveals": one short line each. */
  details: readonly string[];
  /** Shown next to the buttons: the confirm expires then. */
  deadline: string;
  confirm: string;
  decline: string;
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
  credential: Pick<
    IssuedCredential,
    "providerId" | "submitter" | "credentialType" | "credentialAttribute"
  >;
}): SubmitNotice {
  const { network, credential, formatTime } = input;
  const chain = input.testnet ? `${network} (testnet)` : network;
  const provider = providerLabel(credential.providerId);
  const type = credentialTypeLabel(
    credential.credentialType,
    isTestCredential(credential.credentialAttribute),
  );
  const jurisdiction = jurisdictionLabel(input.jurisdictionId);
  return {
    headline: `Sending this proof creates a public, permanent record on ${chain}.`,
    details: [
      `Public: your wallet ${shortAddress(credential.submitter)}, ${provider} and the credential type (${type}).`,
      `Filed under ${jurisdiction}, a label only: no ${jurisdiction} rules are checked.`,
      `Dated ${formatTime(input.proofTimestamp)}; counts for ${String(ATTESTATION_TTL_HOURS)} h once recorded.`,
      `The credential root ties your wallet to when ${provider} published it.`,
      "Not shared: no identity documents, personal details or trades.",
      "It cannot be deleted. You pay the network fee.",
      "Not now: no proof is recorded and you keep Standard access.",
    ],
    deadline: `Send by ${formatTime(input.sendBy)}`,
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

/** The proof choice: `Credential` or `Compliance (2 of 3 providers)`. */
export function proofChoiceLabel(
  proofType: 4 | 9,
  thresholdM: number,
  providerCount: number,
): string {
  return proofType === 4
    ? "Credential"
    : `Compliance (${String(thresholdM)} of ${String(providerCount)} providers)`;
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
  const chain = input.testnet ? `${network} (testnet)` : network;
  const jurisdiction = jurisdictionLabel(input.jurisdictionId);
  const signed = signersLabel(input.signers, input.providerCount);
  return {
    headline: `Sending this proof creates a public, permanent record on ${chain}.`,
    details: [
      `Public: your wallet ${shortAddress(input.submitter)} and which providers signed: ${signed}.`,
      `Claims your risk is under the ${jurisdiction} threshold, signed by at least ${String(input.thresholdM)}.`,
      ...(input.testnet ? ["Test signals: no screening was done."] : []),
      `Dated ${formatTime(input.proofTimestamp)}; counts for ${String(ATTESTATION_TTL_HOURS)} h once recorded.`,
      "Not shared: scores, identity documents, personal details or trades.",
      "It cannot be deleted. You pay the network fee.",
      "Not now: no proof is recorded.",
    ],
    deadline: `Send by ${formatTime(input.sendBy)}`,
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
