/**
 * Gas, in gas units, of the ERC-8262 calls a split trade makes besides its
 * venue settlements: XIP-2 "Gas model" overhead defaults (xochi-fi/XIPs#9 at
 * `f3867e2`), which `planExecution` sizes `maxGasUnits` with.
 *
 * Each default is whole-transaction gas (execution, 21,000 intrinsic and
 * calldata) measured at ERC-8262 `38dd577` with cold state, rounded up to the
 * next 1,000 (per-leg finalize gas: to the next 100). Oracle calls are measured
 * with `forge test --isolate`, registry calls with `vm.cool` on the registry,
 * Oracle and router before each call:
 *
 * - `submitCompliance`: `Integration.t.sol`
 *   `test_realProof_compliance{,Signed,MultiSigned}_submitAndCheck`, real
 *   UltraHonk proofs: 3,226,480 (0x01), 3,305,058 (0x07), 3,456,705 (0x09,
 *   2 of 5 signer slots). A subject's first submission writes fresh slots, so
 *   later legs cost less.
 * - `recordSubSettlement`: 149,179, a leg after the first.
 * - `registerTrade`: 116,073.
 * - `submitPattern`: `GasBenchmarkTest:test_gas_submitCompliance_PATTERN`, 2,969,089.
 * - `finalizeTradeBase` + N * `finalizeTradePerLeg`: 113,091 at N = 2,
 *   147,721 at N = 16, 355,653 at N = 100; about 2,475 per leg, a cold read
 *   of each leg's `proofHash`.
 *
 * Provisional until ERC-8262 #38: its PR #73 measures `registerTrade` at
 * 145,074 gas and adds about 18.7k gas per leg to `finalizeTrade` (XIP-1 C7).
 * When ERC-8262 changes the Oracle or the registry, re-measure with the method
 * above and move this table, the raw measurements in
 * `test/settlement-gas-drift.test.ts`, the vectors in
 * `test/execution-orchestrator.test.ts` and XIP-2's overhead table together.
 * The drift test holds every default at or above its measurement, by less than
 * one rounding step, and fails CI when the pinned ERC-8262 checkout's gas
 * snapshot no longer matches the one these were measured beside.
 */

import { PROOF_TYPES } from "./constants.js";
import { LEG_PROOF_TYPES, type LegProofType } from "./leg-proof.js";

export interface OverheadGas {
  /** One leg's `ERC8262Oracle.submitCompliance`, by the leg's proof type. */
  submitCompliance: Record<LegProofType, bigint>;
  /** One leg's `SettlementRegistry.recordSubSettlement`. */
  recordSubSettlement: bigint;
  /** `SettlementRegistry.registerTrade`, once per split trade. */
  registerTrade: bigint;
  /** The pattern proof's (0x03) `submitCompliance`, once per split trade. */
  submitPattern: bigint;
  /** `SettlementRegistry.finalizeTrade`, fixed part. */
  finalizeTradeBase: bigint;
  /** `SettlementRegistry.finalizeTrade`, per recorded leg. */
  finalizeTradePerLeg: bigint;
}

/**
 * With these defaults `overhead(N) = 3,196,000 + 3,379,500 * N` for 0x01 legs
 * and `3,196,000 + 3,609,500 * N` for 0x09, N >= 2.
 */
export const DEFAULT_OVERHEAD_GAS: OverheadGas = {
  submitCompliance: {
    [PROOF_TYPES.COMPLIANCE]: 3_227_000n,
    [PROOF_TYPES.COMPLIANCE_SIGNED]: 3_306_000n,
    [PROOF_TYPES.COMPLIANCE_MULTI_SIGNED]: 3_457_000n,
  },
  recordSubSettlement: 150_000n,
  registerTrade: 117_000n,
  submitPattern: 2_970_000n,
  finalizeTradeBase: 109_000n,
  finalizeTradePerLeg: 2_500n,
};

const SCALAR_FIELDS = [
  "recordSubSettlement",
  "registerTrade",
  "submitPattern",
  "finalizeTradeBase",
  "finalizeTradePerLeg",
] as const;

function validateGas(name: string, value: unknown): void {
  if (typeof value !== "bigint" || value < 0n) {
    throw new Error(`overheadGas.${name} must be a bigint >= 0, got ${String(value)}`);
  }
}

export function validateOverheadGas(overhead: OverheadGas): void {
  for (const type of LEG_PROOF_TYPES) {
    validateGas(`submitCompliance[${String(type)}]`, overhead.submitCompliance?.[type]);
  }
  for (const field of SCALAR_FIELDS) {
    validateGas(field, overhead[field]);
  }
}

/**
 * Gas of everything but the venue settlements for a plan with `legCount` legs
 * of `legProofType`. One leg never touches the registry (it refuses
 * `subTradeCount < 2`), so its overhead is its compliance submission alone.
 */
export function tradeOverheadGas(
  legCount: number,
  overhead: OverheadGas,
  legProofType: LegProofType,
): bigint {
  const submitCompliance = overhead.submitCompliance[legProofType];
  if (legCount === 1) {
    return submitCompliance;
  }
  return (
    overhead.registerTrade +
    overhead.submitPattern +
    overhead.finalizeTradeBase +
    BigInt(legCount) *
      (submitCompliance + overhead.recordSubSettlement + overhead.finalizeTradePerLeg)
  );
}
