/**
 * What the widget tells the holder before the 0x04 transaction, as pure
 * functions so every string is unit-tested without a wallet.
 *
 * Sending the proof writes a public, permanent record on the deployment's
 * chain: the holder's address (the Oracle's subject is `msg.sender`), the
 * provider id and the credential type are public inputs. The credential's
 * attribute, expiry and tree position stay private, and no identity document
 * or trade data is part of the proof. The panel asks for an explicit confirm
 * before the wallet's transaction prompt; declining submits nothing.
 */

import type { IssuedCredential } from "@xochi/sdk";

import { isTestCredential } from "./request.js";
import { CREDENTIAL_PROOF_CHAIN_IDS } from "./settings.js";

/** Every chain the credential proof accepts today is a testnet. */
export function isTestnet(chainId: number): boolean {
  return (CREDENTIAL_PROOF_CHAIN_IDS as readonly number[]).includes(chainId);
}

/** ERC-8262 0x04 credential types (2 and 3 are reserved). */
export function credentialTypeLabel(credentialType: number): string {
  switch (credentialType) {
    case 1:
      return "basic KYC (type 1)";
    case 4:
      return "institutional (type 4)";
    default:
      return `type ${String(credentialType)}`;
  }
}

/** `0x1234...abcd`, for a line that must stay short. */
export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export interface SubmitNotice {
  /** The one line shown above the confirm button. */
  headline: string;
  /** "What this reveals": one short line each. */
  details: readonly string[];
  confirm: string;
  decline: string;
}

export function submitNotice(input: {
  network: string;
  chainId: number;
  issuerHost: string;
  credential: Pick<
    IssuedCredential,
    "providerId" | "submitter" | "credentialType" | "credentialAttribute"
  >;
}): SubmitNotice {
  const { network, credential } = input;
  const testCredential = isTestCredential(credential.credentialAttribute);
  const chain = isTestnet(input.chainId) ? `${network} (testnet)` : network;
  const provider = `provider ${credential.providerId.toString()} (${input.issuerHost})`;
  return {
    headline: `Sending this proof creates a public, permanent record on ${chain}.`,
    details: [
      `Public: your wallet ${shortAddress(credential.submitter)}, ${provider} and the credential type, ${credentialTypeLabel(credential.credentialType)}.`,
      ...(testCredential
        ? ["Test credential: issued to any wallet, with no identity check. It is not KYC."]
        : []),
      "Not shared: no identity documents, personal details or trades.",
      "It cannot be deleted later. You pay the network fee.",
      "Not now sends nothing. You keep Standard access.",
    ],
    confirm: "Send proof",
    decline: "Not now",
  };
}

/** Shown after the holder declines the notice. */
export function declinedNote(network: string): string {
  return `Cancelled. Nothing was recorded on ${network}.`;
}
