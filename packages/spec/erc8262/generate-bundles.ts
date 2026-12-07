#!/usr/bin/env node
// Generates erc8262/bundle-vectors.json (+ schema): the cross-package proof-bundle vectors for
// ERC-8262 proof types 0x04 ATTESTATION, 0x07 COMPLIANCE_SIGNED and 0x09
// COMPLIANCE_MULTI_SIGNED: one chain-agnostic 0x04 case (its proof binds no chain or Oracle),
// and 0x07 / 0x09 on both testnet Oracle chains (84532 Base Sepolia, 11155111 Ethereum Sepolia).
//
// Each case carries what each layer must agree on:
//   provider  credential hash / leaf / root (0x04), signed digest, low-S signature and
//             signer_pubkey_hash (0x07, 0x09 slots)
//   sdk       the proof's public-input words (circuit `pub` parameters in declaration order)
//   Oracle    the fields ERC8262Oracle._validate*Inputs reads from those words
//
// Derived here from the circuit and contract definitions with bb.js (Pedersen) and
// @noble/curves (RFC 6979 ECDSA) directly: nothing imports @xochi/provider or @xochi/sdk, so
// their suites check against an independent derivation. The Noir parity digests and the
// on-chain acceptance of real proofs (packages/sdk/test/integration-bundles.test.ts) are the
// sides this repo cannot edit.
//
// Every address and Oracle here is illustrative; no Oracle at these addresses is implied. The
// signers are the all-`abandon` test mnemonic's accounts 0 and 1 (`signer_is_test_key`).
//
// Run: npm run generate:bundles -w @xochi/spec   (SPEC_VECTORS_DIR overrides the output dir)

import { Barretenberg } from "@aztec-foundation/bb.js";
import { secp256k1 } from "@noble/curves/secp256k1";
import { HDNodeWallet, Mnemonic, getAddress, keccak256 } from "ethers";

import { HEX32, isMain, obj, outDir, writeVectors } from "../conformance/_lib.js";

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

// Domain tags: ERC-8262 circuits/attestation/src/main.nr and circuits/shared/src/{merkle,sig,multi_sig}.nr.
const DOMAIN_CREDENTIAL = 0x435245445f48n; // "CRED_H"
const DOMAIN_LEAF_VALUE = 0x4d4b4c5f56414cn; // "MKL_VAL"
const DOMAIN_INTERNAL = 0x4d4b4c5f494e54n; // "MKL_INT"
const DOMAIN_SIGNED_SIGNALS = 0x5349475f53494753n; // "SIG_SIGS" (0x07)
const DOMAIN_MULTI_SIGNED_SIGNALS = 0x4d554c54495f5349n; // "MULTI_SI" (0x09)
const DOMAIN_SIGNER_PUBKEY = 0x5349475f504bn; // "SIG_PK"
const MERKLE_DEPTH = 20;
const MAX_PROVIDERS_MULTI = 5;

/** Circuit `pub` parameters in declaration order = public-input words = Oracle slots. */
const PUBLIC_INPUTS = {
  "0x04": [
    "provider_id",
    "credential_type",
    "is_valid",
    "credential_root",
    "current_timestamp",
    "submitter",
  ],
  "0x07": [
    "jurisdiction_id",
    "provider_set_hash",
    "config_hash",
    "timestamp",
    "meets_threshold",
    "signer_pubkey_hash",
    "chain_id",
    "oracle_address",
    "submitter",
  ],
  "0x09": [
    "jurisdiction_id",
    "provider_set_hash",
    "config_hash",
    "timestamp",
    "meets_threshold",
    "threshold_m",
    "signer_pubkey_hash_0",
    "signer_pubkey_hash_1",
    "signer_pubkey_hash_2",
    "signer_pubkey_hash_3",
    "signer_pubkey_hash_4",
    "chain_id",
    "oracle_address",
    "submitter",
  ],
} as const;

/** Illustrative Oracle per chain (not deployments). */
const DEPLOYMENTS = [
  {
    chainId: 84532,
    network: "base-sepolia",
    oracle: getAddress("0x00000000000000000000000000000000000a4b05"),
  },
  {
    chainId: 11155111,
    network: "ethereum-sepolia",
    oracle: getAddress("0x0000000000000000000000000000000000aa36a7"),
  },
] as const;

const SUBMITTER = getAddress("0x00000000000000000000000000000000000a11ce");
const PROVIDER_SET_HASH = 0x14b6becf762f80a24078e62fc9a7eca246b8e406d19962dda817b173f30a94b2n;
/** DEFAULT_CONFIG_HASH: Pedersen of weights [100, 0, ...], the testnet initialConfigHash. */
const CONFIG_HASH = 0x18574f427f33c6c77af53be06544bd749c9a1db855599d950af61ea613df8405n;
const TIMESTAMP = 1_790_000_000n;
const SIGNALS = [25n, 0n, 0n, 0n, 0n, 0n, 0n, 0n];
const WEIGHTS = [100n, 0n, 0n, 0n, 0n, 0n, 0n, 0n];

const word = (n: bigint): string => `0x${n.toString(16).padStart(64, "0")}`;
const hex = (bytes: Uint8Array): string => `0x${Buffer.from(bytes).toString("hex")}`;

function fieldBytes(n: bigint): Uint8Array {
  return Uint8Array.from(Buffer.from(n.toString(16).padStart(64, "0"), "hex"));
}

async function pedersen(api: Barretenberg, inputs: bigint[]): Promise<bigint> {
  const { hash } = await api.pedersenHash({ inputs: inputs.map(fieldBytes), hashIndex: 0 });
  return BigInt(hex(hash));
}

interface TestSigner {
  index: number;
  privateKey: Uint8Array;
  address: string;
  pubkeyX: Uint8Array;
  pubkeyY: Uint8Array;
  signerPubkeyHash: bigint;
}

async function testSigner(api: Barretenberg, index: number): Promise<TestSigner> {
  const wallet = HDNodeWallet.fromMnemonic(
    Mnemonic.fromPhrase(TEST_MNEMONIC),
    `m/44'/60'/0'/0/${String(index)}`,
  );
  const privateKey = Uint8Array.from(Buffer.from(wallet.privateKey.slice(2), "hex"));
  const point = secp256k1.getPublicKey(privateKey, false);
  const pubkeyX = point.slice(1, 33);
  const pubkeyY = point.slice(33, 65);
  const half = (bytes: Uint8Array, from: number): bigint =>
    BigInt(hex(bytes.slice(from, from + 16)));
  const signerPubkeyHash = await pedersen(api, [
    DOMAIN_SIGNER_PUBKEY,
    half(pubkeyX, 0),
    half(pubkeyX, 16),
    half(pubkeyY, 0),
    half(pubkeyY, 16),
  ]);
  return { index, privateKey, address: wallet.address, pubkeyX, pubkeyY, signerPubkeyHash };
}

function sign(signer: TestSigner, digest: bigint): string {
  const signature = secp256k1.sign(fieldBytes(digest), signer.privateKey, { lowS: true });
  return hex(signature.toCompactRawBytes());
}

function signerBlock(signer: TestSigner) {
  return {
    mnemonic_index: signer.index,
    signer_is_test_key: true,
    address: signer.address,
    pubkey_x: hex(signer.pubkeyX),
    pubkey_y: hex(signer.pubkeyY),
    signer_pubkey_hash: word(signer.signerPubkeyHash),
  };
}

async function attestationCase(api: Barretenberg) {
  const credential = {
    provider_id: 1n,
    submitter: SUBMITTER,
    credential_type: 1n,
    credential_attribute: 2n,
    expiry_timestamp: TIMESTAMP + 30n * 86_400n,
  };
  const credentialHash = await pedersen(api, [
    DOMAIN_CREDENTIAL,
    credential.provider_id,
    BigInt(credential.submitter),
    credential.credential_type,
    credential.credential_attribute,
    credential.expiry_timestamp,
  ]);
  const leaf = await pedersen(api, [DOMAIN_LEAF_VALUE, credentialHash]);
  let root = leaf;
  for (let depth = 0; depth < MERKLE_DEPTH; depth += 1) {
    root = await pedersen(api, [DOMAIN_INTERNAL, root, 0n]); // singleton tree at index 0
  }
  const values: Record<(typeof PUBLIC_INPUTS)["0x04"][number], bigint> = {
    provider_id: credential.provider_id,
    credential_type: credential.credential_type,
    is_valid: 1n,
    credential_root: root,
    current_timestamp: TIMESTAMP,
    submitter: BigInt(SUBMITTER),
  };
  const publicInputs = PUBLIC_INPUTS["0x04"].map((name) => word(values[name]));
  return {
    name: "attestation-kyc-basic",
    proof_type: 4,
    provider: {
      credential: {
        provider_id: credential.provider_id.toString(),
        submitter: credential.submitter,
        credential_type: Number(credential.credential_type),
        credential_attribute: credential.credential_attribute.toString(),
        expiry_timestamp: credential.expiry_timestamp.toString(),
      },
      credential_hash: word(credentialHash),
      leaf: word(leaf),
      merkle_index: "0",
      credential_root: word(root),
    },
    sdk: { current_timestamp: TIMESTAMP.toString(), public_inputs: publicInputs },
    oracle: {
      public_inputs_hash: keccak256(`0x${publicInputs.map((w) => w.slice(2)).join("")}`),
      decoded: {
        provider_id: "1",
        credential_type: 1,
        is_valid: true,
        credential_root: word(root),
        timestamp: TIMESTAMP.toString(),
        submitter: SUBMITTER,
      },
    },
  };
}

async function complianceSignedCase(
  api: Barretenberg,
  signer: TestSigner,
  deployment: (typeof DEPLOYMENTS)[number],
) {
  const oracle = BigInt(deployment.oracle);
  const digest = await pedersen(api, [
    DOMAIN_SIGNED_SIGNALS,
    BigInt(deployment.chainId),
    oracle,
    PROVIDER_SET_HASH,
    ...SIGNALS,
    ...WEIGHTS,
    TIMESTAMP,
    BigInt(SUBMITTER),
  ]);
  const values: Record<(typeof PUBLIC_INPUTS)["0x07"][number], bigint> = {
    jurisdiction_id: 0n,
    provider_set_hash: PROVIDER_SET_HASH,
    config_hash: CONFIG_HASH,
    timestamp: TIMESTAMP,
    meets_threshold: 1n,
    signer_pubkey_hash: signer.signerPubkeyHash,
    chain_id: BigInt(deployment.chainId),
    oracle_address: oracle,
    submitter: BigInt(SUBMITTER),
  };
  const publicInputs = PUBLIC_INPUTS["0x07"].map((name) => word(values[name]));
  return {
    name: `compliance-signed-${deployment.network}`,
    proof_type: 7,
    chain_id: deployment.chainId,
    oracle_address: deployment.oracle,
    provider: {
      request: {
        proof_type: 7,
        provider_set_hash: word(PROVIDER_SET_HASH),
        signals: SIGNALS.map(String),
        weights: WEIGHTS.map(String),
        timestamp: TIMESTAMP.toString(),
        submitter: SUBMITTER,
      },
      signer: signerBlock(signer),
      payload_hash: word(digest),
      signature: sign(signer, digest),
    },
    sdk: {
      score: 25,
      jurisdiction_id: 0,
      config_hash: word(CONFIG_HASH),
      public_inputs: publicInputs,
    },
    oracle: {
      public_inputs_hash: keccak256(`0x${publicInputs.map((w) => w.slice(2)).join("")}`),
      decoded: {
        jurisdiction_id: 0,
        provider_set_hash: word(PROVIDER_SET_HASH),
        config_hash: word(CONFIG_HASH),
        timestamp: TIMESTAMP.toString(),
        meets_threshold: true,
        signer_pubkey_hash: word(signer.signerPubkeyHash),
        chain_id: String(deployment.chainId),
        oracle_address: deployment.oracle,
        submitter: SUBMITTER,
      },
    },
  };
}

async function multiSignedCase(
  api: Barretenberg,
  signers: TestSigner[],
  deployment: (typeof DEPLOYMENTS)[number],
) {
  const oracle = BigInt(deployment.oracle);
  const jurisdictionId = 1n; // US: floor M = 2
  const slots = await Promise.all(
    signers.map(async (signer, slotIndex) => {
      const digest = await pedersen(api, [
        DOMAIN_MULTI_SIGNED_SIGNALS,
        BigInt(slotIndex),
        BigInt(deployment.chainId),
        oracle,
        jurisdictionId,
        PROVIDER_SET_HASH,
        CONFIG_HASH,
        ...SIGNALS,
        ...WEIGHTS,
        TIMESTAMP,
        BigInt(SUBMITTER),
      ]);
      return {
        slot_index: slotIndex,
        signer: signerBlock(signer),
        payload_hash: word(digest),
        signature: sign(signer, digest),
      };
    }),
  );
  const hashes = Array.from(
    { length: MAX_PROVIDERS_MULTI },
    (_, i) => signers[i]?.signerPubkeyHash ?? 0n,
  );
  const values: Record<(typeof PUBLIC_INPUTS)["0x09"][number], bigint> = {
    jurisdiction_id: jurisdictionId,
    provider_set_hash: PROVIDER_SET_HASH,
    config_hash: CONFIG_HASH,
    timestamp: TIMESTAMP,
    meets_threshold: 1n,
    threshold_m: BigInt(signers.length),
    signer_pubkey_hash_0: hashes[0] as bigint,
    signer_pubkey_hash_1: hashes[1] as bigint,
    signer_pubkey_hash_2: hashes[2] as bigint,
    signer_pubkey_hash_3: hashes[3] as bigint,
    signer_pubkey_hash_4: hashes[4] as bigint,
    chain_id: BigInt(deployment.chainId),
    oracle_address: oracle,
    submitter: BigInt(SUBMITTER),
  };
  const publicInputs = PUBLIC_INPUTS["0x09"].map((name) => word(values[name]));
  return {
    name: `compliance-multi-signed-2of5-${deployment.network}`,
    proof_type: 9,
    chain_id: deployment.chainId,
    oracle_address: deployment.oracle,
    provider: {
      request: {
        jurisdiction_id: Number(jurisdictionId),
        provider_set_hash: word(PROVIDER_SET_HASH),
        config_hash: word(CONFIG_HASH),
        signals: SIGNALS.map(String),
        weights: WEIGHTS.map(String),
        timestamp: TIMESTAMP.toString(),
        submitter: SUBMITTER,
      },
      slots,
    },
    sdk: { threshold_m: signers.length, public_inputs: publicInputs },
    oracle: {
      public_inputs_hash: keccak256(`0x${publicInputs.map((w) => w.slice(2)).join("")}`),
      decoded: {
        jurisdiction_id: Number(jurisdictionId),
        provider_set_hash: word(PROVIDER_SET_HASH),
        config_hash: word(CONFIG_HASH),
        timestamp: TIMESTAMP.toString(),
        meets_threshold: true,
        threshold_m: signers.length,
        signer_pubkey_hashes: hashes.map(word),
        chain_id: String(deployment.chainId),
        oracle_address: deployment.oracle,
        submitter: SUBMITTER,
      },
    },
  };
}

const CHECKSUM_ADDR = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" };
export const SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "ERC-8262 proof-bundle vectors",
  ...obj({
    $schema: { type: "string" },
    description: { type: "string" },
    version: { const: 1 },
    public_input_names: obj({
      "0x04": { type: "array", items: { type: "string" } },
      "0x07": { type: "array", items: { type: "string" } },
      "0x09": { type: "array", items: { type: "string" } },
    }),
    vectors: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        required: ["name", "proof_type", "provider", "sdk", "oracle"],
        properties: {
          name: { type: "string" },
          proof_type: { enum: [4, 7, 9] },
          chain_id: { type: "integer" },
          oracle_address: CHECKSUM_ADDR,
          provider: { type: "object" },
          sdk: {
            type: "object",
            required: ["public_inputs"],
            properties: { public_inputs: { type: "array", items: HEX32 } },
          },
          oracle: obj({ public_inputs_hash: HEX32, decoded: { type: "object" } }),
        },
      },
    },
  }),
};

export async function generate(): Promise<object> {
  const api = await Barretenberg.new();
  try {
    const signers = [await testSigner(api, 0), await testSigner(api, 1)];
    const vectors: object[] = [await attestationCase(api)];
    for (const deployment of DEPLOYMENTS) {
      vectors.push(await complianceSignedCase(api, signers[0] as TestSigner, deployment));
      vectors.push(await multiSignedCase(api, signers, deployment));
    }
    return {
      $schema: "./bundle-vectors.schema.json",
      description:
        "ERC-8262 proof-bundle vectors for 0x04 / 0x07 / 0x09 on Base Sepolia (84532) and Ethereum Sepolia (11155111). Fixtures only: every Oracle address is illustrative and the signers are the all-abandon test mnemonic's accounts (signer_is_test_key). `provider` is what a provider signs or publishes, `sdk.public_inputs` the proof's public-input words in circuit order, `oracle.decoded` what ERC8262Oracle reads from them. Generator: erc8262/generate-bundles.ts.",
      version: 1,
      public_input_names: PUBLIC_INPUTS,
      vectors,
    };
  } finally {
    await api.destroy();
  }
}

if (isMain(import.meta.url)) {
  const out = await generate();
  writeVectors("bundle-vectors.json", out, {
    schema: SCHEMA,
    dir: outDir(new URL(".", import.meta.url).pathname),
  });
}
