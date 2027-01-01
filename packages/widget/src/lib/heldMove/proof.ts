/**
 * The held-move ownership proof (Riddler item 633):
 * `xochi-held-move-v1:{chainId}:{heldAddress}:{token}:{destination}:{issuedAt}`, lowercase
 * addresses, `native` for ETH, keccak256 of the UTF-8 string signed raw (no EIP-191
 * prefix) by `P''`. Single use; `issuedAt` within now-300 s to now+120 s.
 */

import { keccak256, stringToBytes, type Hex } from "viem";
import { serializeSignature, sign } from "viem/accounts";
import { ERC5564_NATIVE_TOKEN } from "@xochi/signer";

export const wireToken = (token: string) =>
  token.toLowerCase() === ERC5564_NATIVE_TOKEN ? "native" : token.toLowerCase();

export function heldMoveChallenge(params: {
  chainId: number;
  heldAddress: string;
  token: string;
  destination: string;
  issuedAt: number;
}): string {
  return [
    "xochi-held-move-v1",
    String(params.chainId),
    params.heldAddress.toLowerCase(),
    wireToken(params.token),
    params.destination.toLowerCase(),
    String(params.issuedAt),
  ].join(":");
}

export async function signHeldMoveProof(
  privateKey: Hex,
  params: Parameters<typeof heldMoveChallenge>[0],
): Promise<Hex> {
  return signChallenge(privateKey, heldMoveChallenge(params));
}

/** keccak256 of the UTF-8 text, signed raw (no EIP-191 prefix). */
export async function signChallenge(privateKey: Hex, text: string): Promise<Hex> {
  return serializeSignature(await sign({ hash: keccak256(stringToBytes(text)), privateKey }));
}
