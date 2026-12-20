/**
 * Typed contract errors.
 *
 * Solidity custom errors thrown by ERC8262Oracle, ERC8262Verifier, and
 * SettlementRegistry are decoded into named JavaScript classes so consumers
 * can `instanceof` them in error handlers instead of regex-matching messages.
 *
 * Usage:
 *   try { await oracle.submitCompliance(...) }
 *   catch (err) {
 *     if (err instanceof SubmitterMismatchError) { ... }
 *     if (err instanceof ProofAlreadyUsedError) { ... }
 *     if (err instanceof ERC8262ContractError) { ... }  // any decoded revert
 *   }
 */

import type { Abi, Address, Hex } from "viem";
import { BaseError, ContractFunctionRevertedError, decodeErrorResult } from "viem";
import { MIN_MULTI_PROVIDER_THRESHOLDS } from "./constants.js";

/** Base class for all decoded contract errors. */
export class ERC8262ContractError extends Error {
  readonly errorName: string;
  readonly args: readonly unknown[];

  constructor(errorName: string, args: readonly unknown[], message?: string) {
    super(message ?? `Contract reverted: ${errorName}`);
    this.name = this.constructor.name;
    this.errorName = errorName;
    this.args = args;
  }
}

// ============================================================
// Oracle errors
// ============================================================

/**
 * A `submitComplianceBatch` transaction landed, so its proofs are recorded
 * on-chain, but its receipt did not decode as the SDK expects. Not a revert:
 * `txHash` and whatever was decoded are kept so the caller loses nothing.
 */
export class BatchReceiptError extends Error {
  readonly txHash: Hex;
  constructor(txHash: Hex, message: string) {
    super(`${message} (tx: ${txHash})`);
    this.name = this.constructor.name;
    this.txHash = txHash;
  }
}

/** One decoded `ComplianceVerified` log of a batch receipt. */
export interface BatchVerifiedEvent {
  proofHash: Hex;
  proofType: number;
}

/**
 * The Oracle emitted only the pre-ERC-8262#54 `ComplianceVerified` (no
 * `proofType`): it predates #54. The proofs are recorded; `proofHashes` are
 * read from the legacy logs' `topics[3]`, in emission order.
 */
export class OracleEventVersionError extends BatchReceiptError {
  readonly proofHashes: readonly Hex[];
  constructor(txHash: Hex, proofHashes: readonly Hex[]) {
    super(
      txHash,
      `Oracle predates ERC-8262#54: it emitted ${String(proofHashes.length)} legacy ComplianceVerified event(s) without proofType; the proofs are recorded`,
    );
    this.proofHashes = proofHashes;
  }
}

/** The Oracle recorded a proof type other than the one submitted. The proofs are recorded. */
export class BatchProofTypeMismatchError extends BatchReceiptError {
  readonly expectedProofType: number;
  readonly events: readonly BatchVerifiedEvent[];
  constructor(txHash: Hex, expectedProofType: number, events: readonly BatchVerifiedEvent[]) {
    const recorded = [...new Set(events.map((e) => e.proofType))].join(", ");
    super(
      txHash,
      `ComplianceVerified recorded proofType ${recorded}, submitted ${String(expectedProofType)}; the proofs are recorded`,
    );
    this.expectedProofType = expectedProofType;
    this.events = events;
  }
}

/** The receipt carries a different number of this Oracle's `ComplianceVerified` events than sub-trades submitted. */
export class BatchEventCountError extends BatchReceiptError {
  readonly expected: number;
  readonly events: readonly BatchVerifiedEvent[];
  constructor(txHash: Hex, expected: number, events: readonly BatchVerifiedEvent[]) {
    super(
      txHash,
      `Expected ${String(expected)} ComplianceVerified events, got ${String(events.length)}`,
    );
    this.expected = expected;
    this.events = events;
  }
}

export class SubmitterMismatchError extends ERC8262ContractError {
  constructor() {
    super("SubmitterMismatch", [], "Proof submitter does not match msg.sender (anti-frontrun)");
  }
}

export class ProofAlreadyUsedError extends ERC8262ContractError {
  readonly proofHash: string;
  constructor(proofHash: string) {
    super("ProofAlreadyUsed", [proofHash], `Proof already submitted: ${proofHash}`);
    this.proofHash = proofHash;
  }
}

/**
 * A full 32-byte proof word at `wordIndex` is not below the BN254 scalar
 * modulus r. The Oracle refuses it before verification: `word + r` would
 * verify as `word` under a second `proofHash`, replaying the proof.
 */
export class NonCanonicalProofError extends ERC8262ContractError {
  readonly wordIndex: bigint;
  constructor(wordIndex: bigint) {
    super(
      "NonCanonicalProof",
      [wordIndex],
      `Proof word ${String(wordIndex)} is not a canonical field element (>= BN254 scalar modulus)`,
    );
    this.wordIndex = wordIndex;
  }
}

export class ProofTimestampStaleError extends ERC8262ContractError {
  readonly proofTimestamp: bigint;
  readonly blockTimestamp: bigint;
  constructor(proofTimestamp: bigint, blockTimestamp: bigint) {
    super(
      "ProofTimestampStale",
      [proofTimestamp, blockTimestamp],
      `Proof timestamp ${String(proofTimestamp)} too old (block ${String(blockTimestamp)}, max age 1h)`,
    );
    this.proofTimestamp = proofTimestamp;
    this.blockTimestamp = blockTimestamp;
  }
}

export class ProofTimestampInFutureError extends ERC8262ContractError {
  readonly proofTimestamp: bigint;
  readonly blockTimestamp: bigint;
  constructor(proofTimestamp: bigint, blockTimestamp: bigint) {
    super(
      "ProofTimestampInFuture",
      [proofTimestamp, blockTimestamp],
      `Proof timestamp ${String(proofTimestamp)} is ahead of block ${String(blockTimestamp)}; ` +
        "re-prove with a timestamp at or before the chain clock",
    );
    this.proofTimestamp = proofTimestamp;
    this.blockTimestamp = blockTimestamp;
  }
}

/**
 * The per-(subject, jurisdiction, proof type) ratchet already holds a newer
 * proof timestamp. Not retryable as-is: concurrently generated proofs of one
 * ratcheted type must be submitted in non-decreasing timestamp order, and an
 * older one must be re-proved with a current timestamp. RISK_SCORE (0x02) and
 * PATTERN (0x03) never ratchet, so they never revert with it.
 */
export class ProofTimestampNotMonotonicError extends ERC8262ContractError {
  readonly proofTimestamp: bigint;
  readonly lastTimestamp: bigint;
  constructor(proofTimestamp: bigint, lastTimestamp: bigint) {
    super(
      "ProofTimestampNotMonotonic",
      [proofTimestamp, lastTimestamp],
      `Proof timestamp ${String(proofTimestamp)} is older than the last accepted ` +
        `${String(lastTimestamp)} for this proof type; re-prove with a current timestamp`,
    );
    this.proofTimestamp = proofTimestamp;
    this.lastTimestamp = lastTimestamp;
  }
}

export class TimeWindowTooSmallError extends ERC8262ContractError {
  readonly timeWindow: bigint;
  readonly minimum: bigint;
  constructor(timeWindow: bigint, minimum: bigint) {
    super(
      "TimeWindowTooSmall",
      [timeWindow, minimum],
      `Pattern time_window ${String(timeWindow)} below minimum ${String(minimum)}`,
    );
    this.timeWindow = timeWindow;
    this.minimum = minimum;
  }
}

export class TimeWindowTooLargeError extends ERC8262ContractError {
  readonly timeWindow: bigint;
  readonly maximum: bigint;
  constructor(timeWindow: bigint, maximum: bigint) {
    super(
      "TimeWindowTooLarge",
      [timeWindow, maximum],
      `Pattern time_window ${String(timeWindow)} above maximum ${String(maximum)}`,
    );
    this.timeWindow = timeWindow;
    this.maximum = maximum;
  }
}

export class EmptyBatchError extends ERC8262ContractError {
  constructor() {
    super("EmptyBatch", [], "Cannot submit empty batch");
  }
}

export class BatchTooLargeError extends ERC8262ContractError {
  constructor() {
    super("BatchTooLarge", [], "Batch exceeds MAX_BATCH_SIZE (10)");
  }
}

export class SignedSignalsRequiredError extends ERC8262ContractError {
  readonly jurisdictionId: number;
  readonly proofType: number;
  constructor(jurisdictionId: number, proofType: number) {
    super(
      "SignedSignalsRequired",
      [jurisdictionId, proofType],
      `Jurisdiction ${String(jurisdictionId)} requires a signed-variant proof; got proofType ${String(proofType)}`,
    );
    this.jurisdictionId = jurisdictionId;
    this.proofType = proofType;
  }
}

export class InvalidSignerPubkeyHashError extends ERC8262ContractError {
  readonly signerPubkeyHash: string;
  constructor(signerPubkeyHash: string) {
    super(
      "InvalidSignerPubkeyHash",
      [signerPubkeyHash],
      `Signer pubkey hash not registered with the Oracle: ${signerPubkeyHash}`,
    );
    this.signerPubkeyHash = signerPubkeyHash;
  }
}

export class BatchLengthMismatchError extends ERC8262ContractError {
  constructor() {
    super("BatchLengthMismatch", [], "Batch arrays have inconsistent lengths");
  }
}

// COMPLIANCE_MULTI_SIGNED (0x09)

export class InsufficientSignersError extends ERC8262ContractError {
  readonly active: number;
  readonly required: number;
  constructor(active: number, required: number) {
    super(
      "InsufficientSigners",
      [active, required],
      `Multi-signed proof has ${String(active)} active signer(s); need at least ${String(required)}`,
    );
    this.active = active;
    this.required = required;
  }
}

export class BelowJurisdictionMinProvidersError extends ERC8262ContractError {
  readonly jurisdictionId: number;
  readonly m: number;
  readonly floor: number;
  constructor(jurisdictionId: number, m: number, floor: number) {
    super(
      "BelowJurisdictionMinProviders",
      [jurisdictionId, m, floor],
      `threshold_m=${String(m)} below jurisdiction ${String(jurisdictionId)} floor=${String(floor)}`,
    );
    this.jurisdictionId = jurisdictionId;
    this.m = m;
    this.floor = floor;
  }
}

export class DuplicateSignerError extends ERC8262ContractError {
  readonly signerPubkeyHash: string;
  constructor(signerPubkeyHash: string) {
    super(
      "DuplicateSigner",
      [signerPubkeyHash],
      `Duplicate signer pubkey hash across active slots: ${signerPubkeyHash}`,
    );
    this.signerPubkeyHash = signerPubkeyHash;
  }
}

export class InvalidThresholdMError extends ERC8262ContractError {
  readonly thresholdM: number;
  constructor(thresholdM: number) {
    super(
      "InvalidThresholdM",
      [thresholdM],
      `threshold_m must be in [1, 5]; got ${String(thresholdM)}`,
    );
    this.thresholdM = thresholdM;
  }
}

// v2 Oracle: provider_set_hash registry and the multi-provider floor

/**
 * A single-provider compliance proof (0x01 COMPLIANCE or 0x07
 * COMPLIANCE_SIGNED) in a jurisdiction whose multi-provider floor is above 1
 * (US, SG, UAE): only 0x09 COMPLIANCE_MULTI_SIGNED with `threshold_m >= floor`
 * can attest there. Not retryable with the same proof type.
 */
export class MultiProviderRequiredError extends ERC8262ContractError {
  readonly jurisdictionId: number;
  readonly proofType: number;
  readonly floor: number;
  constructor(jurisdictionId: number, proofType: number, floor: number) {
    super(
      "MultiProviderRequired",
      [jurisdictionId, proofType, floor],
      `Jurisdiction ${String(jurisdictionId)} needs at least ${String(floor)} providers; ` +
        `proof type ${String(proofType)} carries one, prove COMPLIANCE_MULTI_SIGNED (0x09) instead`,
    );
    this.jurisdictionId = jurisdictionId;
    this.proofType = proofType;
    this.floor = floor;
  }
}

/**
 * Refuse a single-provider compliance proof (0x01, 0x07) for a jurisdiction
 * whose multi-provider floor is above 1 (US, SG, UAE): the v2 Oracle reverts
 * `MultiProviderRequired` there (0x01 first `SignedSignalsRequired`), and only
 * 0x09 with `threshold_m >= floor` can attest. Thrown as the same
 * `MultiProviderRequiredError` the Oracle's revert decodes to, before any
 * proving or sending.
 */
export function assertSingleProviderAllowed(jurisdictionId: number, proofType: number): void {
  const floor =
    MIN_MULTI_PROVIDER_THRESHOLDS[jurisdictionId as keyof typeof MIN_MULTI_PROVIDER_THRESHOLDS];
  if (floor !== undefined && floor > 1) {
    throw new MultiProviderRequiredError(jurisdictionId, proofType, floor);
  }
}

/**
 * The proof's `provider_set_hash` is not bound to its `config_hash` on the
 * Oracle (`registerProviderSetHash`), or is zero. A 0x09 proof carries the
 * config's canonical set (`canonicalProviderSetHash`) whichever providers sign.
 */
export class InvalidProviderSetHashError extends ERC8262ContractError {
  readonly configHash: string;
  readonly providerSetHash: string;
  constructor(configHash: string, providerSetHash: string) {
    super(
      "InvalidProviderSetHash",
      [configHash, providerSetHash],
      `Provider set ${providerSetHash} is not registered under config ${configHash}`,
    );
    this.configHash = configHash;
    this.providerSetHash = providerSetHash;
  }
}

/** A signed proof's signer belongs to a provider outside the proof's config expansion. */
export class SignerProviderNotInConfigError extends ERC8262ContractError {
  readonly providerId: bigint;
  readonly configHash: string;
  constructor(providerId: bigint, configHash: string) {
    super(
      "SignerProviderNotInConfig",
      [providerId, configHash],
      `Signer's provider ${String(providerId)} is not in config ${configHash}`,
    );
    this.providerId = providerId;
    this.configHash = configHash;
  }
}

/** The provider set was revoked under this config and can never be registered again. */
export class ProviderSetPermanentlyRevokedError extends ERC8262ContractError {
  readonly configHash: string;
  readonly providerSetHash: string;
  constructor(configHash: string, providerSetHash: string) {
    super(
      "ProviderSetPermanentlyRevoked",
      [configHash, providerSetHash],
      `Provider set ${providerSetHash} was permanently revoked under config ${configHash}`,
    );
    this.configHash = configHash;
    this.providerSetHash = providerSetHash;
  }
}

// Public-input shape errors (ProofTypes library)

export class InvalidPublicInputLengthError extends ERC8262ContractError {
  readonly proofType: number;
  readonly expected: bigint;
  readonly actual: bigint;
  constructor(proofType: number, expected: bigint, actual: bigint) {
    super(
      "InvalidPublicInputLength",
      [proofType, expected, actual],
      `proofType=${String(proofType)} expected ${String(expected)} public inputs, got ${String(actual)}`,
    );
    this.proofType = proofType;
    this.expected = expected;
    this.actual = actual;
  }
}

/** A public-input word is not a canonical BN254 scalar (`>= r`); ERC-8262#41. */
export class NonCanonicalPublicInputError extends ERC8262ContractError {
  readonly inputIndex: bigint;
  constructor(inputIndex: bigint) {
    super(
      "NonCanonicalPublicInput",
      [inputIndex],
      `public input ${String(inputIndex)} is not a canonical BN254 field element`,
    );
    this.inputIndex = inputIndex;
  }
}

export class UnalignedPublicInputsError extends ERC8262ContractError {
  readonly length: bigint;
  constructor(length: bigint) {
    super(
      "UnalignedPublicInputs",
      [length],
      `publicInputs length ${String(length)} is not a multiple of 32`,
    );
    this.length = length;
  }
}

// ============================================================
// Verifier errors
// ============================================================

export class VersionRevokedError extends ERC8262ContractError {
  readonly proofType: number;
  readonly version: bigint;
  constructor(proofType: number, version: bigint) {
    super(
      "VersionRevoked",
      [proofType, version],
      `Verifier version ${String(version)} for proofType ${String(proofType)} has been revoked`,
    );
    this.proofType = proofType;
    this.version = version;
  }
}

/** `verifyProofAtVersion`: the version's verifier address was revoked under some version. */
export class VerifierAddressRevokedError extends ERC8262ContractError {
  readonly proofType: number;
  readonly verifier: Address;
  constructor(proofType: number, verifier: Address) {
    super(
      "VerifierAddressRevoked",
      [proofType, verifier],
      `Verifier ${verifier} for proofType ${String(proofType)} has been revoked`,
    );
    this.proofType = proofType;
    this.verifier = verifier;
  }
}

export class TimelockNotElapsedError extends ERC8262ContractError {
  readonly proofType: number;
  readonly readyAt: bigint;
  constructor(proofType: number, readyAt: bigint) {
    super(
      "TimelockNotElapsed",
      [proofType, readyAt],
      `Verifier update timelock not elapsed for proofType ${String(proofType)} (ready at ${String(readyAt)})`,
    );
    this.proofType = proofType;
    this.readyAt = readyAt;
  }
}

// ============================================================
// Settlement registry errors
// ============================================================

export class TradeAlreadyExistsError extends ERC8262ContractError {
  readonly tradeId: string;
  constructor(tradeId: string) {
    super("TradeAlreadyExists", [tradeId], `Trade already registered: ${tradeId}`);
    this.tradeId = tradeId;
  }
}

export class TradeNotFoundError extends ERC8262ContractError {
  readonly tradeId: string;
  constructor(tradeId: string) {
    super("TradeNotFound", [tradeId], `Trade not found: ${tradeId}`);
    this.tradeId = tradeId;
  }
}

export class AttestationNotFoundError extends ERC8262ContractError {
  readonly proofHash: string;
  constructor(proofHash: string) {
    super("AttestationNotFound", [proofHash], `Attestation not found for proof: ${proofHash}`);
    this.proofHash = proofHash;
  }
}

export class SettlementRootMismatchError extends ERC8262ContractError {
  readonly expected: string;
  readonly actual: string;
  constructor(expected: string, actual: string) {
    super(
      "SettlementRootMismatch",
      [expected, actual],
      `pattern settlement_root mismatch (audit H-1): expected ${expected}, got ${actual}`,
    );
    this.expected = expected;
    this.actual = actual;
  }
}

/**
 * `finalizeTrade`: the PATTERN proof's own `timestamp` (public input 7)
 * predates the trade's `registerTrade` block. `proofTimestamp` is the proof's
 * time, not the Oracle attestation time, which may be later. Re-prove the
 * PATTERN proof dated at or after `tradeCreatedAt`.
 */
export class PatternProofPredatesTradeError extends ERC8262ContractError {
  readonly proofHash: string;
  readonly proofTimestamp: bigint;
  readonly tradeCreatedAt: bigint;
  constructor(proofHash: string, proofTimestamp: bigint, tradeCreatedAt: bigint) {
    super(
      "PatternProofPredatesTrade",
      [proofHash, proofTimestamp, tradeCreatedAt],
      `PATTERN proof ${proofHash} is dated ${String(proofTimestamp)}, before the trade was ` +
        `registered at ${String(tradeCreatedAt)}; re-prove it dated at or after registration`,
    );
    this.proofHash = proofHash;
    this.proofTimestamp = proofTimestamp;
    this.tradeCreatedAt = tradeCreatedAt;
  }
}

/**
 * ERC-8262 main registry, `recordSubSettlement`: an XIP-1 L7 cause holds
 * (`UNPROVABLE_CAUSE`), so no leg records. Submit no further leg's value; call
 * `markBlocked` (XIP-1 L8 keeper duty) and wait for the cause to lift, or abandon once
 * `canAbandon` is open.
 */
export class TradeUnprovableError extends ERC8262ContractError {
  readonly tradeId: string;
  readonly cause: number;
  constructor(tradeId: string, cause: number) {
    super(
      "TradeUnprovable",
      [tradeId, cause],
      `trade ${tradeId} cannot record legs: XIP-1 L7 cause ${String(cause)} holds`,
    );
    this.tradeId = tradeId;
    this.cause = cause;
  }
}

/**
 * ERC-8262 main registry, `abandonTrade`: a transient L7 cause (2 or 3) holds
 * but does not yet open the abandon. It opens past `expiresAt` once the block
 * `markBlocked` recorded at least a day before `expiresAt` held unbroken, or
 * after a seal; check `canAbandon`.
 */
export class ClosingBlockedTransientlyError extends ERC8262ContractError {
  readonly tradeId: string;
  readonly cause: number;
  constructor(tradeId: string, cause: number) {
    super(
      "ClosingBlockedTransiently",
      [tradeId, cause],
      `trade ${tradeId}: cause ${String(cause)} may still lift, so the abandon is not open yet`,
    );
    this.tradeId = tradeId;
    this.cause = cause;
  }
}

/**
 * ERC-8262 main registry, `abandonTrade` or `markBlocked` before `expiresAt`:
 * no XIP-1 L7 cause holds (and, for the abandon, none was sealed).
 */
export class ClosingNotBlockedError extends ERC8262ContractError {
  readonly tradeId: string;
  constructor(tradeId: string) {
    super("ClosingNotBlocked", [tradeId], `trade ${tradeId}: no XIP-1 L7 cause blocks closing`);
    this.tradeId = tradeId;
  }
}

/**
 * A transaction the SDK waited for was mined but reverted (receipt `status`
 * `"reverted"`): its effect did not happen. `revert` is the registry error a
 * re-run of the call at the mined block decodes to, when it reproduces (for a
 * `markBlocked` that crossed `expiresAt`, `TradeExpiredError`). The re-run
 * reads the state after that block, so `revert` is `undefined` both when the
 * transaction ran out of gas and when a later transaction in the same block
 * changed the outcome; it never names a revert that did not happen.
 */
export class TransactionRevertedError extends Error {
  readonly functionName: string;
  readonly txHash: Hex;
  readonly revert?: ERC8262ContractError;
  constructor(functionName: string, txHash: Hex, revert?: ERC8262ContractError) {
    super(`${functionName} transaction ${txHash} reverted${revert ? `: ${revert.errorName}` : ""}`);
    this.name = this.constructor.name;
    this.functionName = functionName;
    this.txHash = txHash;
    this.revert = revert;
  }
}

/**
 * The call exists only on an ERC-8262 main registry (`abandonTrade`,
 * `markBlocked`), and this registry returns the nine-field `Settlement` of
 * one without it (the published testnet deployments). Refused before sending:
 * the transaction would revert without data.
 */
export class UnsupportedRegistryError extends Error {
  readonly functionName: string;
  readonly registry: string;
  constructor(functionName: string, registry: string) {
    super(
      `${functionName} requires an ERC-8262 main registry; ${registry} has no XIP-1 L7 calls (nine-field Settlement)`,
    );
    this.name = this.constructor.name;
    this.functionName = functionName;
    this.registry = registry;
  }
}

// ============================================================
// Decoder
// ============================================================

/**
 * Walk a viem error chain to find the `ContractFunctionRevertedError`,
 * decode it against the supplied ABI, and return a typed error.
 *
 * Returns `null` if the error is not a contract revert (e.g., network issue,
 * gas estimation failure with no revert data) so callers can rethrow.
 */
function decodeRaw(
  raw: Hex | undefined,
  abi: Abi,
): { errorName: string; args?: readonly unknown[] } | undefined {
  if (!raw || raw === "0x") return undefined;
  try {
    return decodeErrorResult({ abi, data: raw });
  } catch {
    return undefined;
  }
}

export function decodeContractError(err: unknown, abi: Abi): ERC8262ContractError | null {
  if (!(err instanceof BaseError)) return null;

  const revertError = err.walk((e) => e instanceof ContractFunctionRevertedError) as
    | ContractFunctionRevertedError
    | undefined;
  if (!revertError) return null;

  // viem decodes the revert only against the ABI the call was made with; an
  // error that ABI lacks (a target registry error raised by a call sent with
  // the pinned ABI, e.g. TradeUnprovable from recordSubSettlement) arrives
  // undecoded with its raw data, so decode that against the caller's `abi`.
  const data = revertError.data ?? decodeRaw(revertError.raw, abi);
  if (!data) {
    return new ERC8262ContractError("UnknownRevert", [], revertError.shortMessage);
  }

  const errorName = data.errorName;
  const args = (data.args ?? []) as readonly unknown[];

  switch (errorName) {
    case "SubmitterMismatch":
      return new SubmitterMismatchError();
    case "ProofAlreadyUsed":
      return new ProofAlreadyUsedError(args[0] as string);
    case "NonCanonicalProof":
      return new NonCanonicalProofError(args[0] as bigint);
    case "ProofTimestampStale":
      return new ProofTimestampStaleError(args[0] as bigint, args[1] as bigint);
    case "ProofTimestampInFuture":
      return new ProofTimestampInFutureError(args[0] as bigint, args[1] as bigint);
    case "ProofTimestampNotMonotonic":
      return new ProofTimestampNotMonotonicError(args[0] as bigint, args[1] as bigint);
    case "TimeWindowTooSmall":
      return new TimeWindowTooSmallError(args[0] as bigint, args[1] as bigint);
    case "TimeWindowTooLarge":
      return new TimeWindowTooLargeError(args[0] as bigint, args[1] as bigint);
    case "EmptyBatch":
      return new EmptyBatchError();
    case "BatchTooLarge":
      return new BatchTooLargeError();
    case "BatchLengthMismatch":
      return new BatchLengthMismatchError();
    case "SignedSignalsRequired":
      return new SignedSignalsRequiredError(Number(args[0]), Number(args[1]));
    case "InvalidSignerPubkeyHash":
      return new InvalidSignerPubkeyHashError(args[0] as string);
    case "InsufficientSigners":
      return new InsufficientSignersError(Number(args[0]), Number(args[1]));
    case "BelowJurisdictionMinProviders":
      return new BelowJurisdictionMinProvidersError(
        Number(args[0]),
        Number(args[1]),
        Number(args[2]),
      );
    case "MultiProviderRequired":
      return new MultiProviderRequiredError(Number(args[0]), Number(args[1]), Number(args[2]));
    case "InvalidProviderSetHash":
      return new InvalidProviderSetHashError(args[0] as string, args[1] as string);
    case "SignerProviderNotInConfig":
      return new SignerProviderNotInConfigError(args[0] as bigint, args[1] as string);
    case "ProviderSetPermanentlyRevoked":
      return new ProviderSetPermanentlyRevokedError(args[0] as string, args[1] as string);
    case "DuplicateSigner":
      return new DuplicateSignerError(args[0] as string);
    case "InvalidThresholdM":
      return new InvalidThresholdMError(Number(args[0]));
    case "InvalidPublicInputLength":
      return new InvalidPublicInputLengthError(
        Number(args[0]),
        args[1] as bigint,
        args[2] as bigint,
      );
    case "UnalignedPublicInputs":
      return new UnalignedPublicInputsError(args[0] as bigint);
    case "NonCanonicalPublicInput":
      return new NonCanonicalPublicInputError(args[0] as bigint);
    case "SettlementRootMismatch":
      return new SettlementRootMismatchError(args[0] as string, args[1] as string);
    case "VersionRevoked":
      return new VersionRevokedError(Number(args[0]), args[1] as bigint);
    case "VerifierAddressRevoked":
      return new VerifierAddressRevokedError(Number(args[0]), args[1] as Address);
    case "TimelockNotElapsed":
      return new TimelockNotElapsedError(Number(args[0]), args[1] as bigint);
    case "TradeAlreadyExists":
      return new TradeAlreadyExistsError(args[0] as string);
    case "TradeNotFound":
      return new TradeNotFoundError(args[0] as string);
    case "AttestationNotFound":
      return new AttestationNotFoundError(args[0] as string);
    case "TradeUnprovable":
      return new TradeUnprovableError(args[0] as string, Number(args[1]));
    case "ClosingBlockedTransiently":
      return new ClosingBlockedTransientlyError(args[0] as string, Number(args[1]));
    case "ClosingNotBlocked":
      return new ClosingNotBlockedError(args[0] as string);
    case "PatternProofPredatesTrade":
      return new PatternProofPredatesTradeError(
        args[0] as string,
        args[1] as bigint,
        args[2] as bigint,
      );
    default:
      return new ERC8262ContractError(errorName, args, `Contract reverted: ${errorName}`);
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  void abi;
}

/**
 * Run an async contract call and rethrow contract reverts as typed errors.
 */
export async function withDecodedErrors<T>(abi: Abi, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const decoded = decodeContractError(err, abi);
    if (decoded) throw decoded;
    throw err;
  }
}
