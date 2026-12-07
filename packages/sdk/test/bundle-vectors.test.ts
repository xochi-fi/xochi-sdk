/**
 * Cross-package bundle vectors (`@xochi/spec` erc8262/bundle-vectors.json, derived
 * independently of this package): the SDK's credential tree, input builders,
 * `bundlePublicInputs` and `decodeBundlePublicInputs` must reproduce every
 * case. `@xochi/provider` checks its side of the same file, and
 * integration-bundles.test.ts holds the layout to real proofs on the Oracle.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { Barretenberg } from "@aztec-foundation/bb.js";
import { getAddress, hexToBytes, keccak256, type Address, type Hex } from "viem";

import {
  BUNDLE_PUBLIC_INPUT_NAMES,
  CredentialTree,
  NonCanonicalPublicInputError,
  PROOF_TYPE_NAMES,
  PROOF_TYPES,
  bundlePublicInputs,
  decodeBundlePublicInputs,
  encodePublicInputs,
} from "../src/index.js";
import { buildAttestationInputs } from "../src/inputs/attestation.js";
import { buildComplianceMultiSignedInputs } from "../src/inputs/compliance-multi-signed.js";
import { buildComplianceSignedInputs } from "../src/inputs/compliance-signed.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- vector JSON */
const VECTORS = JSON.parse(
  readFileSync(new URL("../../spec/erc8262/bundle-vectors.json", import.meta.url), "utf8"),
) as { public_input_names: Record<string, string[]>; vectors: any[] };

const byType = (proofType: number): any[] =>
  VECTORS.vectors.filter((vector) => vector.proof_type === proofType);

let api: Barretenberg;

beforeAll(async () => {
  api = await Barretenberg.new();
}, 30_000);

afterAll(async () => {
  await api.destroy();
});

function expectOracleSide(proofType: 4 | 7 | 9, vector: any, words: Hex[]): void {
  expect(words).toEqual(vector.sdk.public_inputs);
  const encoded = encodePublicInputs(words);
  expect(keccak256(encoded)).toBe(vector.oracle.public_inputs_hash);
  const decoded = decodeBundlePublicInputs(proofType, encoded);
  const json = JSON.parse(
    JSON.stringify(decoded, (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  ) as Record<string, unknown>;
  const expected = vector.oracle.decoded as Record<string, unknown>;
  const renamed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(json)) {
    renamed[key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = value;
  }
  delete renamed.proof_type;
  expect(renamed).toEqual(expected);
}

describe("public-input layout", () => {
  it.each([4, 7, 9] as const)("0x0%i matches the circuit ABI and the vectors", (proofType) => {
    const artifact = JSON.parse(
      readFileSync(
        new URL(`../circuits/${PROOF_TYPE_NAMES[proofType]}.json`, import.meta.url),
        "utf8",
      ),
    ) as { abi: { parameters: { name: string; visibility: string }[] } };
    const fromCircuit = artifact.abi.parameters
      .filter((parameter) => parameter.visibility === "public")
      .map((parameter) => parameter.name);
    expect(BUNDLE_PUBLIC_INPUT_NAMES[proofType]).toEqual(fromCircuit);
    expect(VECTORS.public_input_names[`0x0${String(proofType)}`]).toEqual(fromCircuit);
  });
});

describe("bundle vectors: 0x04 ATTESTATION", () => {
  it.each(byType(4))("$name", async (vector) => {
    const credential = vector.provider.credential;
    const tree = await CredentialTree.build(api, [
      {
        providerId: BigInt(credential.provider_id),
        submitter: getAddress(credential.submitter),
        credentialType: credential.credential_type,
        credentialAttribute: BigInt(credential.credential_attribute),
        expiryTimestamp: BigInt(credential.expiry_timestamp),
      },
    ]);
    expect(tree.root).toBe(vector.provider.credential_root);
    const issued = tree.issued(0);
    const inputs = buildAttestationInputs({
      credentialAttribute: credential.credential_attribute,
      expiryTimestamp: Number(credential.expiry_timestamp),
      merkleIndex: issued.merkleIndex.toString(),
      merklePath: issued.merklePath,
      providerId: credential.provider_id,
      credentialType: credential.credential_type,
      credentialRoot: issued.credentialRoot,
      currentTimestamp: Number(vector.sdk.current_timestamp),
      submitter: getAddress(credential.submitter),
    });
    expectOracleSide(4, vector, bundlePublicInputs(PROOF_TYPES.ATTESTATION, inputs));
  });
});

describe("bundle vectors: 0x07 COMPLIANCE_SIGNED", () => {
  it.each(byType(7))("$name", (vector) => {
    const { provider, sdk } = vector;
    const inputs = buildComplianceSignedInputs({
      score: sdk.score,
      jurisdictionId: sdk.jurisdiction_id,
      providerSetHash: provider.request.provider_set_hash,
      configHash: sdk.config_hash,
      timestamp: provider.request.timestamp,
      submitter: getAddress(provider.request.submitter),
      chainId: BigInt(vector.chain_id),
      oracleAddress: vector.oracle_address as Address,
      signedBundle: {
        signature: hexToBytes(provider.signature),
        pubkeyX: hexToBytes(provider.signer.pubkey_x),
        pubkeyY: hexToBytes(provider.signer.pubkey_y),
        signerPubkeyHash: hexToBytes(provider.signer.signer_pubkey_hash),
      },
    });
    expectOracleSide(7, vector, bundlePublicInputs(PROOF_TYPES.COMPLIANCE_SIGNED, inputs));
  });
});

describe("bundle vectors: 0x09 COMPLIANCE_MULTI_SIGNED", () => {
  it.each(byType(9))("$name", (vector) => {
    const { provider, sdk } = vector;
    const slots = Array.from({ length: 5 }, (_, index) => {
      const slot = provider.slots.find((entry: any) => entry.slot_index === index);
      return slot
        ? {
            signals: provider.request.signals.map(Number),
            weights: provider.request.weights.map(Number),
            pubkeyX: hexToBytes(slot.signer.pubkey_x),
            pubkeyY: hexToBytes(slot.signer.pubkey_y),
            signature: hexToBytes(slot.signature),
            signerPubkeyHash: hexToBytes(slot.signer.signer_pubkey_hash),
          }
        : null;
    });
    const inputs = buildComplianceMultiSignedInputs({
      jurisdictionId: provider.request.jurisdiction_id,
      thresholdM: sdk.threshold_m,
      providerSetHash: provider.request.provider_set_hash,
      configHash: provider.request.config_hash,
      timestamp: provider.request.timestamp,
      submitter: getAddress(provider.request.submitter),
      chainId: BigInt(vector.chain_id),
      oracleAddress: vector.oracle_address as Address,
      slots,
    });
    expectOracleSide(9, vector, bundlePublicInputs(PROOF_TYPES.COMPLIANCE_MULTI_SIGNED, inputs));
  });
});

describe("decodeBundlePublicInputs refusals", () => {
  it("refuses a wrong word count or out-of-range fields", () => {
    const words = byType(4)[0].sdk.public_inputs as Hex[];
    expect(() => decodeBundlePublicInputs(4, encodePublicInputs(words.slice(1)))).toThrow(
      /has 6 public inputs; got 5/,
    );
    const badBool = [...words];
    badBool[2] = `0x${"0".repeat(63)}2`;
    expect(() => decodeBundlePublicInputs(4, encodePublicInputs(badBool))).toThrow(/is_valid/);
    const badAddress = [...words];
    badAddress[5] = `0x${"0".repeat(23)}1${"0".repeat(40)}`; // 2^160: canonical, not an address
    expect(() => decodeBundlePublicInputs(4, encodePublicInputs(badAddress))).toThrow(/submitter/);
    const nonCanonical = [...words];
    nonCanonical[3] = `0x${"f".repeat(64)}`;
    expect(() => decodeBundlePublicInputs(4, encodePublicInputs(nonCanonical))).toThrow(
      NonCanonicalPublicInputError,
    );
  });
});
