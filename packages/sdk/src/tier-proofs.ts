/**
 * Tier proof generation and verification.
 *
 * Proves "trust score >= threshold" without revealing exact score,
 * using the risk_score Noir circuit via UltraHonk.
 *
 * Self-attested: the risk_score signals are private and unsigned, so a tier
 * proof shows only that the prover chose a score meeting the threshold. It is
 * not evidence of trust. Fees and privacy access MUST come from an
 * authoritative score, never from a tier proof.
 */

import { bytesToHex, encodePacked, keccak256, type Address, type Client, type Hex } from "viem";
import type { CircuitLoader } from "./types.js";
import { encodeProof, encodePublicInputs } from "./encoding.js";
import { DEFAULT_CONFIG_HASH, PROOF_TYPES, PUBLIC_INPUT_COUNTS } from "./constants.js";
import { validateSubmitter, validateTimestamp } from "./inputs/validate.js";
import { chainProofTimestamp, DEFAULT_MAX_PROOF_AGE } from "./recency.js";
import { type TierThreshold, type TierName, getTierName } from "./tiers.js";

export type { TierThreshold };

// ============================================================
// Types
// ============================================================

export interface TierProof {
  threshold: TierThreshold;
  tierName: TierName;
  /** UltraHonk proof bytes (hex) */
  proofHex: Hex;
  /** Public inputs (hex, 32-byte padded concatenated) */
  publicInputsHex: Hex;
  /** Raw proof bytes */
  proof: Uint8Array;
  /** Raw public inputs */
  publicInputs: string[];
  /** keccak256(abi.encodePacked(uint256 score, bytes32 blindingFactor)); reveals neither */
  scoreCommitment: Hex;
  /**
   * Proof timestamp (unix seconds), bound as risk_score public input 7. The
   * Oracle refuses the proof once it is older than `MAX_PROOF_AGE` (1 hour).
   */
  timestamp: number;
  /**
   * Prover-side bookkeeping only, not bound to the proof: `verifyTierProof`
   * ignores them. `createdAt` is when it was generated (ms); `expiresAt` is
   * the Oracle's submission deadline in ms, `(timestamp + MAX_PROOF_AGE) * 1000`,
   * after which it refuses the proof as `ProofTimestampStale`.
   */
  createdAt: number;
  expiresAt: number;
}

export interface TierProofVerification {
  /**
   * bb.js accepted the proof AND its public inputs encode a tier claim bound
   * to the expected submitter and config.
   */
  valid: boolean;
  /** Threshold the public inputs prove (0 when invalid); never the caller's label. */
  threshold: TierThreshold;
  tierName: TierName;
  /** Proof timestamp (unix seconds) read from the public inputs (0 when invalid). */
  timestamp: number;
  error?: string;
}

export interface TierProofExpectations {
  /** Address the proof must be bound to (the circuit's `submitter` public input). */
  submitter: Address;
  /** Config hash the proof must commit to (default DEFAULT_CONFIG_HASH). */
  configHash?: Hex;
}

/** Options for `generateTierProof` / `generateHighestTierProof`. */
export interface TierProofOptions {
  /** Config hash the proof commits to (default `DEFAULT_CONFIG_HASH`). */
  configHash?: string;
  /**
   * Proof timestamp (unix seconds, as a string like every builder's
   * `timestamp` and `chainProofTimestamp()`'s result), public input 7,
   * validated before proving. Takes precedence over `client`. The Oracle
   * rejects it when after `block.timestamp` (`ProofTimestampInFuture`) or
   * more than `MAX_PROOF_AGE` (1 hour) before it (`ProofTimestampStale`).
   */
  timestamp?: string;
  /**
   * Any viem client on the Oracle's chain. Without `timestamp`, the proof is
   * dated `chainProofTimestamp(client)`: the earlier of the local clock and
   * the latest block's timestamp (one RPC read). With neither, it is dated by
   * the local clock, which the Oracle (and `OracleLite.verifyProof` at its
   * default `"latest"`) rejects while it is ahead of the chain head: a client
   * clock running fast, or a proof stamped in the second after the latest block.
   */
  client?: Client;
}

/** Tier claim decoded from risk_score public inputs. */
export interface DecodedTierProofClaim {
  /** Proven threshold (25, 50, 75 or 100). */
  threshold: TierThreshold;
  /**
   * Proof timestamp (unix seconds), public input 7. Prover-chosen: it bounds
   * how long the proof can be used, not when the score was observed. Bound its
   * age against this value (e.g. `assertProofRecent`), never against an
   * attestation's block time.
   */
  timestamp: number;
}

type ProvableTierThreshold = Exclude<TierThreshold, 0>;

// ============================================================
// Tier claim encoding
// ============================================================

/**
 * Thresholds a tier proof can attest, highest first. Standard (0) is the
 * default and has no proof: "score >= 0" would need bound_lower = -1, and the
 * Oracle rejects "score > 0" as TrivialRiskBound.
 */
const PROVABLE_THRESHOLDS: readonly ProvableTierThreshold[] = [100, 75, 50, 25];

/** Provider set hash of the fixed tier-proof witness (provider id 1, weight 100). */
const TIER_PROVIDER_SET_HASH =
  "0x14b6becf762f80a24078e62fc9a7eca246b8e406d19962dda817b173f30a94b2" as Hex;

// risk_score public-input order (ERC-8262 circuits/risk_score/src/main.nr)
const PI_PROOF_TYPE = 0;
const PI_DIRECTION = 1;
const PI_BOUND_LOWER = 2;
const PI_BOUND_UPPER = 3;
const PI_RESULT = 4;
const PI_CONFIG_HASH = 5;
const PI_PROVIDER_SET_HASH = 6;
const PI_TIMESTAMP = 7;
const PI_SUBMITTER = 8;

/** Exclusive upper bound of the circuit's `validate_timestamp` (2^40). */
const MAX_TIMESTAMP = 1n << 40n;

const RISK_PROOF_THRESHOLD = 1n;
const DIRECTION_GT = 1n;

/**
 * bound_lower for tier threshold T. The circuit proves `score_bps > bound_lower`
 * with score_bps = signal * 100 for the single-provider witness, so T*100 - 1
 * makes the strict comparison mean "score >= T" for integer scores. For T in
 * 25..100 it lies in (0, 10000), which the Oracle's `_validateRiskBounds`
 * accepts; T = 100 proves with signal 100 (10000 > 9999).
 */
function tierBoundLower(threshold: ProvableTierThreshold): number {
  return threshold * 100 - 1;
}

function isProvableThreshold(value: number): value is ProvableTierThreshold {
  return (PROVABLE_THRESHOLDS as readonly number[]).includes(value);
}

interface TierClaim {
  threshold: ProvableTierThreshold;
  configHash: bigint;
  providerSetHash: bigint;
  timestamp: number;
  submitter: bigint;
}

/** Parse the tier-claim shape from risk_score public inputs, or describe why it is not one. */
function readTierClaim(publicInputs: readonly string[]): TierClaim | { error: string } {
  const expectedCount = PUBLIC_INPUT_COUNTS[PROOF_TYPES.RISK_SCORE];
  if (publicInputs.length !== expectedCount) {
    return {
      error: `Expected ${String(expectedCount)} risk_score public inputs, got ${String(publicInputs.length)}`,
    };
  }
  const bad = publicInputs.findIndex((w) => !/^0x[0-9a-fA-F]{1,64}$/.test(w));
  if (bad !== -1) {
    return { error: `Public input ${String(bad)} is not a 0x-prefixed field element` };
  }
  const pi = publicInputs.map((w) => BigInt(w));

  const fixed: Array<[number, bigint, string]> = [
    [PI_PROOF_TYPE, RISK_PROOF_THRESHOLD, "proof_type"],
    [PI_DIRECTION, DIRECTION_GT, "direction"],
    [PI_RESULT, 1n, "result"],
    [PI_BOUND_UPPER, 0n, "bound_upper"],
  ];
  for (const [index, want, name] of fixed) {
    if (pi[index] !== want) {
      return { error: `${name} is ${String(pi[index])}, expected ${String(want)}` };
    }
  }

  const boundLower = pi[PI_BOUND_LOWER];
  const threshold = Number((boundLower + 1n) / 100n);
  if ((boundLower + 1n) % 100n !== 0n || !isProvableThreshold(threshold)) {
    return {
      error: `bound_lower ${String(boundLower)} does not encode a tier threshold (T*100 - 1 for T in 25, 50, 75, 100)`,
    };
  }

  const timestamp = pi[PI_TIMESTAMP];
  if (timestamp >= MAX_TIMESTAMP) {
    return { error: `timestamp ${String(timestamp)} is not below 2^40` };
  }

  return {
    threshold,
    configHash: pi[PI_CONFIG_HASH],
    providerSetHash: pi[PI_PROVIDER_SET_HASH],
    timestamp: Number(timestamp),
    submitter: pi[PI_SUBMITTER],
  };
}

/**
 * Decode and check the tier claim in risk_score public inputs.
 *
 * Requires the exact tier-proof encoding (threshold proof, direction GT,
 * result true, bound_upper 0, bound_lower = T*100 - 1), the fixed tier-proof
 * provider set, and the expected config hash and submitter. Returns the proven
 * threshold and the proof timestamp; throws describing the first mismatch.
 * Does not check the timestamp's age: that is the caller's policy.
 *
 * Does NOT verify the proof itself. Pair it with `verifyTierProof`, or with an
 * on-chain verification whose `publicInputs` it reads (`OracleLite.verifyProof`).
 */
export function decodeTierProofClaim(
  publicInputs: readonly string[],
  expected: TierProofExpectations,
): DecodedTierProofClaim {
  validateSubmitter(expected.submitter);
  const claim = readTierClaim(publicInputs);
  if ("error" in claim) throw new Error(claim.error);

  const configHash = expected.configHash ?? DEFAULT_CONFIG_HASH;
  if (claim.configHash !== BigInt(configHash)) {
    throw new Error(`config_hash does not match the expected ${configHash}`);
  }
  if (claim.providerSetHash !== BigInt(TIER_PROVIDER_SET_HASH)) {
    throw new Error("provider_set_hash is not the tier-proof provider set");
  }
  if (claim.submitter !== BigInt(expected.submitter)) {
    throw new Error(`submitter does not match the expected ${expected.submitter}`);
  }
  return { threshold: claim.threshold, timestamp: claim.timestamp };
}

// ============================================================
// Score Commitment (display-only)
// ============================================================

/**
 * Create a display commitment to a score:
 * `keccak256(abi.encodePacked(uint256 score, bytes32 blindingFactor))`.
 *
 * This is NOT a Pedersen commitment and nothing verifies it against the proof;
 * the real score hiding happens inside the Noir circuit (score is a private
 * input). Keep `blindingFactor` secret: with it the score is brute-forceable.
 */
export function createScoreCommitment(
  score: number,
  blindingFactor?: Hex,
): { commitment: Hex; blindingFactor: Hex } {
  if (!Number.isSafeInteger(score) || score < 0) {
    throw new Error(`score must be a non-negative integer, got ${String(score)}`);
  }
  const blinding = blindingFactor ?? bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  if (!/^0x[0-9a-fA-F]{64}$/.test(blinding)) {
    throw new Error("blindingFactor must be 32 bytes of 0x-prefixed hex");
  }
  const commitment = keccak256(encodePacked(["uint256", "bytes32"], [BigInt(score), blinding]));
  return { commitment, blindingFactor: blinding };
}

// ============================================================
// Tier Proof Generation
// ============================================================

/**
 * Throw unless `options` is a plain options object: 0.4.0 took `configHash`
 * positionally, which an untyped caller would otherwise see silently ignored.
 */
function assertTierProofOptions(options: unknown): void {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new TypeError(
      `Tier proof options must be an object, got ${options === null ? "null" : typeof options}; since 0.5.0 the last argument is { configHash?, timestamp?, client? } (was configHash: pass { configHash })`,
    );
  }
}

function assertScore(score: number): void {
  if (!Number.isFinite(score) || score < 0) {
    throw new Error(`Score must be a finite non-negative number, got ${String(score)}`);
  }
}

/**
 * Generate a tier proof proving score >= threshold.
 *
 * `threshold` must be 25, 50, 75 or 100 (Standard needs no proof). Fractional
 * scores round down and scores above 100 prove as 100: circuit signals are
 * integers capped at 100, and Institutional is the 100+ tier.
 *
 * Pass `options.client` (or `options.timestamp`) to date the proof from the
 * chain; see {@link TierProofOptions}.
 */
export async function generateTierProof(
  loader: CircuitLoader,
  score: number,
  threshold: TierThreshold,
  submitter: Address,
  options: TierProofOptions = {},
): Promise<TierProof> {
  assertTierProofOptions(options);
  assertScore(score);
  if (!isProvableThreshold(threshold)) {
    throw new Error(
      threshold === 0
        ? "Standard (threshold 0) is the default tier and has no proof; the Oracle rejects a 'score > 0' claim as TrivialRiskBound"
        : `Invalid tier threshold ${String(threshold)}: expected 25, 50, 75 or 100`,
    );
  }
  validateSubmitter(submitter);

  const signal = Math.min(Math.floor(score), 100);
  const boundLower = tierBoundLower(threshold);
  if (signal * 100 <= boundLower) {
    throw new Error(`Score ${String(score)} does not meet threshold ${String(threshold)}`);
  }

  const now = Date.now();
  const timestamp = Number(
    options.timestamp ??
      (options.client ? await chainProofTimestamp(options.client) : Math.floor(now / 1000)),
  );
  validateTimestamp(timestamp);

  const { Noir } = await import("@noir-lang/noir_js");
  const { Barretenberg, UltraHonkBackend } = await import("@aztec-foundation/bb.js");

  // Single-provider risk_score witness: signals[0] = score, weights[0] = 100,
  // threshold proof (proof_type 1), direction GT, bound_lower = T*100 - 1.
  const inputs = {
    signals: [String(signal), "0", "0", "0", "0", "0", "0", "0"],
    weights: ["100", "0", "0", "0", "0", "0", "0", "0"],
    weight_sum: "100",
    provider_ids: ["1", "0", "0", "0", "0", "0", "0", "0"],
    num_providers: "1",
    proof_type: String(RISK_PROOF_THRESHOLD),
    direction: String(DIRECTION_GT),
    bound_lower: String(boundLower),
    bound_upper: "0",
    result: "1",
    config_hash: options.configHash ?? DEFAULT_CONFIG_HASH,
    provider_set_hash: TIER_PROVIDER_SET_HASH,
    timestamp: String(timestamp),
    submitter,
  };
  const circuit = await loader.load("risk_score");
  const api = await Barretenberg.new();

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const noir = new Noir(circuit as any);
    const backend = new UltraHonkBackend(circuit.bytecode, api);

    const { witness } = await noir.execute(inputs);
    const proofData = await backend.generateProof(witness, {
      verifierTarget: "evm",
    });

    const commitment = createScoreCommitment(Math.floor(score));

    return {
      threshold,
      tierName: getTierName(threshold),
      proofHex: encodeProof(proofData.proof),
      publicInputsHex: encodePublicInputs(proofData.publicInputs),
      proof: proofData.proof,
      publicInputs: proofData.publicInputs,
      scoreCommitment: commitment.commitment,
      timestamp,
      createdAt: now,
      expiresAt: (timestamp + DEFAULT_MAX_PROOF_AGE) * 1000,
    };
  } finally {
    await api.destroy();
  }
}

/**
 * Generate a proof for the highest tier the score qualifies for.
 * Returns null below Trusted (25): Standard has no proof.
 */
export async function generateHighestTierProof(
  loader: CircuitLoader,
  score: number,
  submitter: Address,
  options: TierProofOptions = {},
): Promise<TierProof | null> {
  assertTierProofOptions(options);
  assertScore(score);
  const threshold = PROVABLE_THRESHOLDS.find((t) => score >= t);
  if (threshold === undefined) return null;
  return generateTierProof(loader, score, threshold, submitter, options);
}

// ============================================================
// Tier Proof Verification
// ============================================================

/**
 * Verify a tier proof client-side using bb.js.
 *
 * Valid only when the public inputs encode a tier claim bound to
 * `expected.submitter` and `expected.configHash` (see decodeTierProofClaim),
 * the proof's `threshold` label equals the proven threshold, and bb.js accepts
 * the proof. The returned threshold, tier and timestamp are the prover's
 * self-attested claim, read from the public inputs. The proof's age is not
 * checked: bound the returned `timestamp`. `proof.timestamp`, `createdAt` and
 * `expiresAt` are ignored.
 */
export async function verifyTierProof(
  loader: CircuitLoader,
  proof: TierProof,
  expected: TierProofExpectations,
): Promise<TierProofVerification> {
  const invalid = (error: string): TierProofVerification => ({
    valid: false,
    threshold: 0,
    tierName: getTierName(0),
    timestamp: 0,
    error,
  });

  let claim: DecodedTierProofClaim;
  try {
    claim = decodeTierProofClaim(proof.publicInputs, expected);
  } catch (err) {
    return invalid(err instanceof Error ? err.message : String(err));
  }
  const { threshold, timestamp } = claim;
  if (proof.threshold !== threshold) {
    return invalid(
      `Proof is labelled threshold ${String(proof.threshold)} but proves ${String(threshold)}`,
    );
  }

  try {
    const { Barretenberg, UltraHonkBackend } = await import("@aztec-foundation/bb.js");
    const circuit = await loader.load("risk_score");
    const api = await Barretenberg.new();

    try {
      const backend = new UltraHonkBackend(circuit.bytecode, api);
      const valid = await backend.verifyProof(
        { proof: proof.proof, publicInputs: proof.publicInputs },
        { verifierTarget: "evm" },
      );
      if (!valid) return invalid("Invalid proof");
      return {
        valid: true,
        threshold,
        tierName: getTierName(threshold),
        timestamp,
      };
    } finally {
      await api.destroy();
    }
  } catch (err) {
    return invalid(err instanceof Error ? err.message : "Verification failed");
  }
}
