// The EIP-7702 initCode rule shared by the claim and cash-out verifiers. INTERNAL: not
// re-exported from the barrel.

import { isEip7702FactoryMarker, type Eip7702AuthorizationRequest } from "./erc4337";
import { sameAddressish, sameNumeric } from "./compare";

export type Eip7702InitCodeCheck =
  | { ok: true; authorization: Eip7702AuthorizationRequest | null }
  | { ok: false; why: "account_code" | "chain" };

/**
 * An op from `address(P')` either carries no initCode and no authorization (already
 * delegated), or the EIP-7702 marker, empty `factoryData` and an `eip7702Auth` naming a
 * trusted delegate on `expectedChainId`. The returned authorization is built from checked
 * fields only; its nonce comes from the op, which can make it inert but never valid
 * elsewhere, because the chain and delegate are pinned.
 */
export function checkEip7702InitCode(
  op: { factory?: unknown; factoryData?: unknown; eip7702Auth?: unknown },
  trustedDelegates: readonly string[],
  expectedChainId: number,
): Eip7702InitCodeCheck {
  const auth = op.eip7702Auth;
  if (op.factory === undefined || op.factory === null) {
    if (auth !== undefined && auth !== null) return { ok: false, why: "account_code" };
    return { ok: true, authorization: null };
  }
  if (!isEip7702FactoryMarker(op.factory)) return { ok: false, why: "account_code" };
  if (op.factoryData !== undefined && op.factoryData !== null && op.factoryData !== "0x") {
    return { ok: false, why: "account_code" };
  }
  if (typeof auth !== "object" || auth === null) return { ok: false, why: "account_code" };
  const { address, chainId, nonce } = auth as Record<string, unknown>;
  if (
    typeof address !== "string" ||
    !trustedDelegates.some((delegate) => sameAddressish(delegate, address))
  ) {
    return { ok: false, why: "account_code" };
  }
  if (
    (typeof chainId !== "string" && typeof chainId !== "number") ||
    !sameNumeric(chainId, expectedChainId)
  ) {
    return { ok: false, why: "chain" };
  }
  if (typeof nonce !== "string" && typeof nonce !== "number" && typeof nonce !== "bigint") {
    return { ok: false, why: "account_code" };
  }
  return { ok: true, authorization: { chainId: expectedChainId, address, nonce } };
}
