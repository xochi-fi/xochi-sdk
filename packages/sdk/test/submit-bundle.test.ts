/**
 * Offline refusals of `ProofBundler` and `submitBundle`: every check here runs
 * before any RPC call or proof. The clients point at a closed port, so a check
 * that let a bundle through would surface as an HTTP error instead of its own
 * message (the "reaches the RPC" case shows what that looks like). Bundles are
 * built from `@xochi/spec` erc8262/bundle-vectors.json; integration-bundles
 * covers the same refusals against real proofs on anvil.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  bytesToHex,
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  type Address,
  type Hex,
} from "viem";

import { BundledCircuitLoader } from "../src/circuits.js";
import {
  ERC8262Prover,
  MultiProviderRequiredError,
  NonCanonicalPublicInputError,
  PROOF_TYPES,
  ProofBundler,
  SNARK_SCALAR_FIELD,
  decodeBundlePublicInputs,
  decodePublicInputs,
  encodePublicInputs,
  parseDeployment,
  submitBundle,
  type Deployment,
  type ProofBundle,
} from "../src/index.js";
import { dummyBundle, makeSlot } from "./helpers.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- vector JSON */
const VECTORS = JSON.parse(
  readFileSync(new URL("../../spec/erc8262/bundle-vectors.json", import.meta.url), "utf8"),
) as { vectors: any[] };
const vector = (name: string): any => VECTORS.vectors.find((entry) => entry.name === name);

const SIGNED = vector("compliance-signed-base-sepolia");
const MULTI = vector("compliance-multi-signed-2of5-base-sepolia");
const ATTESTATION = vector("attestation-kyc-basic");

const FIXTURE = parseDeployment(
  JSON.parse(
    readFileSync(
      new URL("./fixtures/erc8262-deployment-84532.anvil.json", import.meta.url),
      "utf8",
    ),
  ),
  84532,
);
/** The fixture deployment with the vectors' (illustrative) Oracle. */
const DEPLOYMENT: Deployment = {
  ...FIXTURE,
  contracts: { ...FIXTURE.contracts, ERC8262Oracle: getAddress(SIGNED.oracle_address) },
};
const SUBMITTER = getAddress(SIGNED.provider.request.submitter);
const CLOSED_RPC = "http://127.0.0.1:1";
const word = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;

function bundleOf(v: any, proofType: 4 | 7 | 9, jurisdictionId: number): ProofBundle {
  const words = v.sdk.public_inputs as Hex[];
  const decoded = decodeBundlePublicInputs(proofType, encodePublicInputs(words));
  return {
    chainId: 84532,
    oracleAddress: DEPLOYMENT.contracts.ERC8262Oracle,
    proofType,
    jurisdictionId,
    providerSetHash:
      decoded.proofType === PROOF_TYPES.ATTESTATION ? word(0n) : decoded.providerSetHash,
    proof: "0x00",
    publicInputs: encodePublicInputs(words),
    proofTimestamp: Number(decoded.timestamp),
    submitter: decoded.submitter,
  };
}

const signedBundle = (): ProofBundle => bundleOf(SIGNED, 7, SIGNED.sdk.jurisdiction_id);
const multiBundle = (): ProofBundle => bundleOf(MULTI, 9, MULTI.provider.request.jurisdiction_id);
const attestationBundle = (): ProofBundle => bundleOf(ATTESTATION, 4, 0);

function clients(deployment: Deployment = DEPLOYMENT, account: Address = SUBMITTER) {
  return {
    publicClient: createPublicClient({ transport: http(CLOSED_RPC, { retryCount: 0 }) }),
    walletClient: createWalletClient({
      transport: http(CLOSED_RPC, { retryCount: 0 }),
      account,
    }),
    deployment,
  };
}

describe("submitBundle offline refusals", () => {
  it("reaches the RPC only once every offline check passes", async () => {
    for (const bundle of [signedBundle(), multiBundle(), attestationBundle()]) {
      await expect(submitBundle(clients(), bundle)).rejects.toThrow(/HTTP request failed/);
    }
  });

  it("refuses a non-canonical public-input word with NonCanonicalPublicInputError", async () => {
    const words = [...(SIGNED.sdk.public_inputs as Hex[])];
    words[2] = word(SNARK_SCALAR_FIELD + BigInt(words[2] as Hex));
    const bundle = { ...signedBundle(), publicInputs: encodePublicInputs(words) };
    const refusal = submitBundle(clients(), bundle);
    await expect(refusal).rejects.toBeInstanceOf(NonCanonicalPublicInputError);
    await expect(refusal).rejects.toMatchObject({ inputIndex: 2n });
  });

  it("refuses a bundle for another chain or Oracle than the deployment", async () => {
    await expect(submitBundle(clients(), { ...signedBundle(), chainId: 11155111 })).rejects.toThrow(
      /bundle is for chain 11155111, not the deployment's chain 84532/,
    );
    // 0x04 binds no Oracle in its proof: the deployment is the only check.
    await expect(
      submitBundle(clients(), {
        ...attestationBundle(),
        oracleAddress: DEPLOYMENT.contracts.SettlementRegistry,
      }),
    ).rejects.toThrow(/not the chain 84532 deployment's Oracle/);
  });

  it("refuses a 0x07 / 0x09 proof that binds another chain or Oracle", async () => {
    const otherOracle = { ...DEPLOYMENT, contracts: FIXTURE.contracts };
    for (const bundle of [signedBundle(), multiBundle()]) {
      await expect(
        submitBundle(clients(otherOracle), {
          ...bundle,
          oracleAddress: FIXTURE.contracts.ERC8262Oracle,
        }),
      ).rejects.toThrow(/bundle proof binds Oracle 0x00000000000000000000000000000000000A4B05/);
      await expect(
        submitBundle(clients({ ...DEPLOYMENT, chainId: 11155111 }), {
          ...bundle,
          chainId: 11155111,
        }),
      ).rejects.toThrow(/bundle proof binds chain 84532/);
    }
  });

  it("refuses a bundle whose submitter, timestamp, jurisdiction or providerSetHash differs from the proof", async () => {
    const other = getAddress("0x00000000000000000000000000000000000b0b00");
    for (const bundle of [signedBundle(), multiBundle(), attestationBundle()]) {
      await expect(submitBundle(clients(), { ...bundle, submitter: other })).rejects.toThrow(
        /bundle proof binds submitter 0x00000000000000000000000000000000000A11cE/,
      );
      await expect(
        submitBundle(clients(), { ...bundle, proofTimestamp: bundle.proofTimestamp + 1 }),
      ).rejects.toThrow(/bundle proof carries timestamp/);
    }
    for (const bundle of [signedBundle(), multiBundle()]) {
      await expect(
        submitBundle(clients(), { ...bundle, jurisdictionId: bundle.jurisdictionId + 1 }),
      ).rejects.toThrow(/bundle proof binds jurisdiction/);
      await expect(
        submitBundle(clients(), { ...bundle, providerSetHash: word(1n) }),
      ).rejects.toThrow(/bundle proof binds providerSetHash/);
    }
  });

  it("refuses a wallet account other than the proof's submitter", async () => {
    const other = getAddress("0x00000000000000000000000000000000000b0b00");
    await expect(submitBundle(clients(DEPLOYMENT, other), signedBundle())).rejects.toThrow(
      /the wallet account differs/,
    );
  });
});

describe("decodeBundlePublicInputs", () => {
  it("refuses a proof type it does not build", () => {
    const words = encodePublicInputs(ATTESTATION.sdk.public_inputs as Hex[]);
    expect(() => decodeBundlePublicInputs(PROOF_TYPES.COMPLIANCE as never, words)).toThrow(
      /not a bundle proof type/,
    );
  });

  it("returns lowercase hex fields", () => {
    const words = (SIGNED.sdk.public_inputs as string[]).map((value) =>
      value.toUpperCase().replace("0X", "0x"),
    );
    const decoded = decodeBundlePublicInputs(7, encodePublicInputs(words));
    expect(decoded.proofType === 7 && decoded.providerSetHash).toBe(
      SIGNED.provider.request.provider_set_hash,
    );
  });
});

describe("ProofBundler refuses a providerSetHash that is not a 32-byte field word, before proving", () => {
  // The prover is never reached: each case is refused before any witness is built.
  const bundler = new ProofBundler(new ERC8262Prover(new BundledCircuitLoader()), DEPLOYMENT);
  const BAD: [string, string][] = [
    ["unpadded hex", "0xaabb"],
    ["decimal", "77245"],
    ["63 digits", `0x${"1".repeat(63)}`],
  ];

  it.each(BAD)("%s", async (_label, providerSetHash) => {
    const shape = /providerSetHash must be 0x-prefixed 32-byte hex \(64 digits\)/;
    await expect(
      bundler.complianceSigned({
        score: 25,
        jurisdictionId: 0,
        providerSetHash,
        timestamp: "1790000000",
        submitter: SUBMITTER,
        signedBundle: dummyBundle(),
      }),
    ).rejects.toThrow(shape);
    await expect(
      bundler.complianceMultiSigned({
        jurisdictionId: 0,
        thresholdM: 1,
        providerSetHash,
        timestamp: "1790000000",
        submitter: SUBMITTER,
        slots: [makeSlot(1), null, null, null, null],
      }),
    ).rejects.toThrow(shape);
    await expect(
      bundler.attestation({
        credential: {
          providerId: 1n,
          submitter: SUBMITTER,
          credentialType: 1,
          credentialAttribute: 1n,
          expiryTimestamp: 1_900_000_000n,
          credentialRoot: word(1n),
          merkleIndex: 0n,
          merklePath: Array.from({ length: 20 }, () => word(0n)),
        },
        jurisdictionId: 0,
        providerSetHash: providerSetHash as Hex,
      }),
    ).rejects.toThrow(shape);
  });

  it("a word >= r", async () => {
    await expect(
      bundler.complianceSigned({
        score: 25,
        jurisdictionId: 0,
        providerSetHash: word(SNARK_SCALAR_FIELD),
        timestamp: "1790000000",
        submitter: SUBMITTER,
        signedBundle: dummyBundle(),
      }),
    ).rejects.toThrow(/providerSetHash is not a canonical BN254 field element/);
  });
});

describe("v2 Oracle policy, before proving or sending", () => {
  const bundler = new ProofBundler(new ERC8262Prover(new BundledCircuitLoader()), DEPLOYMENT);
  const signedRequest = (jurisdictionId: number) => ({
    score: 25,
    jurisdictionId,
    providerSetHash: SIGNED.provider.request.provider_set_hash as string,
    timestamp: "1790000000",
    submitter: SUBMITTER,
    signedBundle: dummyBundle(),
  });

  it.each([
    ["US", 1],
    ["SG", 3],
    ["UAE", 4],
  ])("ProofBundler refuses 0x07 for %s (multi-provider floor 2)", async (_name, jurisdictionId) => {
    const refusal = bundler.complianceSigned(signedRequest(jurisdictionId));
    await expect(refusal).rejects.toBeInstanceOf(MultiProviderRequiredError);
    await expect(refusal).rejects.toMatchObject({
      jurisdictionId,
      proofType: PROOF_TYPES.COMPLIANCE_SIGNED,
      floor: 2,
    });
  });

  it.each([
    ["EU", 0],
    ["UK", 2],
  ])("ProofBundler lets 0x07 for %s past the floor check", async (_name, jurisdictionId) => {
    // Reaches the next check (the dummy signer is not registered), not the floor.
    await expect(bundler.complianceSigned(signedRequest(jurisdictionId))).rejects.toThrow(
      /0x07 signer_pubkey_hash .* is not registered/,
    );
  });

  it("refuses a 0x07 or 0x09 signer outside the deployment's config, even if listed", async () => {
    // A provider registered on the Oracle outside `providerConfig.providerIds`
    // (0x04 only, e.g. World ID's provider 4) never signs signals. A file
    // cannot list it (`parseDeployment`), so this deployment is built by hand.
    const offConfig = (signerPubkeyHash: Uint8Array) => ({
      id: 4,
      publisher: DEPLOYMENT.providers[0]?.publisher as `0x${string}`,
      credentialSigner: DEPLOYMENT.providers[0]?.credentialSigner as `0x${string}`,
      signerPubkeyHash: bytesToHex(signerPubkeyHash),
    });
    expect(DEPLOYMENT.providerConfig.providerIds).not.toContain(4);
    const listed: Deployment = {
      ...DEPLOYMENT,
      providers: [
        ...DEPLOYMENT.providers,
        offConfig(dummyBundle().signerPubkeyHash),
        offConfig(makeSlot(1).signerPubkeyHash),
      ],
    };
    const strict = new ProofBundler(new ERC8262Prover(new BundledCircuitLoader()), listed);
    await expect(strict.complianceSigned(signedRequest(0))).rejects.toThrow(
      /0x07 signer_pubkey_hash .* is not registered in the chain 84532 deployment config/,
    );
    await expect(
      strict.complianceMultiSigned({
        jurisdictionId: 0,
        thresholdM: 1,
        providerSetHash: SIGNED.provider.request.provider_set_hash as string,
        timestamp: "1790000000",
        submitter: SUBMITTER,
        slots: [makeSlot(1), null, null, null, null],
      }),
    ).rejects.toThrow(/0x09 slot 0 signer_pubkey_hash .* is not registered/);
  });

  it("submitBundle refuses a 0x07 bundle bound to US", async () => {
    const bundle = signedBundle();
    const words = decodePublicInputs(bundle.publicInputs);
    words[0] = word(1n); // jurisdiction_id, the first public input of 0x07
    const usBundle = { ...bundle, jurisdictionId: 1, publicInputs: encodePublicInputs(words) };
    await expect(submitBundle(clients(), usBundle)).rejects.toBeInstanceOf(
      MultiProviderRequiredError,
    );
  });

  it("on a schema-2 deployment, refuses a providerSetHash the config does not bind", async () => {
    const schema2: Deployment = {
      ...DEPLOYMENT,
      schemaVersion: 2,
      providerConfig: {
        ...DEPLOYMENT.providerConfig,
        providerSetHashes: [{ hash: word(5n), label: "other" }],
      },
    };
    const strict = new ProofBundler(new ERC8262Prover(new BundledCircuitLoader()), schema2);
    await expect(strict.complianceSigned(signedRequest(0))).rejects.toThrow(
      /0x07 provider_set_hash .* is not bound to config/,
    );
    await expect(
      strict.complianceMultiSigned({
        jurisdictionId: 1,
        thresholdM: 2,
        providerSetHash: SIGNED.provider.request.provider_set_hash as string,
        timestamp: "1790000000",
        submitter: SUBMITTER,
        slots: [makeSlot(1), makeSlot(2), null, null, null],
      }),
    ).rejects.toThrow(/0x09 provider_set_hash .* is not bound to config/);
  });
});
