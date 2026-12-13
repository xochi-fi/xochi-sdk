/**
 * The EIP-7702 authorization a first `eip7702` claim op asks the stealth key to sign,
 * checked against what this client knows (item 416, plan §3 "xochi claim").
 *
 * `verifyEip7702ClaimUserOp` already builds the tuple from the op's `eip7702Auth`
 * under the pinned delegate and the scanned chain. This adds the checks a signature
 * that hands over the whole account deserves, each against a value the server did
 * not supply:
 *
 * - the delegate is in `TRUSTED_7702_DELEGATES` for the payment's chain;
 * - `chainId` equals the payment's chain and is not 0 (0 authorizes every chain);
 * - the digest is recomputed, `keccak256(0x05 || rlp([chainId, address, nonce]))`,
 *   and when the server served one (`authorization.digest`, Riddler docs/api/xochi.md)
 *   it must be that digest and its tuple must be the op's.
 */

import {
  computeEip7702AuthorizationHash,
  sameAddressish,
  sameNumeric,
  type Eip7702AuthorizationRequest,
} from "@xochi/signer";
import { isTrusted7702Delegate } from "@xochi/client";

/** `/claim/prepare`'s `authorization`, as Riddler serves it on a first op. */
export interface ServedAuthorization {
  chainId?: unknown;
  address?: unknown;
  nonce?: unknown;
  digest?: unknown;
}

export type AuthorizationCheck = { ok: true; digest: string } | { ok: false; reason: string };

export const AUTHORIZATION_REFUSED = "The account delegation could not be verified.";

export function checkEip7702Authorization(
  auth: Eip7702AuthorizationRequest,
  paymentChainId: number,
  served?: ServedAuthorization | null,
): AuthorizationCheck {
  const refuse = (): AuthorizationCheck => ({ ok: false, reason: AUTHORIZATION_REFUSED });
  if (!Number.isSafeInteger(paymentChainId) || paymentChainId <= 0) return refuse();
  let chainId: bigint;
  try {
    chainId = BigInt(auth.chainId);
  } catch {
    return refuse();
  }
  if (chainId === 0n || chainId !== BigInt(paymentChainId)) return refuse();
  if (typeof auth.address !== "string" || !isTrusted7702Delegate(auth.address, paymentChainId))
    return refuse();

  let digest: string;
  try {
    digest = computeEip7702AuthorizationHash(auth);
  } catch {
    return refuse();
  }

  if (served !== undefined && served !== null) {
    if (
      typeof served.address !== "string" ||
      !sameAddressish(served.address, auth.address) ||
      (typeof served.chainId !== "string" && typeof served.chainId !== "number") ||
      !sameNumeric(served.chainId, paymentChainId) ||
      (typeof served.nonce !== "string" && typeof served.nonce !== "number") ||
      !sameNumeric(served.nonce, auth.nonce) ||
      typeof served.digest !== "string" ||
      served.digest.toLowerCase() !== digest.toLowerCase()
    )
      return refuse();
  }
  return { ok: true, digest };
}
