/**
 * The authorization a first `eip7702` claim signs hands over the whole account, so
 * every field is checked against what this build knows. Digests from `@xochi/spec`
 * `conformance/stealth-7702.json` (`authorization`).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SIMPLE_7702_ACCOUNT } from "@xochi/client";
import { AUTHORIZATION_REFUSED, checkEip7702Authorization } from "./eip7702Authorization.js";

interface AuthVector {
  name: string;
  chain_id: number;
  address: string;
  nonce: number;
  expected_digest: string;
}
const { authorization } = JSON.parse(
  readFileSync(new URL("../../../spec/conformance/stealth-7702.json", import.meta.url), "utf8"),
) as { authorization: { vectors: AuthVector[] } };

const refused = { ok: false, reason: AUTHORIZATION_REFUSED };

describe("checkEip7702Authorization", () => {
  it.each(authorization.vectors)("recomputes the spec digest: $name", (vector) => {
    const auth = { chainId: vector.chain_id, address: vector.address, nonce: vector.nonce };
    // 84532 and the rest are all pinned in this build.
    expect(checkEip7702Authorization(auth, vector.chain_id)).toEqual({
      ok: true,
      digest: vector.expected_digest,
    });
    // And the served tuple, when it agrees, passes.
    expect(
      checkEip7702Authorization(auth, vector.chain_id, {
        chainId: vector.chain_id,
        address: vector.address.toUpperCase().replace("0X", "0x"),
        nonce: `0x${vector.nonce.toString(16)}`,
        digest: vector.expected_digest,
      }),
    ).toEqual({ ok: true, digest: vector.expected_digest });
  });

  it("refuses a served digest that is not the recomputed one", () => {
    const auth = { chainId: 8453, address: SIMPLE_7702_ACCOUNT, nonce: 0 };
    expect(
      checkEip7702Authorization(auth, 8453, {
        chainId: 8453,
        address: SIMPLE_7702_ACCOUNT,
        nonce: 0,
        digest: `0x${"00".repeat(32)}`,
      }),
    ).toEqual(refused);
  });

  it.each([
    ["another chain", { chainId: 1 }],
    ["another delegate", { address: `0x${"66".repeat(20)}` }],
    ["another nonce", { nonce: 1 }],
    ["no digest", { digest: undefined }],
  ])("refuses a served tuple naming %s", (_, change) => {
    const auth = { chainId: 8453, address: SIMPLE_7702_ACCOUNT, nonce: 0 };
    const { digest } = checkEip7702Authorization(auth, 8453) as { digest: string };
    expect(
      checkEip7702Authorization(auth, 8453, {
        chainId: 8453,
        address: SIMPLE_7702_ACCOUNT,
        nonce: 0,
        digest,
        ...change,
      }),
    ).toEqual(refused);
  });

  it("refuses an unpinned delegate, on every chain", () => {
    for (const chainId of [1, 8453, 42161, 84532]) {
      expect(
        checkEip7702Authorization({ chainId, address: `0x${"66".repeat(20)}`, nonce: 0 }, chainId),
      ).toEqual(refused);
    }
  });

  it("refuses a delegate pinned only on another chain", () => {
    expect(
      checkEip7702Authorization({ chainId: 10, address: SIMPLE_7702_ACCOUNT, nonce: 0 }, 10),
    ).toEqual(refused);
  });

  it("refuses chainId 0 (valid on every chain) and a chain other than the payment's", () => {
    expect(
      checkEip7702Authorization({ chainId: 0, address: SIMPLE_7702_ACCOUNT, nonce: 0 }, 8453),
    ).toEqual(refused);
    expect(
      checkEip7702Authorization({ chainId: 0, address: SIMPLE_7702_ACCOUNT, nonce: 0 }, 0),
    ).toEqual(refused);
    expect(
      checkEip7702Authorization({ chainId: 1, address: SIMPLE_7702_ACCOUNT, nonce: 0 }, 8453),
    ).toEqual(refused);
  });
});
