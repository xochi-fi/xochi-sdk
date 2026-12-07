/**
 * Credential trees for ATTESTATION (0x04), held to the circuit's own vector:
 * ERC-8262 `circuits/attestation/Prover.toml` (provider 42, submitter 0xdead,
 * KYC basic, attribute 999, expiry 2000000000, singleton tree at index 0).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Barretenberg } from "@aztec-foundation/bb.js";

import {
  CredentialTree,
  DOMAIN_INTERNAL,
  credentialLeaf,
  type Credential,
} from "../src/credentials.js";
import { bytesToHex, fieldToBytes } from "../src/inputs/field-bytes.js";

/** `credential_root` in ERC-8262 circuits/attestation/Prover.toml. */
const PROVER_TOML_ROOT = "0x24ce58f9ed6ca066d25f66b15b0eb1dccebe6e457f5aa0fcd353d82d539f5ed5";

const PROVER_TOML_CREDENTIAL: Credential = {
  providerId: 42n,
  submitter: "0x000000000000000000000000000000000000dEaD",
  credentialType: 1,
  credentialAttribute: 999n,
  expiryTimestamp: 2_000_000_000n,
};

let api: Barretenberg;

beforeAll(async () => {
  api = await Barretenberg.new();
}, 30_000);

afterAll(async () => {
  await api.destroy();
});

async function rootFromPath(leaf: bigint, index: bigint, path: string[]): Promise<string> {
  // Independent fold of compute_merkle_root, for the multi-leaf case.
  let current = leaf;
  for (let depth = 0; depth < 20; depth += 1) {
    const sibling = BigInt(path[depth] ?? "0");
    const right = (index >> BigInt(depth)) & 1n;
    const [l, r] = right === 1n ? [sibling, current] : [current, sibling];
    const out = await api.pedersenHash({
      inputs: [DOMAIN_INTERNAL, l, r].map(fieldToBytes),
      hashIndex: 0,
    });
    current = BigInt(bytesToHex(out.hash));
  }
  return bytesToHex(fieldToBytes(current));
}

describe("CredentialTree", () => {
  it("reproduces the attestation circuit's Prover.toml root", async () => {
    const tree = await CredentialTree.build(api, [PROVER_TOML_CREDENTIAL]);
    expect(tree.root).toBe(PROVER_TOML_ROOT);
    const issued = tree.issued(0);
    expect(issued.merkleIndex).toBe(0n);
    expect(issued.merklePath).toEqual(Array(20).fill(`0x${"0".repeat(64)}`));
  });

  it("returns paths that fold to the root for every leaf", async () => {
    const credentials = [0xa1, 0xa2, 0xa3, 0xa4, 0xa5].map((n) => ({
      ...PROVER_TOML_CREDENTIAL,
      submitter: `0x${n.toString(16).padStart(40, "0")}` as const,
    }));
    const tree = await CredentialTree.build(api, credentials);
    for (let index = 0; index < credentials.length; index += 1) {
      const issued = tree.issued(index);
      const leaf = await credentialLeaf(api, credentials[index] as Credential);
      expect(await rootFromPath(leaf, issued.merkleIndex, issued.merklePath)).toBe(tree.root);
    }
  });

  it("binds the leaf to the submitter and refuses mixed providers or empty trees", async () => {
    const alice = await credentialLeaf(api, {
      ...PROVER_TOML_CREDENTIAL,
      submitter: "0x00000000000000000000000000000000000a11cE",
    });
    const bob = await credentialLeaf(api, {
      ...PROVER_TOML_CREDENTIAL,
      submitter: "0x0000000000000000000000000000000000000b0b",
    });
    expect(alice).not.toBe(bob);
    await expect(
      CredentialTree.build(api, [
        PROVER_TOML_CREDENTIAL,
        { ...PROVER_TOML_CREDENTIAL, providerId: 7n },
      ]),
    ).rejects.toThrow(/same provider/);
    await expect(CredentialTree.build(api, [])).rejects.toThrow(/at least one/);
    await expect(
      CredentialTree.build(api, [{ ...PROVER_TOML_CREDENTIAL, credentialType: 9 }]),
    ).rejects.toThrow();
    const tree = await CredentialTree.build(api, [PROVER_TOML_CREDENTIAL]);
    expect(() => tree.issued(1)).toThrow(/no credential at index 1/);
  });
});
