/**
 * Gas, in gas units, of the ERC-8262 calls a split trade makes besides its
 * venue settlements (XIP-2 "Gas model"). The one source of these numbers:
 * `planExecution` sizes `maxGasUnits` with them and the XIP-2 vectors are
 * computed from them.
 *
 * Each default is the measured execution gas + 21,000 intrinsic gas + 16 gas
 * per calldata byte, rounded up to the next 1,000:
 *
 * - `submitCompliance`, `submitPattern`: ERC-8262 `.gas-snapshot`,
 *   `GasBenchmarkTest:test_gas_submitCompliance_COMPLIANCE` / `_PATTERN`
 *   (real UltraHonk proofs; calldata 9,060 bytes for 0x01, 9,124 for 0x03),
 *   3,081,972 and 2,834,245 at the ERC-8262 commit CI pins. 0x07 and 0x09 are
 *   not benchmarked: `planExecution` requires `VenueConstraints.overheadGas`
 *   to budget gas for them.
 * - `registerTrade`, `recordSubSettlement`, `finalizeTradeBase`: the max column
 *   of `forge test --match-contract SettlementRegistryTest --gas-report`
 *   (calldata at most 100 bytes for the first two). `finalizeTradeBase` +
 *   2 * `finalizeTradePerLeg` covers the N = 2 maximum.
 * - `finalizeTradePerLeg`: `computeSettlementRoot` reads one slot per leg,
 *   about 455 gas per leg measured from N = 2 to 100.
 *
 * Provisional until ERC-8262 #38: its registry rules add gas per leg and at
 * finalize, and the registry figures come from a non-isolated forge gas report
 * (warm slots). Regenerate when ERC-8262 changes the Oracle or the registry:
 * in the ERC-8262 checkout run `forge snapshot --match-contract GasBenchmarkTest`
 * and the gas report above, recompute each field with the formula, and update
 * this table, the vectors in `test/execution-orchestrator.test.ts` and XIP-2's
 * overhead table together. `test/settlement-gas-drift.test.ts` fails CI when the
 * pinned ERC-8262 snapshot no longer gives these defaults.
 */

export interface OverheadGas {
  /** One leg's `ERC8262Oracle.submitCompliance` (proof type 0x01). */
  submitCompliance: bigint;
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

/** With these defaults `overhead(N) = 3,285,000 + 3,428,500 * N` for N >= 2. */
export const DEFAULT_OVERHEAD_GAS: OverheadGas = {
  submitCompliance: 3_248_000n,
  recordSubSettlement: 180_000n,
  registerTrade: 139_000n,
  submitPattern: 3_002_000n,
  finalizeTradeBase: 144_000n,
  finalizeTradePerLeg: 500n,
};

const OVERHEAD_FIELDS = Object.keys(DEFAULT_OVERHEAD_GAS) as (keyof OverheadGas)[];

export function validateOverheadGas(overhead: OverheadGas): void {
  for (const field of OVERHEAD_FIELDS) {
    const value = overhead[field];
    if (typeof value !== "bigint" || value < 0n) {
      throw new Error(`overheadGas.${field} must be a bigint >= 0, got ${String(value)}`);
    }
  }
}

/**
 * Gas of everything but the venue settlements for a plan with `legCount` legs.
 * One leg never touches the registry (it refuses `subTradeCount < 2`), so its
 * overhead is its compliance submission alone.
 */
export function tradeOverheadGas(legCount: number, overhead: OverheadGas): bigint {
  const n = BigInt(legCount);
  if (legCount === 1) {
    return overhead.submitCompliance;
  }
  return (
    overhead.registerTrade +
    overhead.submitPattern +
    overhead.finalizeTradeBase +
    n * (overhead.submitCompliance + overhead.recordSubSettlement + overhead.finalizeTradePerLeg)
  );
}
