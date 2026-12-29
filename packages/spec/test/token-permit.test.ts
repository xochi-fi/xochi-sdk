import { ethers } from "ethers";
import { expect, it } from "vitest";

import { vectors } from "../conformance/token-permit.json";

it("pins each invalid signature on the exact Ethereum EURC permit once", () => {
  const exact = vectors.find(
    (v) =>
      v.chain_id === 1 &&
      v.token === "0x1abaea1f7c830bd89acc67ec4af516284b1bc33c" &&
      v.token_permit.value === v.permitted_amount,
  )!;
  const cases = exact.invalid_signatures!;
  expect(cases.map(({ name }) => name).sort()).toEqual([
    "compact",
    "high_s",
    "other_signer",
    "parity_v",
  ]);
  const signature = (name: string) => cases.find((c) => c.name === name)!.signature;
  const valid = ethers.Signature.from(exact.token_permit.signature);
  expect(ethers.recoverAddress(exact.digest, valid).toLowerCase()).toBe(exact.message.owner);
  expect(signature("parity_v")).toBe(
    ethers.concat([valid.r, valid.s, ethers.toBeHex(valid.yParity)]),
  );
  expect(signature("compact")).toBe(valid.compactSerialized);

  const high = signature("high_s");
  expect(high.slice(0, 66)).toBe(valid.r);
  const s = BigInt("0x" + high.slice(66, 130));
  expect(s).toBeGreaterThan(ethers.N / 2n);
  expect(s).toBe(ethers.N - BigInt(valid.s));
  expect(high.slice(130)).toBe(valid.v === 27 ? "1c" : "1b");

  const other = signature("other_signer");
  expect(other).toMatch(/^0x[0-9a-f]{128}1[bc]$/);
  expect(ethers.recoverAddress(exact.digest, other).toLowerCase()).not.toBe(exact.message.owner);
});
