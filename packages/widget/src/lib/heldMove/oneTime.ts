/**
 * A recipient's one-time address, derived in the app so Riddler never learns who pays
 * whom (ERC-5564 scheme 1). The ephemeral key stays here: Riddler gets only R and the view
 * tag, and the op it serves is checked against a fresh recomputation before signing.
 */

import { getAddress, type Address } from "viem";
import { computeStealthAddress } from "@xochi/signer";
import type { StealthRecipient } from "../../pages/send/stealthRecipient.js";

export interface OneTimeAddress {
  address: Address;
  ephemeralPubKey: string;
  viewTag: number;
  ephemeralPrivKey: Uint8Array;
}

const settle = (recipient: StealthRecipient, ephemeralPrivKey: Uint8Array) =>
  computeStealthAddress(
    {
      spendingPubKey: recipient.spendingPubKey,
      viewingPubKey: recipient.viewingPubKey,
      chainId: 0,
    },
    ephemeralPrivKey,
  );

export function newOneTimeAddress(
  recipient: StealthRecipient,
  random: (length: number) => Uint8Array = (length) =>
    crypto.getRandomValues(new Uint8Array(length)),
): OneTimeAddress {
  const ephemeralPrivKey = random(32);
  const settlement = settle(recipient, ephemeralPrivKey);
  return {
    address: getAddress(settlement.stealthAddress),
    ephemeralPubKey: settlement.ephemeralPubKey.toLowerCase(),
    viewTag: settlement.viewTag,
    ephemeralPrivKey,
  };
}

/** Whether the keys still give this address, R and view tag. */
export function oneTimeHolds(recipient: StealthRecipient, oneTime: OneTimeAddress): boolean {
  try {
    const again = settle(recipient, oneTime.ephemeralPrivKey);
    return (
      again.stealthAddress.toLowerCase() === oneTime.address.toLowerCase() &&
      again.ephemeralPubKey.toLowerCase() === oneTime.ephemeralPubKey &&
      again.viewTag === oneTime.viewTag
    );
  } catch {
    return false;
  }
}

export const wipeOneTime = (oneTime: OneTimeAddress) => oneTime.ephemeralPrivKey.fill(0);
