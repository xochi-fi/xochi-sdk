/**
 * EIP-7702 stealth claim: an EntryPoint v0.8 UserOp whose sender is `address(P')`,
 * delegated to Simple7702Account by an authorization the stealth key signs.
 *
 * `vectors/eip7702-claim-vectors.json` is viem's output (generator in
 * `vectors/generators/`): the userOpHash with an authorization, the authorization
 * digest and its signature. The ops spend the ScopeLift vectors' `address(P')`.
 */

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { ethers } from "ethers";
import {
  EIP7702_FACTORY_MARKER,
  computeEip7702AuthorizationHash,
  computeUserOpHash,
  signEip7702Authorization,
  verifyClaimUserOp,
  verifyEip7702ClaimUserOp,
  type UserOperationV08,
  type VerifyEip7702ClaimUserOpParams,
} from "@xochi/signer";

interface Vector {
  name: string;
  chain_id: number;
  stealth_priv: string;
  stealth_address: string;
  recipient: string;
  token: string;
  amount: string;
  user_operation: UserOperationV08;
  user_op_hash: string;
  authorization: { hash: string; r: string; s: string; yParity: number } | null;
}

const file = JSON.parse(
  readFileSync(new URL("./vectors/eip7702-claim-vectors.json", import.meta.url), "utf8"),
) as { entry_point: string; delegate: string; vectors: Vector[] };
const { entry_point: ENTRY_POINT, delegate: DELEGATE, vectors } = file;
const byName = (name: string) => vectors.find((v) => v.name === name)!;

describe("EIP-7702 userOpHash and authorization, held to viem", () => {
  for (const v of vectors) {
    it(`${v.name}: computeUserOpHash`, () => {
      expect(computeUserOpHash(v.user_operation, ENTRY_POINT, v.chain_id)).toBe(v.user_op_hash);
    });

    if (v.authorization) {
      const auth = v.authorization;
      it(`${v.name}: authorization digest and signature`, () => {
        const request = { chainId: v.chain_id, address: DELEGATE, nonce: 0 };
        expect(computeEip7702AuthorizationHash(request)).toBe(auth.hash);
        const signed = signEip7702Authorization(request, v.stealth_priv);
        expect(signed).toMatchObject({
          address: DELEGATE,
          chainId: ethers.toQuantity(v.chain_id),
          nonce: "0x0",
          r: auth.r,
          s: auth.s,
          yParity: ethers.toQuantity(auth.yParity),
        });
        const sig = { r: signed.r, s: signed.s, yParity: Number(signed.yParity) as 0 | 1 };
        expect(ethers.recoverAddress(auth.hash, sig).toLowerCase()).toBe(
          v.stealth_address.toLowerCase(),
        );
      });
    }
  }

  it("the hash commits to the delegate, not the marker", () => {
    const v = byName("first-claim-mainnet");
    const other = {
      ...v.user_operation,
      eip7702Auth: { address: "0x" + "11".repeat(20), chainId: "0x1", nonce: "0x0" },
    };
    expect(computeUserOpHash(other, ENTRY_POINT, 1)).not.toBe(v.user_op_hash);
  });

  it("accepts the short 0x7702 marker alto pads itself", () => {
    const v = byName("first-claim-mainnet");
    expect(computeUserOpHash({ ...v.user_operation, factory: "0x7702" }, ENTRY_POINT, 1)).toBe(
      v.user_op_hash,
    );
  });

  it("never signs a chainId-0 authorization, which is valid on every chain", () => {
    const v = byName("first-claim-mainnet");
    const request = { chainId: 0, address: DELEGATE, nonce: 0 };
    expect(() => computeEip7702AuthorizationHash(request)).toThrow(/chainId is 0/);
    expect(() => signEip7702Authorization(request, v.stealth_priv)).toThrow(/chainId is 0/);
  });
});

function paramsFor(
  v: Vector,
  overrides: Partial<VerifyEip7702ClaimUserOpParams> = {},
): VerifyEip7702ClaimUserOpParams {
  return {
    userOperation: v.user_operation,
    entryPoint: ENTRY_POINT,
    servedUserOpHash: v.user_op_hash,
    servedChainId: v.chain_id,
    expectedChainId: v.chain_id,
    stealthAddress: v.stealth_address,
    recipientAddress: v.recipient,
    expectedOwner: v.stealth_address,
    trustedDelegates: [DELEGATE],
    announced: { token: v.token.toLowerCase() },
    ...overrides,
  };
}

/** Serve `op` with the hash this client computes for it, so only the targeted check fails. */
function served(v: Vector, op: UserOperationV08): Partial<VerifyEip7702ClaimUserOpParams> {
  return { userOperation: op, servedUserOpHash: computeUserOpHash(op, ENTRY_POINT, v.chain_id) };
}

describe("verifyEip7702ClaimUserOp", () => {
  it("first claim: verifies and returns the authorization to sign, from pinned fields", () => {
    const v = byName("first-claim-mainnet");
    const result = verifyEip7702ClaimUserOp(paramsFor(v));
    expect(result).toEqual({
      ok: true,
      decoded: { token: v.token, amount: BigInt(v.amount) },
      announced: { token: v.token.toLowerCase() },
      authorization: { chainId: 1, address: DELEGATE, nonce: "0x0" },
    });
  });

  it("first claim on Base binds the authorization to 8453", () => {
    const result = verifyEip7702ClaimUserOp(paramsFor(byName("first-claim-base")));
    expect(result.ok && result.authorization?.chainId).toBe(8453);
  });

  it("already-delegated P': verifies with no authorization", () => {
    const result = verifyEip7702ClaimUserOp(paramsFor(byName("delegated-claim-mainnet")));
    expect(result.ok && result.authorization).toBeNull();
  });

  const v = byName("first-claim-mainnet");
  const op = v.user_operation;
  const auth = op.eip7702Auth as Record<string, unknown>;
  const refusals: [string, Partial<VerifyEip7702ClaimUserOpParams>, string][] = [
    [
      "an untrusted delegate",
      served(v, { ...op, eip7702Auth: { ...auth, address: "0x" + "66".repeat(20) } }),
      "The operation names an unexpected account factory.",
    ],
    ["no trusted delegate on this chain", { trustedDelegates: [] }, "unexpected account factory"],
    [
      "an authorization for another chain",
      served(v, { ...op, eip7702Auth: { ...auth, chainId: "0x2105" } }),
      "The operation was built for a different network.",
    ],
    [
      "a chainId-0 authorization",
      served(v, { ...op, eip7702Auth: { ...auth, chainId: "0x0" } }),
      "different network",
    ],
    [
      "a SimpleAccountFactory deploy",
      served(v, { ...op, factory: "0x13E9ed32155810FDbd067D4522C492D6f68E5944" }),
      "unexpected account factory",
    ],
    [
      "factoryData behind the marker",
      served(v, { ...op, factoryData: "0xdeadbeef" }),
      "unexpected account factory",
    ],
    [
      "the marker with no authorization",
      served(v, { ...op, eip7702Auth: undefined }),
      "unexpected account factory",
    ],
    [
      "an authorization with no marker",
      served(v, { ...op, factory: undefined }),
      "unexpected account factory",
    ],
    [
      "a sender that is not the signing key",
      { expectedOwner: "0x" + "22".repeat(20) },
      "The operation would hand the account to a different owner.",
    ],
    [
      "a sender that is not the announced address",
      { stealthAddress: "0x" + "22".repeat(20) },
      "different owner",
    ],
    ["a served chain other than the scanned one", { servedChainId: 8453 }, "different network"],
    ["a hash over a different op", { servedUserOpHash: "0x" + "00".repeat(32) }, "not this op's"],
    ["a different recipient", { recipientAddress: "0x" + "33".repeat(20) }, "transfers to"],
    [
      "another token than announced",
      { announced: { token: "0x" + "44".repeat(20) } },
      "sweeps token",
    ],
    ["no announcement", { announced: null }, "does not say which token"],
    ["no op", { userOperation: undefined }, "did not send the operation"],
    ["no paymaster", served(v, { ...op, paymaster: undefined }), "names no paymaster"],
  ];

  for (const [what, overrides, reason] of refusals) {
    it(`refuses ${what}`, () => {
      const result = verifyEip7702ClaimUserOp(paramsFor(v, overrides));
      expect(result.ok).toBe(false);
      expect(!result.ok && result.reason).toContain(reason);
    });
  }

  it("a 7702 op is refused by the SimpleAccount verifier, so a legacy payment never signs one", () => {
    const result = verifyClaimUserOp({
      userOperation: op,
      entryPoint: ENTRY_POINT,
      servedUserOpHash: v.user_op_hash,
      servedChainId: 1,
      expectedChainId: 1,
      counterfactualAddress: v.stealth_address,
      recipientAddress: v.recipient,
      expectedOwner: v.stealth_address,
      announced: {
        token: v.token.toLowerCase(),
        factory: "0x13E9ed32155810FDbd067D4522C492D6f68E5944",
        salt: 0n,
      },
    });
    expect(result).toEqual({
      ok: false,
      reason: "The operation names an unexpected account factory.",
    });
  });

  it("the marker constant is 0x7702 padded to 20 bytes", () => {
    expect(EIP7702_FACTORY_MARKER).toBe("0x7702" + "0".repeat(36));
  });
});
