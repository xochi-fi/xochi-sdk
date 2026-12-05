/**
 * Proof bundles: one proof plus everything `submitCompliance` needs, bound to
 * one published ERC-8262 deployment (`deployments.ts`).
 *
 * `ProofBundler` builds the 0x04 ATTESTATION (credential), 0x07
 * COMPLIANCE_SIGNED and 0x09 COMPLIANCE_MULTI_SIGNED bundles. The chain ID and
 * Oracle address a signed proof binds come from the deployment, never from the
 * caller, `configHash` defaults to the deployment's registered
 * `providerConfig.configHash`, and provider signer hashes are checked against
 * the deployment's registered providers before proving. `submitBundle` refuses
 * clients on another chain, a proof bound to another chain or Oracle, and a
 * wallet account other than the submitter.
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
  PROOF_TYPES,
  PUBLIC_INPUT_COUNTS,
  type ProofType,
} from "./constants.js";
import type { IssuedCredential } from "./credentials.js";
import type { Deployment } from "./deployments.js";
import { decodePublicInputs, encodePublicInputs } from "./encoding.js";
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
 * Decode public inputs by the Oracle's layout for `proofType`. Throws on a
 * wrong word count or an out-of-range field.
 */
export function decodeBundlePublicInputs(
  proofType: BundleProofType,
  publicInputs: Hex,
): DecodedBundlePublicInputs {
  const words = decodePublicInputs(publicInputs) as Hex[];
  if (words.length !== PUBLIC_INPUT_COUNTS[proofType]) {
    throw new Error(
      `proof type 0x0${proofType.toString(16)} has ${String(PUBLIC_INPUT_COUNTS[proofType])} public inputs; got ${String(words.length)}`,
    );
  }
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

/** Builds proof bundles for one ERC-8262 deployment. */
export class ProofBundler {
  constructor(
    private readonly prover: ERC8262Prover,
    readonly deployment: Deployment,
  ) {}

  private get oracleAddress(): Address {
    return this.deployment.contracts.ERC8262Oracle;
  }

  private assertRegisteredSigner(signerPubkeyHash: Uint8Array, what: string): void {
    const hash = bytesToHex(signerPubkeyHash);
    if (!this.deployment.providers.some((provider) => provider.signerPubkeyHash === hash)) {
      throw new Error(
        `${what} signer_pubkey_hash ${hash} is not registered in the chain ${String(this.deployment.chainId)} deployment`,
      );
    }
  }

  private async finish(
    proofType: BundleProofType,
    circuitInputs: Record<string, unknown>,
    proof: Hex,
    publicInputs: string[],
    jurisdictionId: number,
    providerSetHash: Hex,
    submitter: Address,
  ): Promise<ProofBundle> {
    const encoded = encodePublicInputs(publicInputs);
    const expected = encodePublicInputs(bundlePublicInputs(proofType, circuitInputs));
    if (encoded !== expected) {
      throw new Error("proof public inputs differ from the circuit inputs' public layout");
    }
    const decoded = decodeBundlePublicInputs(proofType, encoded);
    return {
      chainId: this.deployment.chainId,
      oracleAddress: this.oracleAddress,
      proofType,
      jurisdictionId,
      providerSetHash,
      proof,
      publicInputs: encoded,
      proofTimestamp: Number(decoded.timestamp),
      submitter: getAddress(submitter),
    };
  }

  /** 0x04: prove a credential from the deployment's credential registry. */
  async attestation(request: AttestationBundleRequest): Promise<ProofBundle> {
    const { credential } = request;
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
      request.providerSetHash ?? ZERO_HASH,
      credential.submitter,
    );
  }

  /** 0x07: prove provider-signed compliance; the signer must be registered on the deployment. */
  async complianceSigned(request: ComplianceSignedBundleRequest): Promise<ProofBundle> {
    this.assertRegisteredSigner(request.signedBundle.signerPubkeyHash, "0x07");
    const input = {
      ...request,
      configHash: request.configHash ?? this.deployment.providerConfig.configHash,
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
      request.providerSetHash as Hex,
      request.submitter,
    );
  }

  /** 0x09: prove M-of-N signed compliance; every active signer must be registered. */
  async complianceMultiSigned(request: ComplianceMultiSignedBundleRequest): Promise<ProofBundle> {
    request.slots.forEach((slot, index) => {
      if (slot) this.assertRegisteredSigner(slot.signerPubkeyHash, `0x09 slot ${String(index)}`);
    });
    const input: ComplianceMultiSignedInput = {
      ...request,
      configHash: request.configHash ?? this.deployment.providerConfig.configHash,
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
      request.providerSetHash as Hex,
      request.submitter,
    );
  }
}

/** `keccak256(publicInputs)`, the `publicInputsHash` the Oracle stores on the attestation. */
export function bundlePublicInputsHash(bundle: Pick<ProofBundle, "publicInputs">): Hex {
  return keccak256(bundle.publicInputs);
}

/**
 * Submit a bundle with `submitCompliance` (recency pre-checked). Before
 * sending, refuses:
 *
 * - a public client, wallet client (its RPC and, when set, its `chain`) on a
 *   chain other than `bundle.chainId`: a wallet without a `chain` signs for
 *   whatever chain its RPC is on, and both testnets deploy the Oracle at the
 *   same CREATE2 address, so the address alone does not pin the chain;
 * - a 0x07 / 0x09 bundle whose public inputs bind another chain or Oracle
 *   than the bundle names;
 * - an Oracle address with no code on that chain;
 * - a wallet account other than the bundle's submitter (the Oracle requires
 *   `submitter == msg.sender`).
 */
export async function submitBundle(
  clients: {
    publicClient: PublicClient;
    walletClient: WalletClient<Transport, Chain | undefined, Account>;
  },
  bundle: ProofBundle,
): Promise<Hex> {
  const { publicClient, walletClient } = clients;
  const [publicChainId, walletChainId] = await Promise.all([
    getChainId(publicClient),
    getChainId(walletClient),
  ]);
  if (publicChainId !== bundle.chainId) {
    throw new Error(
      `bundle is for chain ${String(bundle.chainId)}; the public client is on chain ${String(publicChainId)}`,
    );
  }
  if (walletChainId !== bundle.chainId) {
    throw new Error(
      `bundle is for chain ${String(bundle.chainId)}; the wallet client is on chain ${String(walletChainId)}`,
    );
  }
  if (walletClient.chain !== undefined && walletClient.chain.id !== bundle.chainId) {
    throw new Error(
      `bundle is for chain ${String(bundle.chainId)}; the wallet client's chain is ${String(walletClient.chain.id)}`,
    );
  }
  const decoded = decodeBundlePublicInputs(bundle.proofType, bundle.publicInputs);
  if (decoded.proofType !== PROOF_TYPES.ATTESTATION) {
    if (decoded.chainId !== BigInt(bundle.chainId)) {
      throw new Error(
        `bundle proof binds chain ${String(decoded.chainId)}, not the bundle's chain ${String(bundle.chainId)}`,
      );
    }
    if (decoded.oracleAddress !== getAddress(bundle.oracleAddress)) {
      throw new Error(
        `bundle proof binds Oracle ${decoded.oracleAddress}, not the bundle's Oracle ${bundle.oracleAddress}`,
      );
    }
  }
  const code = await getCode(publicClient, { address: bundle.oracleAddress });
  if (code === undefined || code === "0x") {
    throw new Error(
      `no contract at Oracle ${bundle.oracleAddress} on chain ${String(bundle.chainId)}`,
    );
  }
  if (getAddress(walletClient.account.address) !== bundle.submitter) {
    throw new Error(`bundle submitter is ${bundle.submitter}; the wallet account differs`);
  }
  const oracle = new ERC8262Oracle(
    bundle.oracleAddress,
    publicClient,
    walletClient,
    walletClient.chain,
  );
  return oracle.submitCompliance({
    jurisdictionId: bundle.jurisdictionId,
    proofType: bundle.proofType as ProofType,
    proof: bundle.proof,
    publicInputs: bundle.publicInputs,
    providerSetHash: bundle.providerSetHash,
    proofTimestamp: bundle.proofTimestamp,
  });
}
