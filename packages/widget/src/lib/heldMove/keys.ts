/**
 * The private key of a held address `P''`, from the keys that found it and the address
 * whose claim paid it (`@xochi/spec` SPEC §2.4). Refuses unless it controls exactly the
 * row's address.
 */

import { bytesToHex, type Hex } from "viem";
import { deriveStealthOwner, restealthDestination, type StealthKeys } from "@xochi/signer";
import type { HeldPayment } from "../restealth.js";

type HeldKeys = Pick<
  StealthKeys,
  "spendingKey" | "viewingKey" | "spendingPubKey" | "viewingPubKey"
>;

export function heldPrivateKey(keys: HeldKeys, row: Pick<HeldPayment, "address" | "source">): Hex {
  const { stealthAddress, ephemeralPubKey } = restealthDestination(keys, row.source);
  if (stealthAddress.toLowerCase() !== row.address.toLowerCase())
    throw new Error("Held address is not a restealth destination of these keys");
  const owner = deriveStealthOwner({ ephemeralPubKey }, keys.spendingKey, keys.viewingKey);
  if (owner.stealthEOA.toLowerCase() !== row.address.toLowerCase())
    throw new Error("Derived key does not control the held address");
  const key = bytesToHex(owner.stealthPrivKey);
  owner.stealthPrivKey.fill(0);
  return key;
}
