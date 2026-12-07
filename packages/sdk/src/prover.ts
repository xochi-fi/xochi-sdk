/**
 * ERC8262Prover -- high-level proof generation for all 9 circuit types.
 */

import { Noir } from "@noir-lang/noir_js";
import { Barretenberg, UltraHonkBackend } from "@aztec-foundation/bb.js";
import type { Client } from "viem";
import type { CircuitLoader, CircuitName, ProofResult } from "./types.js";
import { encodeProof, encodePublicInputs } from "./encoding.js";
import { buildRiskScoreInputs, type RiskScoreInput } from "./inputs/risk-score.js";
import {
  buildRiskScoreSignedInputs,
  type RiskScoreSignedInput,
} from "./inputs/risk-score-signed.js";
import { buildComplianceInputs, type ComplianceInput } from "./inputs/compliance.js";
import {
  buildComplianceSignedInputs,
  type ComplianceSignedInput,
} from "./inputs/compliance-signed.js";
import {
  buildComplianceMultiSignedInputs,
  type ComplianceMultiSignedInput,
} from "./inputs/compliance-multi-signed.js";
import { buildMembershipInputs, type MembershipInput } from "./inputs/membership.js";
import { buildNonMembershipInputs, type NonMembershipInput } from "./inputs/non-membership.js";
import {
  buildPatternInputs,
  resolvePatternTimestamp,
  type PatternInput,
} from "./inputs/pattern.js";
import { buildAttestationInputs, type AttestationInput } from "./inputs/attestation.js";
import { chainProofTimestamp } from "./recency.js";

/** Options for {@link ERC8262Prover}. */
export interface ProverOptions {
  /**
   * Any viem client on the Oracle's chain. `proveRiskScore`, `proveCompliance`,
   * `proveMembership`, `proveNonMembership`, `provePattern` and
   * `proveAttestation` date a proof given no `timestamp` (`currentTimestamp`
   * for attestation) with `chainProofTimestamp(client)`, the earlier of the
   * local clock and the latest block's timestamp (one RPC read per proof).
   * Chain stamps never go backwards within one prover: each is
   * `max(previous chain stamp, chainProofTimestamp(client))`, so a
   * load-balanced RPC whose `latest` steps back cannot date a later proof of a
   * batch before an earlier one (COMPLIANCE ratchets on-chain, and
   * `proveBatch` proves in order). An explicit timestamp neither reads nor
   * moves that mark. Without a client they keep the builders' local-clock
   * default, which the Oracle rejects while it is ahead of the chain head.
   * The signed provers take the timestamp the provider signed and never read
   * the chain.
   */
  client?: Client;
}

export class ERC8262Prover {
  private api: Barretenberg | null = null;
  private readonly client: Client | undefined;
  private lastChainStamp = 0n;

  constructor(
    private loader: CircuitLoader,
    options: ProverOptions = {},
  ) {
    this.client = options.client;
  }

  /** The given proof timestamp, else the chain's when a client is configured. */
  private async stamp(given: string | undefined): Promise<string | undefined> {
    if (given !== undefined || !this.client) return given;
    const stamp = BigInt(await chainProofTimestamp(this.client));
    if (stamp > this.lastChainStamp) this.lastChainStamp = stamp;
    return String(this.lastChainStamp);
  }

  private async getApi(): Promise<Barretenberg> {
    if (!this.api) {
      this.api = await Barretenberg.new();
    }
    return this.api;
  }

  private async prove(
    circuitName: CircuitName,
    inputs: Record<string, unknown>,
  ): Promise<ProofResult> {
    const circuit = await this.loader.load(circuitName);
    const api = await this.getApi();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const noir = new Noir(circuit as any);
    const backend = new UltraHonkBackend(circuit.bytecode, api);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { witness } = await noir.execute(inputs as any);
    const proofData = await backend.generateProof(witness, {
      verifierTarget: "evm",
    });

    return {
      proof: proofData.proof,
      publicInputs: proofData.publicInputs,
      proofHex: encodeProof(proofData.proof),
      publicInputsHex: encodePublicInputs(proofData.publicInputs),
    };
  }

  async proveRiskScore(opts: RiskScoreInput): Promise<ProofResult> {
    const inputs = buildRiskScoreInputs({ ...opts, timestamp: await this.stamp(opts.timestamp) });
    return this.prove("risk_score", inputs);
  }

  async proveCompliance(opts: ComplianceInput): Promise<ProofResult> {
    const inputs = buildComplianceInputs({ ...opts, timestamp: await this.stamp(opts.timestamp) });
    return this.prove("compliance", inputs);
  }

  /**
   * Generate a COMPLIANCE_SIGNED proof.
   *
   * Caller MUST provide a `signedBundle` produced by
   * `signSignals()` (in `@xochi/provider`) -- the circuit verifies the provider's
   * secp256k1 signature in-circuit. The `signer_pubkey_hash` from the bundle
   * also becomes a public input that the Oracle validates against
   * `_validSignerPubkeyHashes`.
   *
   * Use this for jurisdictions where `JurisdictionConfig.requireSignedSignals`
   * is true (US, SG); permissive jurisdictions (EU, UK) accept either variant.
   */
  async proveComplianceSigned(opts: ComplianceSignedInput): Promise<ProofResult> {
    const inputs = buildComplianceSignedInputs(opts);
    return this.prove("compliance_signed", inputs);
  }

  /** Generate a RISK_SCORE_SIGNED proof. */
  async proveRiskScoreSigned(opts: RiskScoreSignedInput): Promise<ProofResult> {
    const inputs = buildRiskScoreSignedInputs(opts);
    return this.prove("risk_score_signed", inputs);
  }

  /**
   * Generate a COMPLIANCE_MULTI_SIGNED proof (proof type 0x09).
   *
   * Bundles up to MAX_PROVIDERS_MULTI (=5) provider signatures into a single
   * proof. M of them (`thresholdM`) must each be a valid secp256k1 signature
   * over a slot-specific Pedersen digest AND each must individually attest the
   * subject is below the jurisdiction's high-risk floor.
   *
   * Per-slot signatures are produced by `signSlotPayload()` in `@xochi/provider` --
   * each signer signs the digest that embeds its own `slotIndex`. Inactive
   * slots are passed as `null` in `opts.slots`; the builder fills the
   * inactive-slot witness convention (weight_sum=1, weights=[1,0..0],
   * signals=[0;8], ECDSA-solvable padding pubkey/sig) automatically.
   *
   * Jurisdiction floors on M (mirrors `JurisdictionConfig.minMultiProviderThreshold`):
   *   - EU=1, UK=1
   *   - US=2, SG=2, UAE=2
   *
   * The Oracle additionally requires each active signer's pubkey hash to be in
   * its `_validSignerPubkeyHashes` registry; reverts that come back as typed
   * errors are `InsufficientSignersError`, `BelowJurisdictionMinProvidersError`,
   * `DuplicateSignerError`, and `InvalidThresholdMError`.
   */
  async proveComplianceMultiSigned(opts: ComplianceMultiSignedInput): Promise<ProofResult> {
    const inputs = buildComplianceMultiSignedInputs(opts);
    return this.prove("compliance_multi_signed", inputs);
  }

  async proveMembership(opts: MembershipInput): Promise<ProofResult> {
    const inputs = buildMembershipInputs({ ...opts, timestamp: await this.stamp(opts.timestamp) });
    return this.prove("membership", inputs);
  }

  async proveNonMembership(opts: NonMembershipInput): Promise<ProofResult> {
    const inputs = buildNonMembershipInputs({
      ...opts,
      timestamp: await this.stamp(opts.timestamp),
    });
    return this.prove("non_membership", inputs);
  }

  /**
   * Generate a PATTERN proof. Without `timestamp`, a configured client dates
   * it `max(chain stamp, notBefore)`; see {@link PatternInput.notBefore}.
   */
  async provePattern(opts: PatternInput): Promise<ProofResult> {
    const chainStamp = await this.stamp(opts.timestamp);
    const timestamp =
      opts.timestamp === undefined && chainStamp !== undefined
        ? resolvePatternTimestamp(opts, chainStamp)
        : opts.timestamp;
    const inputs = buildPatternInputs({ ...opts, timestamp });
    return this.prove("pattern", inputs);
  }

  async proveAttestation(opts: AttestationInput): Promise<ProofResult> {
    const currentTimestamp =
      opts.currentTimestamp ?? (this.client ? Number(await this.stamp(undefined)) : undefined);
    const inputs = buildAttestationInputs({ ...opts, currentTimestamp });
    return this.prove("attestation", inputs);
  }

  async verify(
    circuitName: CircuitName,
    proof: Uint8Array,
    publicInputs: string[],
  ): Promise<boolean> {
    const circuit = await this.loader.load(circuitName);
    const api = await this.getApi();
    const backend = new UltraHonkBackend(circuit.bytecode, api);
    return backend.verifyProof({ proof, publicInputs }, { verifierTarget: "evm" });
  }

  async destroy(): Promise<void> {
    if (this.api) {
      await this.api.destroy();
      this.api = null;
    }
  }
}
