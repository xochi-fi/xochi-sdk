/**
 * ERC8262Oracle -- typed client for the on-chain ERC8262Oracle contract.
 */

import type {
  Account,
  Address,
  Chain,
  Hex,
  Log,
  PublicClient,
  Transport,
  WalletClient,
} from "viem";
import { bytesToHex, decodeEventLog } from "viem";
import { getBlock, writeContract } from "viem/actions";
import { ORACLE_ABI } from "./abis.js";
import type { ProofType } from "./constants.js";
import { COMPLIANCE_PROOF_TYPES } from "./constants.js";
import type { CheckComplianceOptions } from "./oracle-lite.js";
import { assertProofRecent, DEFAULT_MAX_PROOF_AGE } from "./recency.js";
import type { BatchProveResult } from "./batch-prover.js";
import {
  BatchEventCountError,
  BatchProofTypeMismatchError,
  OracleEventVersionError,
  withDecodedErrors,
  type BatchVerifiedEvent,
} from "./errors.js";

/** WalletClient with a bound account -- required for writeContract calls. */
export type ConfiguredWalletClient = WalletClient<Transport, Chain | undefined, Account>;

export interface ComplianceAttestation {
  subject: Address;
  jurisdictionId: number;
  proofType: number;
  meetsThreshold: boolean;
  timestamp: bigint;
  expiresAt: bigint;
  proofHash: Hex;
  providerSetHash: Hex;
  publicInputsHash: Hex;
  verifierUsed: Address;
}

export interface SubmitComplianceParams {
  jurisdictionId: number;
  proofType: ProofType;
  proof: Hex;
  publicInputs: Hex;
  providerSetHash: Hex;
  /**
   * Unix timestamp (seconds) of proof generation. When set, recency is checked
   * before submission against the latest block's time, as the Oracle does
   * against `block.timestamp` (one extra RPC read). The latest block, as viem's
   * `eth_estimateGas` runs there: a chain-stamped proof is at or below it, so
   * it passes; a local-clock stamp ahead of the head is refused.
   */
  proofTimestamp?: number;
  /** Max proof age in seconds (default: 3600). Only used when proofTimestamp is set. */
  maxProofAge?: number;
}

export interface BatchSubmitParams {
  batch: BatchProveResult;
  jurisdictionId: number;
  proofType: ProofType;
  providerSetHash: Hex;
}

export interface BatchSubmitResult {
  tradeId: Hex;
  /** Single transaction hash for the atomic batch submission. */
  txHash: Hex;
  submissions: Array<{
    index: number;
    amount: bigint;
    /** Same as the parent BatchSubmitResult.txHash -- kept for backwards compatibility. */
    txHash: Hex;
    proofHash: Hex;
    /** Proof type the Oracle recorded, decoded from `ComplianceVerified`; always the submitted one. */
    proofType: ProofType;
  }>;
}

/**
 * topic0 of the post-ERC-8262#54 Oracle event
 * `ComplianceVerified(address,uint8,bool,bytes32,uint256,uint256,uint8)`;
 * the 6-field pre-#54 event hashed to 0xe12796e5....
 */
export const COMPLIANCE_VERIFIED_TOPIC =
  "0x6efccb613618b5c29638ca934c9d9e0ade87e91a584e0180210fa5caa3f28531" as const;

/**
 * topic0 of the pre-ERC-8262#54 `ComplianceVerified` (6 fields, no
 * `proofType`) that the v2 Oracle still emits. Used only to tell a legacy
 * Oracle apart; `ORACLE_ABI` carries the current event.
 */
export const LEGACY_COMPLIANCE_VERIFIED_TOPIC =
  "0xe12796e59faa257427491b754971ac0139bc3390f73fbf02a62527ebcb82933d" as const;

/** Matches ERC8262Oracle.MAX_BATCH_SIZE (audit F-3: lowered to fit mainnet block gas). */
export const MAX_BATCH_SIZE = 10;

export class ERC8262Oracle {
  constructor(
    private address: Address,
    private publicClient: PublicClient,
    private walletClient?: ConfiguredWalletClient,
    private chain?: Chain,
  ) {}

  private requireWallet(): ConfiguredWalletClient {
    if (!this.walletClient) {
      throw new Error("WalletClient required for write operations");
    }
    return this.walletClient;
  }

  async submitCompliance(params: SubmitComplianceParams): Promise<Hex> {
    const wallet = this.requireWallet();

    if (params.proofTimestamp !== undefined) {
      // Chain time, not the local clock: a client clock behind (or ahead of)
      // the chain would otherwise refuse proofs the Oracle accepts. The latest
      // block, as viem's gas estimation runs at latest: on OP-stack RPCs the
      // pending context can lag latest, or be minutes stale.
      const latest = await getBlock(this.publicClient, { blockTag: "latest" });
      assertProofRecent(
        params.proofTimestamp,
        params.maxProofAge ?? DEFAULT_MAX_PROOF_AGE,
        Number(latest.timestamp),
      );
    }

    return withDecodedErrors(ORACLE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: ORACLE_ABI,
        chain: this.chain,
        functionName: "submitCompliance",
        args: [
          params.jurisdictionId,
          params.proofType,
          params.proof,
          params.publicInputs,
          params.providerSetHash,
        ],
      }),
    );
  }

  /**
   * Read compliance for (subject, jurisdiction).
   *
   * The compliance slot holds only policy-complete proofs (0x09; 0x01/0x07 where
   * the multi-provider floor is 1). `valid` if it is live and its type is in
   * `acceptedProofTypes` (default COMPLIANCE_PROOF_TYPES). Other accepted types
   * (e.g. RISK_SCORE_SIGNED) are read from their per-type slot; first live wins.
   */
  async checkCompliance(
    subject: Address,
    jurisdictionId: number,
    options: CheckComplianceOptions = {},
  ): Promise<{ valid: boolean; attestation: ComplianceAttestation }> {
    const accepted: readonly number[] = options.acceptedProofTypes ?? COMPLIANCE_PROOF_TYPES;
    if (accepted.length === 0) {
      throw new Error("ERC8262Oracle.checkCompliance: acceptedProofTypes must not be empty");
    }
    const [onChainValid, attestation] = (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "checkCompliance",
      args: [subject, jurisdictionId],
    })) as [boolean, ComplianceAttestation];

    if (onChainValid && accepted.includes(attestation.proofType))
      return { valid: true, attestation };

    for (const proofType of accepted) {
      if ((COMPLIANCE_PROOF_TYPES as readonly number[]).includes(proofType)) continue;
      const byType = await this.checkComplianceByType(
        subject,
        jurisdictionId,
        proofType as ProofType,
      );
      if (byType.valid) return byType;
    }
    return { valid: false, attestation };
  }

  async checkComplianceByType(
    subject: Address,
    jurisdictionId: number,
    proofType: ProofType,
  ): Promise<{ valid: boolean; attestation: ComplianceAttestation }> {
    const [valid, attestation] = (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "checkComplianceByType",
      args: [subject, jurisdictionId, proofType],
    })) as [boolean, ComplianceAttestation];

    return { valid, attestation };
  }

  async getHistoricalProof(proofHash: Hex): Promise<ComplianceAttestation> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "getHistoricalProof",
      args: [proofHash],
    })) as ComplianceAttestation;
  }

  /**
   * Whether `proofHash` is valid now: exists, met threshold, unexpired, unrevoked
   * (guardian or revoked verifier version). Prefer over `getHistoricalProof`.
   * Not for a split trade's recorded legs: their attestations expire after 24 h
   * while the trade runs 7 days or more (`Settlement.expiresAt`); use `isAttestationRevoked`
   * (`SettlementRegistryClient.legStatus`).
   */
  async isAttestationValid(proofHash: Hex): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isAttestationValid",
      args: [proofHash],
    })) as boolean;
  }

  /**
   * Whether the attestation for `proofHash` was revoked after issue, regardless
   * of expiry; at `blockNumber` when given, else the latest block.
   */
  async isAttestationRevoked(proofHash: Hex, blockNumber?: bigint): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isAttestationRevoked",
      args: [proofHash],
      blockNumber,
    })) as boolean;
  }

  /** GUARDIAN_ROLE: invalidate an issued attestation (e.g. after a signer-key compromise). */
  async invalidateAttestation(proofHash: Hex): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(ORACLE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: ORACLE_ABI,
        chain: this.chain,
        functionName: "invalidateAttestation",
        args: [proofHash],
      }),
    );
  }

  async getProofType(proofHash: Hex): Promise<number> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "getProofType",
      args: [proofHash],
    })) as number;
  }

  async getAttestationHistory(subject: Address, jurisdictionId: number): Promise<readonly Hex[]> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "getAttestationHistory",
      args: [subject, jurisdictionId],
    })) as readonly Hex[];
  }

  async getAttestationHistoryPaginated(
    subject: Address,
    jurisdictionId: number,
    offset: bigint,
    limit: bigint,
  ): Promise<{ proofHashes: readonly Hex[]; total: bigint }> {
    const [proofHashes, total] = (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "getAttestationHistoryPaginated",
      args: [subject, jurisdictionId, offset, limit],
    })) as [readonly Hex[], bigint];

    return { proofHashes, total };
  }

  async providerConfigHash(): Promise<Hex> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "providerConfigHash",
    })) as Hex;
  }

  async attestationTTL(): Promise<bigint> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "attestationTTL",
    })) as bigint;
  }

  async isValidConfig(configHash: Hex): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isValidConfig",
      args: [configHash],
    })) as boolean;
  }

  /**
   * Whether `merkleRoot` is registered for `proofType` (MEMBERSHIP or NON_MEMBERSHIP).
   * A root registered for one type does not satisfy the other.
   */
  async isValidMerkleRoot(proofType: ProofType, merkleRoot: Hex): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isValidMerkleRoot",
      args: [proofType, merkleRoot],
    })) as boolean;
  }

  async isValidReportingThreshold(threshold: Hex): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isValidReportingThreshold",
      args: [threshold],
    })) as boolean;
  }

  // ── Per-provider credential roots ──────────

  /**
   * Read the publisher EOA authorized to publish credential roots for a provider.
   * Returns the zero address if the provider has not been registered.
   */
  async getProviderPublisher(providerId: bigint | number): Promise<Address> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "getProviderPublisher",
      args: [BigInt(providerId)],
    })) as Address;
  }

  /**
   * Check whether a credential root is currently provable.
   * Valid iff registered, not revoked, and within the TTL window.
   */
  async isValidCredentialRoot(root: Hex): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isValidCredentialRoot",
      args: [root],
    })) as boolean;
  }

  /**
   * Read the full metadata for a published credential root.
   * Reverts via {@link CredentialRootNotFound} if the root has never been published.
   */
  async getCredentialRoot(root: Hex): Promise<{
    providerId: bigint;
    registeredAt: bigint;
    revoked: boolean;
  }> {
    const info = (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "getCredentialRoot",
      args: [root],
    })) as { providerId: bigint; registeredAt: bigint; revoked: boolean };
    return info;
  }

  /**
   * Owner-only: authorize an EOA to publish credential roots for a provider.
   * Set publisher = address(0) to disable a provider.
   */
  async setProviderPublisher(providerId: bigint | number, publisher: Address): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(ORACLE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: ORACLE_ABI,
        chain: this.chain,
        functionName: "setProviderPublisher",
        args: [BigInt(providerId), publisher],
      }),
    );
  }

  /**
   * REGISTRAR_ROLE: authorize the key that signs `CredentialRootPublication`
   * structs for a provider (audit C-1). Set signer = address(0) to disable
   * credential-root publishing for the provider.
   */
  async setCredentialSigner(providerId: bigint | number, signer: Address): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(ORACLE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: ORACLE_ABI,
        chain: this.chain,
        functionName: "setCredentialSigner",
        args: [BigInt(providerId), signer],
      }),
    );
  }

  /** Read the credential-root signing key for a provider (zero address when unset). */
  async getCredentialSigner(providerId: bigint | number): Promise<Address> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "getCredentialSigner",
      args: [BigInt(providerId)],
    })) as Address;
  }

  /**
   * Provider-publisher-only: publish a new credential tree root for a provider.
   *
   * `signature` is the provider signing key's EIP-712 signature over
   * `CredentialRootPublication(providerId, root, keccak256(cid), notBefore,
   * notAfter)`, as produced by `signCredentialRoot` (`@xochi/provider`).
   * The Oracle rejects it outside `[notBefore, notAfter]` or when it does not
   * recover to the key registered via {@link setCredentialSigner}.
   * Emits {@link CredentialRootPublished} with the IPFS CID for tree contents.
   */
  async publishCredentialRoot(
    providerId: bigint | number,
    root: Hex,
    cid: string,
    notBefore: bigint | number,
    notAfter: bigint | number,
    signature: Hex | Uint8Array,
  ): Promise<Hex> {
    const wallet = this.requireWallet();
    const signatureHex = typeof signature === "string" ? signature : bytesToHex(signature);
    return withDecodedErrors(ORACLE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: ORACLE_ABI,
        chain: this.chain,
        functionName: "publishCredentialRoot",
        args: [BigInt(providerId), root, cid, BigInt(notBefore), BigInt(notAfter), signatureHex],
      }),
    );
  }

  /**
   * Revoke a credential root before its TTL elapses.
   * Either the contract owner or the provider's publisher may revoke.
   */
  async revokeCredentialRoot(root: Hex): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(ORACLE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: ORACLE_ABI,
        chain: this.chain,
        functionName: "revokeCredentialRoot",
        args: [root],
      }),
    );
  }

  // ── Signer pubkey hashes (signed-signals proofs 0x07-0x09) ──────────

  /**
   * REGISTRAR_ROLE: authorize a provider signer's pubkey hash so the Oracle
   * accepts COMPLIANCE_SIGNED / RISK_SCORE_SIGNED / COMPLIANCE_MULTI_SIGNED
   * proofs signed by it. The hash is `signerPubkeyHash` from the provider
   * signer output (`@xochi/provider`). `providerId` operates the key:
   * COMPLIANCE_MULTI_SIGNED counts providers, not keys; `denyProvider` rejects its keys.
   */
  async registerSignerPubkeyHash(signerPubkeyHash: Hex, providerId: bigint): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(ORACLE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: ORACLE_ABI,
        chain: this.chain,
        functionName: "registerSignerPubkeyHash",
        args: [signerPubkeyHash, providerId],
      }),
    );
  }

  /** REGISTRAR_ROLE: revoke a signer pubkey hash; its proofs stop verifying immediately. */
  async revokeSignerPubkeyHash(signerPubkeyHash: Hex): Promise<Hex> {
    const wallet = this.requireWallet();
    return withDecodedErrors(ORACLE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: ORACLE_ABI,
        chain: this.chain,
        functionName: "revokeSignerPubkeyHash",
        args: [signerPubkeyHash],
      }),
    );
  }

  /** Whether a signer pubkey hash is currently authorized. */
  async isValidSignerPubkeyHash(signerPubkeyHash: Hex): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isValidSignerPubkeyHash",
      args: [signerPubkeyHash],
    })) as boolean;
  }

  /** Provider that operates an authorized signer key (0n if not authorized). */
  async signerProvider(signerPubkeyHash: Hex): Promise<bigint> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "signerProvider",
      args: [signerPubkeyHash],
    })) as bigint;
  }

  /**
   * Whether `providerSetHash` is bound to `configHash` (v2 Oracle). Proofs of
   * 0x01, 0x02, 0x07, 0x08 and 0x09 are refused with
   * `InvalidProviderSetHashError` unless their set is bound to their config.
   */
  async isValidProviderSetHash(configHash: Hex, providerSetHash: Hex): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isValidProviderSetHash",
      args: [configHash, providerSetHash],
    })) as boolean;
  }

  /** Whether `providerSetHash` was permanently revoked under `configHash` (v2 Oracle). */
  async isRevokedProviderSetHash(configHash: Hex, providerSetHash: Hex): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isRevokedProviderSetHash",
      args: [configHash, providerSetHash],
    })) as boolean;
  }

  /**
   * Check whether a config hash has been permanently revoked.
   * Permanently-revoked hashes cannot be re-registered via updateProviderConfig.
   */
  async isRevokedConfig(configHash: Hex): Promise<boolean> {
    return (await this.publicClient.readContract({
      address: this.address,
      abi: ORACLE_ABI,
      functionName: "isRevokedConfig",
      args: [configHash],
    })) as boolean;
  }

  /**
   * Submit all proofs from a BatchProveResult atomically via the on-chain
   * `submitComplianceBatch` function (one transaction).
   *
   * The Oracle emits one `ComplianceVerified` event per sub-trade, in input
   * order. Returns the proofHash for each submission, which can be passed to
   * `SettlementRegistryClient.recordSubSettlement`.
   *
   * Reverts atomically if any sub-trade fails verification. Max 10 proofs
   * per batch (see {@link MAX_BATCH_SIZE}).
   */
  async submitBatch(params: BatchSubmitParams): Promise<BatchSubmitResult> {
    const wallet = this.requireWallet();

    const entries = params.batch.proofs;
    if (entries.length === 0) {
      throw new Error("Cannot submit empty batch");
    }
    if (entries.length > MAX_BATCH_SIZE) {
      throw new Error(
        `Batch size ${String(entries.length)} exceeds MAX_BATCH_SIZE (${String(MAX_BATCH_SIZE)})`,
      );
    }

    const proofTypes = entries.map(() => params.proofType);
    const proofs = entries.map((e) => e.proofResult.proofHex);
    const publicInputs = entries.map((e) => e.proofResult.publicInputsHex);
    const providerSetHashes = entries.map(() => params.providerSetHash);

    const txHash = await withDecodedErrors(ORACLE_ABI, () =>
      writeContract(wallet, {
        address: this.address,
        abi: ORACLE_ABI,
        chain: this.chain,
        functionName: "submitComplianceBatch",
        args: [params.jurisdictionId, proofTypes, proofs, publicInputs, providerSetHashes],
      }),
    );

    const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });

    if (receipt.status === "reverted") {
      throw new Error(`submitComplianceBatch reverted (tx: ${txHash})`);
    }

    const verified = decodeBatchVerified(this.address, receipt.logs, txHash);
    if (verified.length !== entries.length) {
      throw new BatchEventCountError(txHash, entries.length, verified);
    }
    if (verified.some((event) => event.proofType !== params.proofType)) {
      throw new BatchProofTypeMismatchError(txHash, params.proofType, verified);
    }

    const proofType = params.proofType;
    const submissions: BatchSubmitResult["submissions"] = entries.map((entry, i) => ({
      index: entry.index,
      amount: entry.amount,
      txHash,
      // Lengths match, so index i is present.
      proofHash: (verified[i] as BatchVerifiedEvent).proofHash,
      proofType,
    }));

    return {
      tradeId: params.batch.tradeId,
      txHash,
      submissions,
    };
  }
}

/**
 * This Oracle's `ComplianceVerified` events in a batch receipt, in emission
 * (input) order. When none decodes but the Oracle emitted the pre-#54 event,
 * throws `OracleEventVersionError` with the legacy logs' proof hashes.
 */
function decodeBatchVerified(
  oracle: Address,
  logs: readonly Log[],
  txHash: Hex,
): BatchVerifiedEvent[] {
  const own = logs.filter((l) => l.address.toLowerCase() === oracle.toLowerCase());
  const verified = own
    .filter((l) => l.topics[0] === COMPLIANCE_VERIFIED_TOPIC)
    .map((l) => {
      const { args } = decodeEventLog({
        abi: ORACLE_ABI,
        eventName: "ComplianceVerified",
        topics: l.topics,
        data: l.data,
        strict: true,
      });
      return { proofHash: args.proofHash, proofType: args.proofType };
    });
  if (verified.length > 0) return verified;
  const legacy = own.filter((l) => l.topics[0] === LEGACY_COMPLIANCE_VERIFIED_TOPIC);
  if (legacy.length > 0) {
    throw new OracleEventVersionError(
      txHash,
      legacy.map((l) => l.topics[3]).filter((h): h is Hex => h !== undefined),
    );
  }
  return [];
}
