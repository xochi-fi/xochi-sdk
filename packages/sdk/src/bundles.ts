/**
 * Proof bundles: one proof plus everything `submitCompliance` needs, bound to
 * one published ERC-8262 deployment (`deployments.ts`).
 *
 * `ProofBundler` builds the 0x04 ATTESTATION (credential), 0x07
 * COMPLIANCE_SIGNED and 0x09 COMPLIANCE_MULTI_SIGNED bundles. The chain ID and
 * Oracle address a signed proof binds come from the deployment, never from the
 * caller, `configHash` defaults to the deployment's registered
 * `providerConfig.configHash`, and provider signer hashes are checked against
 * the deployment's registered providers before proving. A 0x07 request for a
 * jurisdiction whose multi-provider floor is above 1 (US, SG, UAE) is refused
 * with `MultiProviderRequiredError` before proving, as the v2 Oracle refuses
 * it, and on a schema-2 deployment a `providerSetHash` the deployment does not
 * bind to its config is refused too. `submitBundle` takes
 * the same deployment and refuses, before sending, a bundle naming another
 * chain or Oracle, a proof whose bound fields differ from the bundle's, a
 * wallet account other than the proof's submitter, and clients on another
 * chain.
 *
 * `bundlePublicInputs` derives the public-input words a proof must carry from
 * the circuit inputs alone (the circuit's `pub` parameters in declaration
 * order), and `decodeBundlePublicInputs` reads them back by the Oracle's
 * layout (`ERC8262Oracle._validate*Inputs`). `@xochi/spec`
 * `erc8262/bundle-vectors.json` pins both, and the on-chain integration test
 * holds them to real proofs and the Oracle.
 */

import {
  getAddress,
  keccak256,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { getChainId, getCode } from "viem/actions";

import {
  MAX_PROVIDERS_MULTI,
  MIN_MULTI_PROVIDER_THRESHOLDS,
  PROOF_TYPES,
  PUBLIC_INPUT_COUNTS,
  SNARK_SCALAR_FIELD,
  type ProofType,
} from "./constants.js";
import type { IssuedCredential } from "./credentials.js";
import { configProviders, deploymentBindsProviderSet, type Deployment } from "./deployments.js";
import { decodePublicInputs, encodePublicInputs } from "./encoding.js";
import { MultiProviderRequiredError, NonCanonicalPublicInputError } from "./errors.js";
import { buildAttestationInputs } from "./inputs/attestation.js";
import {
  buildComplianceMultiSignedInputs,
  type ComplianceMultiSignedInput,
} from "./inputs/compliance-multi-signed.js";
import {
  buildComplianceSignedInputs,
  type ComplianceSignedInput,
} from "./inputs/compliance-signed.js";
import { bytesToHex } from "./inputs/field-bytes.js";
import { ERC8262Oracle } from "./oracle.js";
import type { ERC8262Prover } from "./prover.js";

const ZERO_HASH: Hex = `0x${"0".repeat(64)}`;

/** Proof types `ProofBundler` builds. */
export const BUNDLE_PROOF_TYPES = [
  PROOF_TYPES.ATTESTATION,
  PROOF_TYPES.COMPLIANCE_SIGNED,
  PROOF_TYPES.COMPLIANCE_MULTI_SIGNED,
] as const;

export type BundleProofType = (typeof BUNDLE_PROOF_TYPES)[number];

/** A proof ready for `ERC8262Oracle.submitCompliance` on one deployment. */
export interface ProofBundle {
  chainId: number;
  oracleAddress: Address;
  proofType: BundleProofType;
  jurisdictionId: number;
  providerSetHash: Hex;
  proof: Hex;
  publicInputs: Hex;
  /** The proof's public timestamp (the Oracle's freshness and ratchet input). */
  proofTimestamp: number;
  submitter: Address;
}

/**
 * Circuit `pub` parameters in declaration order, the order of the proof's
 * public inputs and of the Oracle's 32-byte slots. Held to the bundled
 * circuit artifacts' ABI by test/bundle-vectors.test.ts.
 */
export const BUNDLE_PUBLIC_INPUT_NAMES: Readonly<Record<BundleProofType, readonly string[]>> = {
  [PROOF_TYPES.ATTESTATION]: [
    "provider_id",
    "credential_type",
    "is_valid",
    "credential_root",
    "current_timestamp",
    "submitter",
  ],
  [PROOF_TYPES.COMPLIANCE_SIGNED]: [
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
  [PROOF_TYPES.COMPLIANCE_MULTI_SIGNED]: [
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
};

function word(value: string, name: string): Hex {
  let n: bigint;
  try {
    n = BigInt(value);
  } catch (cause) {
    throw new Error(`public input ${name} is not an integer: ${value}`, { cause });
  }
  if (n < 0n || n >= 1n << 256n) throw new Error(`public input ${name} does not fit 32 bytes`);
  return `0x${n.toString(16).padStart(64, "0")}`;
}

/**
 * The public-input words a proof of `proofType` over `circuitInputs` (an
 * input builder's output) carries, without proving.
 */
export function bundlePublicInputs(
  proofType: BundleProofType,
  circuitInputs: Record<string, unknown>,
): Hex[] {
  return BUNDLE_PUBLIC_INPUT_NAMES[proofType].map((name) => {
    const value = circuitInputs[name];
    if (typeof value !== "string") throw new Error(`circuit inputs lack public input ${name}`);
    return word(value, name);
  });
}

/** Fields the Oracle reads from a 0x04 proof. */
export interface AttestationPublicInputs {
  providerId: bigint;
  credentialType: number;
  isValid: boolean;
  credentialRoot: Hex;
  timestamp: bigint;
  submitter: Address;
}

/** Fields the Oracle reads from a 0x07 proof. */
export interface ComplianceSignedPublicInputs {
  jurisdictionId: number;
  providerSetHash: Hex;
  configHash: Hex;
  timestamp: bigint;
  meetsThreshold: boolean;
  signerPubkeyHash: Hex;
  chainId: bigint;
  oracleAddress: Address;
  submitter: Address;
}

/** Fields the Oracle reads from a 0x09 proof. */
export interface ComplianceMultiSignedPublicInputs {
  jurisdictionId: number;
  providerSetHash: Hex;
  configHash: Hex;
  timestamp: bigint;
  meetsThreshold: boolean;
  thresholdM: number;
  /** Five slots; zero marks an inactive slot. */
  signerPubkeyHashes: Hex[];
  chainId: bigint;
  oracleAddress: Address;
  submitter: Address;
}

export type DecodedBundlePublicInputs =
  | ({ proofType: typeof PROOF_TYPES.ATTESTATION } & AttestationPublicInputs)
  | ({ proofType: typeof PROOF_TYPES.COMPLIANCE_SIGNED } & ComplianceSignedPublicInputs)
  | ({ proofType: typeof PROOF_TYPES.COMPLIANCE_MULTI_SIGNED } & ComplianceMultiSignedPublicInputs);

function asAddress(value: Hex, name: string): Address {
  const n = BigInt(value);
  if (n >= 1n << 160n) throw new Error(`public input ${name} is not a 160-bit address`);
  return getAddress(`0x${n.toString(16).padStart(40, "0")}`);
}

function asBool(value: Hex, name: string): boolean {
  const n = BigInt(value);
  if (n > 1n) throw new Error(`public input ${name} is not a boolean`);
  return n === 1n;
}

function asSmall(value: Hex, name: string, max: number): number {
  const n = BigInt(value);
  if (n > BigInt(max)) throw new Error(`public input ${name} exceeds ${String(max)}`);
  return Number(n);
}

/**
 * `value` as a lowercase bytes32 that is a canonical field element: what
 * `submitCompliance` takes as `providerSetHash` and what the proof carries.
 * Unpadded hex and decimal are refused, so the bundle never names a value
 * other than the proof's word.
 */
function fieldBytes32(value: string, name: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`${name} must be 0x-prefixed 32-byte hex (64 digits); got ${value}`);
  }
  if (BigInt(value) >= SNARK_SCALAR_FIELD) {
    throw new Error(`${name} is not a canonical BN254 field element`);
  }
  return value.toLowerCase() as Hex;
}

/**
 * Decode public inputs by the Oracle's layout for `proofType`, offline. Throws
 * on a proof type `ProofBundler` does not build, a wrong word count, a word
 * that is not a canonical BN254 scalar (`NonCanonicalPublicInputError`, the
 * error the Oracle reverts with) or an out-of-range field. Hex fields come
 * back lowercase.
 */
export function decodeBundlePublicInputs(
  proofType: BundleProofType,
  publicInputs: Hex,
): DecodedBundlePublicInputs {
  if (!(BUNDLE_PROOF_TYPES as readonly number[]).includes(proofType)) {
    throw new Error(
      `proof type ${String(proofType)} is not a bundle proof type (0x04, 0x07, 0x09)`,
    );
  }
  const words = decodePublicInputs(publicInputs).map((value) => value.toLowerCase() as Hex);
  if (words.length !== PUBLIC_INPUT_COUNTS[proofType]) {
    throw new Error(
      `proof type 0x0${proofType.toString(16)} has ${String(PUBLIC_INPUT_COUNTS[proofType])} public inputs; got ${String(words.length)}`,
    );
  }
  words.forEach((value, index) => {
    if (BigInt(value) >= SNARK_SCALAR_FIELD) throw new NonCanonicalPublicInputError(BigInt(index));
  });
  const at = (index: number): Hex => words[index] as Hex;
  if (proofType === PROOF_TYPES.ATTESTATION) {
    return {
      proofType,
      providerId: BigInt(at(0)),
      credentialType: asSmall(at(1), "credential_type", 0xff),
      isValid: asBool(at(2), "is_valid"),
      credentialRoot: at(3),
      timestamp: BigInt(at(4)),
      submitter: asAddress(at(5), "submitter"),
    };
  }
  const common = {
    jurisdictionId: asSmall(at(0), "jurisdiction_id", 0xff),
    providerSetHash: at(1),
    configHash: at(2),
    timestamp: BigInt(at(3)),
    meetsThreshold: asBool(at(4), "meets_threshold"),
  };
  if (proofType === PROOF_TYPES.COMPLIANCE_SIGNED) {
    return {
      proofType,
      ...common,
      signerPubkeyHash: at(5),
      chainId: BigInt(at(6)),
      oracleAddress: asAddress(at(7), "oracle_address"),
      submitter: asAddress(at(8), "submitter"),
    };
  }
  return {
    proofType,
    ...common,
    thresholdM: asSmall(at(5), "threshold_m", MAX_PROVIDERS_MULTI),
    signerPubkeyHashes: words.slice(6, 6 + MAX_PROVIDERS_MULTI) as Hex[],
    chainId: BigInt(at(11)),
    oracleAddress: asAddress(at(12), "oracle_address"),
    submitter: asAddress(at(13), "submitter"),
  };
}

/** 0x04 bundle request: an issued credential and where to record it. */
export interface AttestationBundleRequest {
  credential: IssuedCredential;
  jurisdictionId: number;
  /**
   * Passed to `submitCompliance`; the Oracle neither checks it for 0x04 nor
   * stores it (the attestation records zero). Default zero.
   */
  providerSetHash?: Hex;
  /** Proof time; default the prover's chain stamp (or local clock). */
  currentTimestamp?: number;
}

/** 0x07 request: `ComplianceSignedInput` without the deployment binding. */
export type ComplianceSignedBundleRequest = DistributiveOmit<
  ComplianceSignedInput,
  "chainId" | "oracleAddress"
> & { timestamp: string };

/** 0x09 request: `ComplianceMultiSignedInput` without the deployment binding. */
export type ComplianceMultiSignedBundleRequest = Omit<
  ComplianceMultiSignedInput,
  "chainId" | "oracleAddress"
> & { timestamp: string };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * Refuse a single-provider compliance proof (0x01, 0x07) for a jurisdiction
 * whose multi-provider floor is above 1 (US, SG, UAE): the v2 Oracle reverts
 * `MultiProviderRequired` there, and only 0x09 with `threshold_m >= floor`
 * can attest. Thrown as the same `MultiProviderRequiredError` the Oracle's
 * revert decodes to, before any proving.
 */
function assertSingleProviderAllowed(jurisdictionId: number, proofType: number): void {
  const floor =
    MIN_MULTI_PROVIDER_THRESHOLDS[jurisdictionId as keyof typeof MIN_MULTI_PROVIDER_THRESHOLDS];
  if (floor !== undefined && floor > 1) {
    throw new MultiProviderRequiredError(jurisdictionId, proofType, floor);
  }
}

/** Builds proof bundles for one ERC-8262 deployment. */
export class ProofBundler {
  constructor(
    private readonly prover: ERC8262Prover,
    readonly deployment: Deployment,
  ) {}

  private get oracleAddress(): Address {
    return this.deployment.contracts.ERC8262Oracle;
  }

  /**
   * A 0x07 / 0x09 signer must be a provider in the deployment's config, not
   * just listed: the Oracle reverts `SignerProviderNotInConfig` otherwise. A
   * provider outside the config (0x04 only, e.g. World ID's provider 4) never
   * signs signals.
   */
  private assertRegisteredSigner(signerPubkeyHash: Uint8Array, what: string): void {
    const hash = bytesToHex(signerPubkeyHash);
    if (!configProviders(this.deployment).some((provider) => provider.signerPubkeyHash === hash)) {
      throw new Error(
        `${what} signer_pubkey_hash ${hash} is not registered in the chain ${String(this.deployment.chainId)} deployment config`,
      );
    }
  }

  /** Refuse a provider set a schema-2 deployment does not bind to its config (the Oracle would revert `InvalidProviderSetHash`). */
  private assertBoundProviderSet(providerSetHash: Hex, what: string): void {
    if (deploymentBindsProviderSet(this.deployment, providerSetHash) === false) {
      throw new Error(
        `${what} provider_set_hash ${providerSetHash} is not bound to config ` +
          `${this.deployment.providerConfig.configHash} in the chain ${String(this.deployment.chainId)} deployment`,
      );
    }
  }

  private async finish(
    proofType: BundleProofType,
    circuitInputs: Record<string, unknown>,
    proof: Hex,
    publicInputs: string[],
    jurisdictionId: number,
    /** 0x04 only: the signed types take it from the proof's own word. */
    attestationProviderSetHash: Hex,
  ): Promise<ProofBundle> {
    const encoded = encodePublicInputs(publicInputs);
    const expected = encodePublicInputs(bundlePublicInputs(proofType, circuitInputs));
    if (encoded.toLowerCase() !== expected.toLowerCase()) {
      throw new Error("proof public inputs differ from the circuit inputs' public layout");
    }
    const decoded = decodeBundlePublicInputs(proofType, encoded);
    return {
      chainId: this.deployment.chainId,
      oracleAddress: this.oracleAddress,
      proofType,
      jurisdictionId,
      providerSetHash:
        decoded.proofType === PROOF_TYPES.ATTESTATION
          ? attestationProviderSetHash
          : decoded.providerSetHash,
      proof,
      publicInputs: encoded,
      proofTimestamp: Number(decoded.timestamp),
      submitter: decoded.submitter,
    };
  }

  /** 0x04: prove a credential from the deployment's credential registry. */
  async attestation(request: AttestationBundleRequest): Promise<ProofBundle> {
    const { credential } = request;
    const providerSetHash =
      request.providerSetHash === undefined
        ? ZERO_HASH
        : fieldBytes32(request.providerSetHash, "providerSetHash");
    const input = {
      credentialAttribute: credential.credentialAttribute.toString(),
      expiryTimestamp: Number(credential.expiryTimestamp),
      merkleIndex: credential.merkleIndex.toString(),
      merklePath: credential.merklePath,
      providerId: credential.providerId.toString(),
      credentialType: credential.credentialType,
      credentialRoot: credential.credentialRoot,
      currentTimestamp: request.currentTimestamp,
      submitter: credential.submitter,
    };
    const result = await this.prover.proveAttestation(input);
    // Rebuild with the timestamp the proof carries, so the layout check sees the same inputs.
    const timestamp = Number(BigInt(result.publicInputs[4] ?? "0"));
    const circuitInputs = buildAttestationInputs({ ...input, currentTimestamp: timestamp });
    return this.finish(
      PROOF_TYPES.ATTESTATION,
      circuitInputs,
      result.proofHex,
      result.publicInputs,
      request.jurisdictionId,
      providerSetHash,
    );
  }

  /** 0x07: prove provider-signed compliance; the signer must be registered on the deployment. */
  async complianceSigned(request: ComplianceSignedBundleRequest): Promise<ProofBundle> {
    assertSingleProviderAllowed(request.jurisdictionId, PROOF_TYPES.COMPLIANCE_SIGNED);
    const providerSetHash = fieldBytes32(request.providerSetHash, "providerSetHash");
    const configHash = request.configHash ?? this.deployment.providerConfig.configHash;
    if (configHash === this.deployment.providerConfig.configHash) {
      this.assertBoundProviderSet(providerSetHash, "0x07");
    }
    this.assertRegisteredSigner(request.signedBundle.signerPubkeyHash, "0x07");
    const input = {
      ...request,
      providerSetHash,
      configHash,
      chainId: BigInt(this.deployment.chainId),
      oracleAddress: this.oracleAddress,
    } as ComplianceSignedInput;
    const circuitInputs = buildComplianceSignedInputs(input);
    const result = await this.prover.proveComplianceSigned(input);
    return this.finish(
      PROOF_TYPES.COMPLIANCE_SIGNED,
      circuitInputs,
      result.proofHex,
      result.publicInputs,
      request.jurisdictionId,
      ZERO_HASH,
    );
  }

  /** 0x09: prove M-of-N signed compliance; every active signer must be registered. */
  async complianceMultiSigned(request: ComplianceMultiSignedBundleRequest): Promise<ProofBundle> {
    const providerSetHash = fieldBytes32(request.providerSetHash, "providerSetHash");
    const configHash = request.configHash ?? this.deployment.providerConfig.configHash;
    if (configHash === this.deployment.providerConfig.configHash) {
      this.assertBoundProviderSet(providerSetHash, "0x09");
    }
    request.slots.forEach((slot, index) => {
      if (slot) this.assertRegisteredSigner(slot.signerPubkeyHash, `0x09 slot ${String(index)}`);
    });
    const input: ComplianceMultiSignedInput = {
      ...request,
      providerSetHash,
      configHash,
      chainId: BigInt(this.deployment.chainId),
      oracleAddress: this.oracleAddress,
    };
    const circuitInputs = buildComplianceMultiSignedInputs(input);
    const result = await this.prover.proveComplianceMultiSigned(input);
    return this.finish(
      PROOF_TYPES.COMPLIANCE_MULTI_SIGNED,
      circuitInputs,
      result.proofHex,
      result.publicInputs,
      request.jurisdictionId,
      ZERO_HASH,
    );
  }
}

/** `keccak256(publicInputs)`, the `publicInputsHash` the Oracle stores on the attestation. */
export function bundlePublicInputsHash(bundle: Pick<ProofBundle, "publicInputs">): Hex {
  return keccak256(bundle.publicInputs);
}

/**
 * Submit a bundle with `submitCompliance` (recency pre-checked). `deployment`
 * is the one the bundle was built for (the same `Deployment` given to
 * `ProofBundler`); the bundle itself is data and is not trusted.
 *
 * Offline, before any RPC call, refuses:
 *
 * - public inputs that do not decode by the Oracle's layout, including a word
 *   `>= r` (`NonCanonicalPublicInputError`);
 * - a bundle whose chain or Oracle is not the deployment's (for 0x04, whose
 *   proof binds neither, this is the only Oracle check);
 * - a proof whose submitter or timestamp differs from the bundle's, and for
 *   0x07 / 0x09 one that binds another chain, Oracle, jurisdiction or
 *   `providerSetHash` than the bundle names;
 * - a 0x07 bundle for a jurisdiction whose multi-provider floor is above 1
 *   (US, SG, UAE; `MultiProviderRequiredError`, as the Oracle reverts);
 * - a wallet account other than the proof's submitter (the Oracle requires
 *   `submitter == msg.sender`).
 *
 * Then refuses a public client, wallet client (its RPC and, when set, its
 * `chain`) on a chain other than the deployment's: a wallet without a `chain`
 * signs for whatever chain its RPC is on, and both testnets deploy the Oracle
 * at the same CREATE2 address, so the address alone does not pin the chain;
 * and an Oracle address with no code on that chain.
 */
export async function submitBundle(
  clients: {
    publicClient: PublicClient;
    walletClient: WalletClient<Transport, Chain | undefined, Account>;
    deployment: Deployment;
  },
  bundle: ProofBundle,
): Promise<Hex> {
  const { publicClient, walletClient, deployment } = clients;
  const chainId = deployment.chainId;
  const oracleAddress = getAddress(deployment.contracts.ERC8262Oracle);

  const decoded = decodeBundlePublicInputs(bundle.proofType, bundle.publicInputs);
  if (bundle.chainId !== chainId) {
    throw new Error(
      `bundle is for chain ${String(bundle.chainId)}, not the deployment's chain ${String(chainId)}`,
    );
  }
  if (getAddress(bundle.oracleAddress) !== oracleAddress) {
    throw new Error(
      `bundle names Oracle ${bundle.oracleAddress}, not the chain ${String(chainId)} deployment's Oracle ${oracleAddress}`,
    );
  }
  if (decoded.submitter !== getAddress(bundle.submitter)) {
    throw new Error(
      `bundle proof binds submitter ${decoded.submitter}, not the bundle's submitter ${bundle.submitter}`,
    );
  }
  if (BigInt(bundle.proofTimestamp) !== decoded.timestamp) {
    throw new Error(
      `bundle proof carries timestamp ${String(decoded.timestamp)}, not the bundle's ${String(bundle.proofTimestamp)}`,
    );
  }
  if (decoded.proofType !== PROOF_TYPES.ATTESTATION) {
    if (decoded.chainId !== BigInt(chainId)) {
      throw new Error(
        `bundle proof binds chain ${String(decoded.chainId)}, not the bundle's chain ${String(chainId)}`,
      );
    }
    if (decoded.oracleAddress !== oracleAddress) {
      throw new Error(
        `bundle proof binds Oracle ${decoded.oracleAddress}, not the bundle's Oracle ${oracleAddress}`,
      );
    }
    if (decoded.jurisdictionId !== bundle.jurisdictionId) {
      throw new Error(
        `bundle proof binds jurisdiction ${String(decoded.jurisdictionId)}, not the bundle's ${String(bundle.jurisdictionId)}`,
      );
    }
    if (decoded.providerSetHash !== bundle.providerSetHash.toLowerCase()) {
      throw new Error(
        `bundle proof binds providerSetHash ${decoded.providerSetHash}, not the bundle's ${bundle.providerSetHash}`,
      );
    }
  }
  if (decoded.proofType === PROOF_TYPES.COMPLIANCE_SIGNED) {
    assertSingleProviderAllowed(bundle.jurisdictionId, decoded.proofType);
  }
  if (getAddress(walletClient.account.address) !== decoded.submitter) {
    throw new Error(`bundle submitter is ${decoded.submitter}; the wallet account differs`);
  }

  const [publicChainId, walletChainId] = await Promise.all([
    getChainId(publicClient),
    getChainId(walletClient),
  ]);
  if (publicChainId !== chainId) {
    throw new Error(
      `bundle is for chain ${String(chainId)}; the public client is on chain ${String(publicChainId)}`,
    );
  }
  if (walletChainId !== chainId) {
    throw new Error(
      `bundle is for chain ${String(chainId)}; the wallet client is on chain ${String(walletChainId)}`,
    );
  }
  if (walletClient.chain !== undefined && walletClient.chain.id !== chainId) {
    throw new Error(
      `bundle is for chain ${String(chainId)}; the wallet client's chain is ${String(walletClient.chain.id)}`,
    );
  }
  const code = await getCode(publicClient, { address: oracleAddress });
  if (code === undefined || code === "0x") {
    throw new Error(`no contract at Oracle ${oracleAddress} on chain ${String(chainId)}`);
  }
  const oracle = new ERC8262Oracle(oracleAddress, publicClient, walletClient, walletClient.chain);
  return oracle.submitCompliance({
    jurisdictionId: bundle.jurisdictionId,
    proofType: bundle.proofType as ProofType,
    proof: bundle.proof,
    publicInputs: bundle.publicInputs,
    providerSetHash: bundle.providerSetHash,
    proofTimestamp: bundle.proofTimestamp,
  });
}
