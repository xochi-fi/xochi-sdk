/**
 * Gas, in gas units, of the ERC-8262 calls a split trade makes besides its
 * venue settlements: XIP-2 "Gas model" overhead defaults, which
 * `planExecution` sizes `maxGasUnits` with.
 *
 * Each default is whole-transaction gas (execution, 21,000 intrinsic and
 * calldata), measured at ERC-8262 main `78eab2c` (#73 `b988755` + #76) with
 * `forge test --isolate --gas-report` (every top-level call its own
 * transaction, so cold), rounded up to the next 1,000 (per-leg finalize gas:
 * to the next 100). Under `--isolate` both the gas report and
 * `vm.lastCallGas().gasTotalUsed` already include the intrinsic 21,000 and the
 * calldata cost (a probe: one cold `SSTORE` call reads 43,322; 1,000 non-zero
 * calldata bytes read exactly 12,000 more than 1,000 zero bytes), so nothing
 * is added to them:
 *
 * - `submitCompliance`: `Integration.t.sol`
 *   `test_realProof_compliance{,Signed,MultiSigned}_submitAndCheck`, real
 *   UltraHonk proofs: 3,230,404 (0x01), 3,309,014 (0x07), 3,460,671 (0x09,
 *   2 of 5 signer slots). A subject's first submission writes fresh slots, so
 *   later legs cost less.
 * - `submitPattern`: `GasBenchmarkTest:test_gas_submitCompliance_PATTERN`, 2,972,966.
 * - `registerTrade`: 145,251 with an all-non-zero `tradeRef` (a keccak or random
 *   reference; a zero byte of calldata costs 12 less, so a short ASCII one
 *   such as `bytes32("t1")` measures 144,891). Default 146,000 (owner
 *   decision 2026-12-14).
 * - `recordSubSettlement`: the highest mean per leg over 2 <= N <= 16,
 *   185,214 at N = 3, as the overhead budgets the whole trade. Leg 1 costs
 *   157,252; leg 2 of a trade of 3 or more legs 214,864 (it scans leg 1 and
 *   writes the registry's revocation-epoch cache, #76); leg 2 of a two-leg
 *   trade 188,156; every later leg 183,526. A single leg's transaction can
 *   therefore exceed the default. Not budgeted: an Oracle invalidation or
 *   router version revocation anywhere during the trade makes the next record
 *   rescan every recorded leg once (leg 16 after one: 350,748).
 * - `finalizeTradeBase` + N * `finalizeTradePerLeg`: 120,675, 131,934,
 *   154,451, 188,227 and 278,274 at N = 2, 3, 5, 8, 16 (16 is the registry's
 *   `MAX_SUB_TRADES`); about 11,260 per leg, each leg's revocation re-check.
 *   Calldata carries the trade id, so a zero byte in it reads 12 less.
 *
 * The registry figures come from a scratch `SettlementRegistryTest` subclass
 * (register, then N legs via `_submitComplianceForAlice`, then
 * `_submitPatternBoundTo` and `finalizeTrade`), one test per N, each run alone
 * with `--isolate --gas-report`; the Oracle figures from `--match-test` on the
 * tests named above. Not in the overhead: `markBlocked` (101,601 on a two-leg
 * trade, cause 3) and `abandonTrade` (58,324, cause 1, two legs), which only a
 * blocked trade sends.
 *
 * They are XIP-2's table at xochi-fi/XIPs#10 `2f2ec62`. They supersede the
 * ERC-8262 `38dd577` table (XIPs#9 at `f3867e2`), which
 * predates #73 and #76: those raise `recordSubSettlement` by about 36k per
 * leg on average and finalize by about 8.8k per leg, cap N at 16, and add
 * about 3.9k per `submitCompliance`.
 *
 * When ERC-8262 changes the Oracle or the registry, re-measure with the method
 * above and move this table, the raw measurements in
 * `test/settlement-gas-drift.test.ts`, the vectors in
 * `test/execution-orchestrator.test.ts` and XIP-2's overhead table together.
 * The drift test holds every default at or above its measurement, by less than
 * one rounding step, and fails CI when the target ERC-8262 checkout's gas
 * snapshot no longer matches the one these were measured beside.
 */

import { PROOF_TYPES } from "./constants.js";
import { LEG_PROOF_TYPES, type LegProofType } from "./leg-proof.js";

export interface OverheadGas {
  /** One leg's `ERC8262Oracle.submitCompliance`, by the leg's proof type. */
  submitCompliance: Record<LegProofType, bigint>;
  /** One leg's `SettlementRegistry.recordSubSettlement`: the highest mean per leg of a trade. */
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
 * With these defaults `overhead(N) = 3,218,000 + 3,428,300 * N` for 0x01 legs,
 * `+ 3,507,300 * N` for 0x07 and `+ 3,658,300 * N` for 0x09, 2 <= N <= 16.
 */
export const DEFAULT_OVERHEAD_GAS: OverheadGas = {
  submitCompliance: {
    [PROOF_TYPES.COMPLIANCE]: 3_231_000n,
    [PROOF_TYPES.COMPLIANCE_SIGNED]: 3_310_000n,
    [PROOF_TYPES.COMPLIANCE_MULTI_SIGNED]: 3_461_000n,
  },
  recordSubSettlement: 186_000n,
  registerTrade: 146_000n,
  submitPattern: 2_973_000n,
  finalizeTradeBase: 99_000n,
  finalizeTradePerLeg: 11_300n,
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
