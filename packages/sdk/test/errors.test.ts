/**
 * Typed contract error decoder tests.
 *
 * Constructs viem `BaseError`s wrapping `ContractFunctionRevertedError`s
 * to verify the decoder maps Solidity revert names to typed JS classes.
 */

import { describe, it, expect } from "vitest";
import { BaseError, ContractFunctionRevertedError } from "viem";
import {
  decodeContractError,
  ERC8262ContractError,
  SubmitterMismatchError,
  ProofAlreadyUsedError,
  NonCanonicalProofError,
  NonCanonicalPublicInputError,
  ProofTimestampStaleError,
  ProofTimestampInFutureError,
  ProofTimestampNotMonotonicError,
  TimeWindowTooLargeError,
  BatchTooLargeError,
  EmptyBatchError,
  VersionRevokedError,
  VerifierAddressRevokedError,
  TradeNotFoundError,
  SignedSignalsRequiredError,
  InvalidSignerPubkeyHashError,
  PatternProofPredatesTradeError,
  MultiProviderRequiredError,
  InvalidProviderSetHashError,
  SignerProviderNotInConfigError,
  ProviderSetPermanentlyRevokedError,
} from "../src/errors.js";
import { ORACLE_ABI, VERIFIER_ABI } from "../src/abis.js";
import { SETTLEMENT_REGISTRY_ABI } from "../src/settlement-registry.js";

function makeRevert(errorName: string, args: unknown[]) {
  // Build the same shape viem produces when it walks a revert.
  const inner = new ContractFunctionRevertedError({
    abi: [],
    functionName: "test",
    message: `${errorName} reverted`,
  });
  // viem populates `.data` from ABI-decoded revert data; do it manually here.
  Object.assign(inner, { data: { errorName, args } });
  return new BaseError(inner.shortMessage, { cause: inner });
}

describe("decodeContractError", () => {
  it("returns null for non-BaseError input", () => {
    expect(decodeContractError(new Error("plain"), ORACLE_ABI)).toBeNull();
    expect(decodeContractError("string", ORACLE_ABI)).toBeNull();
  });

  it("decodes SubmitterMismatch", () => {
    const err = decodeContractError(makeRevert("SubmitterMismatch", []), ORACLE_ABI);
    expect(err).toBeInstanceOf(SubmitterMismatchError);
    expect(err).toBeInstanceOf(ERC8262ContractError);
    expect(err?.errorName).toBe("SubmitterMismatch");
    expect(err?.message).toMatch(/anti-frontrun/);
  });

  it("decodes ProofAlreadyUsed with proofHash arg", () => {
    const hash = "0xabc";
    const err = decodeContractError(makeRevert("ProofAlreadyUsed", [hash]), ORACLE_ABI);
    expect(err).toBeInstanceOf(ProofAlreadyUsedError);
    expect((err as ProofAlreadyUsedError).proofHash).toBe(hash);
  });

  it("decodes NonCanonicalProof with the offending word index", () => {
    const err = decodeContractError(makeRevert("NonCanonicalProof", [3n]), ORACLE_ABI);
    expect(err).toBeInstanceOf(NonCanonicalProofError);
    expect((err as NonCanonicalProofError).wordIndex).toBe(3n);
    expect(err?.message).toMatch(/Proof word 3 is not a canonical field element/);
  });

  it("decodes NonCanonicalPublicInput from the Oracle and the Verifier", () => {
    for (const abi of [ORACLE_ABI, VERIFIER_ABI]) {
      const err = decodeContractError(makeRevert("NonCanonicalPublicInput", [5n]), abi);
      expect(err).toBeInstanceOf(NonCanonicalPublicInputError);
      expect((err as NonCanonicalPublicInputError).inputIndex).toBe(5n);
    }
  });

  it("decodes ProofTimestampStale with bigint args", () => {
    const err = decodeContractError(
      makeRevert("ProofTimestampStale", [1700000000n, 1700003700n]),
      ORACLE_ABI,
    );
    expect(err).toBeInstanceOf(ProofTimestampStaleError);
    expect((err as ProofTimestampStaleError).proofTimestamp).toBe(1700000000n);
    expect((err as ProofTimestampStaleError).blockTimestamp).toBe(1700003700n);
  });

  it("decodes ProofTimestampNotMonotonic as a re-prove signal", () => {
    const err = decodeContractError(
      makeRevert("ProofTimestampNotMonotonic", [1699999940n, 1700000000n]),
      ORACLE_ABI,
    );
    expect(err).toBeInstanceOf(ProofTimestampNotMonotonicError);
    expect((err as ProofTimestampNotMonotonicError).proofTimestamp).toBe(1699999940n);
    expect((err as ProofTimestampNotMonotonicError).lastTimestamp).toBe(1700000000n);
    expect(err?.message).toMatch(/re-prove/);
  });

  it("decodes ProofTimestampInFuture", () => {
    const err = decodeContractError(
      makeRevert("ProofTimestampInFuture", [1700000001n, 1700000000n]),
      ORACLE_ABI,
    );
    expect(err).toBeInstanceOf(ProofTimestampInFutureError);
    expect((err as ProofTimestampInFutureError).blockTimestamp).toBe(1700000000n);
  });

  it("decodes TimeWindowTooLarge with the window and maximum", () => {
    const err = decodeContractError(
      makeRevert("TimeWindowTooLarge", [7776001n, 7776000n]),
      ORACLE_ABI,
    );
    expect(err).toBeInstanceOf(TimeWindowTooLargeError);
    expect((err as TimeWindowTooLargeError).timeWindow).toBe(7776001n);
    expect((err as TimeWindowTooLargeError).maximum).toBe(7776000n);
  });

  it("decodes BatchTooLarge and EmptyBatch (no args)", () => {
    expect(decodeContractError(makeRevert("BatchTooLarge", []), ORACLE_ABI)).toBeInstanceOf(
      BatchTooLargeError,
    );
    expect(decodeContractError(makeRevert("EmptyBatch", []), ORACLE_ABI)).toBeInstanceOf(
      EmptyBatchError,
    );
  });

  it("decodes verifier VerifierAddressRevoked", () => {
    const verifier = "0x00000000000000000000000000000000000000aA";
    const err = decodeContractError(
      makeRevert("VerifierAddressRevoked", [1, verifier]),
      VERIFIER_ABI,
    );
    expect(err).toBeInstanceOf(VerifierAddressRevokedError);
    expect((err as VerifierAddressRevokedError).proofType).toBe(1);
    expect((err as VerifierAddressRevokedError).verifier.toLowerCase()).toBe(
      verifier.toLowerCase(),
    );
  });

  it("decodes verifier VersionRevoked", () => {
    const err = decodeContractError(makeRevert("VersionRevoked", [1, 5n]), VERIFIER_ABI);
    expect(err).toBeInstanceOf(VersionRevokedError);
    expect((err as VersionRevokedError).proofType).toBe(1);
    expect((err as VersionRevokedError).version).toBe(5n);
  });

  it("decodes registry TradeNotFound", () => {
    const tradeId = "0x1234";
    const err = decodeContractError(
      makeRevert("TradeNotFound", [tradeId]),
      SETTLEMENT_REGISTRY_ABI,
    );
    expect(err).toBeInstanceOf(TradeNotFoundError);
    expect((err as TradeNotFoundError).tradeId).toBe(tradeId);
  });

  it("decodes registry PatternProofPredatesTrade with the proof time and trade creation", () => {
    const proofHash = "0xabcd";
    const err = decodeContractError(
      makeRevert("PatternProofPredatesTrade", [proofHash, 1699999999n, 1700000000n]),
      SETTLEMENT_REGISTRY_ABI,
    );
    expect(err).toBeInstanceOf(PatternProofPredatesTradeError);
    expect(err?.errorName).toBe("PatternProofPredatesTrade");
    expect((err as PatternProofPredatesTradeError).proofHash).toBe(proofHash);
    expect((err as PatternProofPredatesTradeError).proofTimestamp).toBe(1699999999n);
    expect((err as PatternProofPredatesTradeError).tradeCreatedAt).toBe(1700000000n);
    expect(err?.message).toMatch(/re-prove/);
  });

  it("decodes SignedSignalsRequired with jurisdiction + proofType args", () => {
    const err = decodeContractError(makeRevert("SignedSignalsRequired", [1, 1]), ORACLE_ABI);
    expect(err).toBeInstanceOf(SignedSignalsRequiredError);
    expect((err as SignedSignalsRequiredError).jurisdictionId).toBe(1);
    expect((err as SignedSignalsRequiredError).proofType).toBe(1);
    expect(err?.message).toMatch(/signed-variant/);
  });

  it("decodes InvalidSignerPubkeyHash with hash arg", () => {
    const hash = "0xdeadbeef";
    const err = decodeContractError(makeRevert("InvalidSignerPubkeyHash", [hash]), ORACLE_ABI);
    expect(err).toBeInstanceOf(InvalidSignerPubkeyHashError);
    expect((err as InvalidSignerPubkeyHashError).signerPubkeyHash).toBe(hash);
  });

  it("decodes the v2 MultiProviderRequired with jurisdiction, proof type and floor", () => {
    const err = decodeContractError(makeRevert("MultiProviderRequired", [1, 7, 2]), ORACLE_ABI);
    expect(err).toBeInstanceOf(MultiProviderRequiredError);
    const typed = err as MultiProviderRequiredError;
    expect([typed.jurisdictionId, typed.proofType, typed.floor]).toEqual([1, 7, 2]);
    expect(err?.message).toMatch(/needs at least 2 providers.*COMPLIANCE_MULTI_SIGNED/);
  });

  it("decodes the v2 provider-set errors with their config and set hashes", () => {
    const config = `0x${"18".repeat(32)}`;
    const set = `0x${"1e".repeat(32)}`;
    const invalid = decodeContractError(
      makeRevert("InvalidProviderSetHash", [config, set]),
      ORACLE_ABI,
    );
    expect(invalid).toBeInstanceOf(InvalidProviderSetHashError);
    expect((invalid as InvalidProviderSetHashError).providerSetHash).toBe(set);
    expect((invalid as InvalidProviderSetHashError).configHash).toBe(config);

    const revoked = decodeContractError(
      makeRevert("ProviderSetPermanentlyRevoked", [config, set]),
      ORACLE_ABI,
    );
    expect(revoked).toBeInstanceOf(ProviderSetPermanentlyRevokedError);
    expect((revoked as ProviderSetPermanentlyRevokedError).providerSetHash).toBe(set);

    const notInConfig = decodeContractError(
      makeRevert("SignerProviderNotInConfig", [4n, config]),
      ORACLE_ABI,
    );
    expect(notInConfig).toBeInstanceOf(SignerProviderNotInConfigError);
    expect((notInConfig as SignerProviderNotInConfigError).providerId).toBe(4n);
    expect((notInConfig as SignerProviderNotInConfigError).configHash).toBe(config);
  });

  it("carries every v2 error in the Oracle ABI, so viem can decode it", () => {
    const names = new Set<string>(
      ORACLE_ABI.filter((item) => item.type === "error").map((e) => e.name),
    );
    for (const name of [
      "MultiProviderRequired",
      "InvalidProviderSetHash",
      "SignerProviderNotInConfig",
      "ProviderSetPermanentlyRevoked",
    ]) {
      expect(names.has(name), name).toBe(true);
    }
  });

  it("falls back to base ERC8262ContractError for unrecognized error names", () => {
    const err = decodeContractError(makeRevert("SomeUnknownError", [42]), ORACLE_ABI);
    expect(err).toBeInstanceOf(ERC8262ContractError);
    expect(err?.errorName).toBe("SomeUnknownError");
    expect(err?.args).toEqual([42]);
  });
});
