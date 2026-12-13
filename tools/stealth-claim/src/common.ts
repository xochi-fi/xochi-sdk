// Shared claim plumbing: recovering `p'` for one payment, and the claim calldata.

import { ethers } from "ethers";
import { deriveStealthOwner, type StealthKeys } from "@xochi/signer";

const ERC20 = new ethers.Interface([
  "function transfer(address to, uint256 amount) returns (bool)",
]);
const ACCOUNT = new ethers.Interface(["function execute(address dest, uint256 value, bytes func)"]);

/** A payment's per-payment key, held in memory only. */
export interface StealthKey {
  /** `p'`, 0x hex. Never printed, never sent. */
  privateKey: string;
  /** `address(P')`. */
  address: string;
}

/**
 * `p'` for the payment announced with `ephemeralPubKey`. Refuses unless it controls
 * `expectedEOA` (the `stealthEOA` a scan printed), so a mistyped key fails here, not on chain.
 */
export function recoverStealthKey(
  keys: StealthKeys,
  ephemeralPubKey: string,
  expectedEOA: string,
): StealthKey {
  const { stealthPrivKey, stealthEOA } = deriveStealthOwner(
    { ephemeralPubKey },
    keys.spendingKey,
    keys.viewingKey,
  );
  if (stealthEOA.toLowerCase() !== expectedEOA.toLowerCase()) {
    throw new Error(
      `these keys derive ${stealthEOA} for that ephemeral key, not ${expectedEOA}: wrong wallet or wrong payment`,
    );
  }
  return { privateKey: ethers.hexlify(stealthPrivKey), address: stealthEOA };
}

/** `transfer(to, amount)`. */
export function encodeTransfer(to: string, amount: bigint): string {
  return ERC20.encodeFunctionData("transfer", [to, amount]);
}

/**
 * `execute(token, 0, transfer(to, amount))`: the one call a claim op makes, for both
 * SimpleAccount and Simple7702Account (same `execute` ABI).
 *
 * The signer decodes this shape (`decodeErc20TransferExecute`, which every op is checked
 * against before signing) but does not build it. Pinned to `@xochi/spec`
 * `userop-eip7702.json` callData (test/spec-vectors.test.ts).
 */
export function encodeExecuteTransfer(token: string, to: string, amount: bigint): string {
  return ACCOUNT.encodeFunctionData("execute", [token, 0n, encodeTransfer(to, amount)]);
}

/** JSON with bigints as decimal strings. */
export function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2);
}
