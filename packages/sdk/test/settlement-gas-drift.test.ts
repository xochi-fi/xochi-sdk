/**
 * XIP-2's gas and time constants vs their measurements and the ERC-8262
 * checkout they come from.
 *
 * `DEFAULT_OVERHEAD_GAS` budgets a hard gas cap, so a default below what the
 * call costs lets a plan through that the cap cannot pay for. Every one of its
 * six fields (`submitCompliance` for each leg proof type) is therefore held
 * one-sided against the raw measurement it was rounded from: never below it,
 * and above it by less than one rounding step (1,000 gas; finalize: 1,000 plus
 * 100 per leg, as the base and per-leg parts are rounded separately). A larger
 * gap means the default no longer comes from the measurement.
 *
 * The measurements are XIP-2's (xochi-fi/XIPs#9 at f3867e2: whole-transaction
 * gas, `forge test --isolate` and `vm.cool`, ERC-8262 38dd577), which ERC-8262
 * does not commit. Their anchor in the pinned ERC-8262 checkout is the
 * `.gas-snapshot` taken at the same source: when ERC-8262 changes the Oracle
 * or the registry those entries move, this fails, and the defaults, the
 * measurements here and XIP-2's table are re-measured together
 * (`src/settlement-gas.ts`). `MAX_DIFFUSION_WINDOW` must equal the registry's
 * `TRADE_TTL` minus the Oracle's `MAX_PROOF_AGE`.
 *
 * The checkout part needs a sibling ERC-8262 checkout (or ERC_8262_PATH);
 * skipped otherwise locally, fails under CI.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_OVERHEAD_GAS } from "../src/settlement-gas.js";
import { MAX_DIFFUSION_WINDOW } from "../src/execution-orchestrator.js";

const TEST_DIR = new URL(".", import.meta.url).pathname;
const ERC_8262 = process.env.ERC_8262_PATH ?? resolve(TEST_DIR, "../../../../ERC-8262");
const SNAPSHOT = resolve(ERC_8262, ".gas-snapshot");

/** Rounding step of every default; finalize's per-leg part rounds to 100. */
const STEP = 1_000n;
const PER_LEG_STEP = 100n;

/** XIP-2 overhead table, "Source" column: whole-transaction gas at ERC-8262 38dd577. */
const MEASURED = {
  submitCompliance: { 1: 3_226_480n, 7: 3_305_058n, 9: 3_456_705n },
  recordSubSettlement: 149_179n,
  registerTrade: 116_073n,
  submitPattern: 2_969_089n,
  /** `finalizeTrade` at N legs. */
  finalizeTrade: [
    [2, 113_091n],
    [16, 147_721n],
    [100, 355_653n],
  ],
} as const;

/**
 * ERC-8262 `.gas-snapshot` at 38dd577 (identical at the CI pin b44215b: same
 * `src/`, `test/` and snapshot), one entry exercising each measured call.
 */
const SNAPSHOT_AT_MEASUREMENT: Record<string, bigint> = {
  "IntegrationTest:test_realProof_compliance_submitAndCheck": 3_114_161n,
  "IntegrationTest:test_realProof_complianceSigned_submitAndCheck": 3_183_874n,
  "IntegrationTest:test_realProof_complianceMultiSigned_submitAndCheck": 3_321_019n,
  "GasBenchmarkTest:test_gas_submitCompliance_PATTERN": 2_834_245n,
  "SettlementRegistryTest:test_registerTrade_emitsEvent": 107_431n,
  "SettlementRegistryTest:test_recordSubSettlement_emitsEvent": 884_229n,
  "SettlementRegistryTest:test_finalizeTrade_succeeds": 1_698_554n,
};

function expectCovers(name: string, value: bigint, measured: bigint, step: bigint): void {
  expect(
    value >= measured,
    `${name} ${String(value)} is below its measurement ${String(measured)}`,
  ).toBe(true);
  expect(
    value - measured < step,
    `${name} ${String(value)} exceeds its measurement ${String(measured)} by a rounding step or more`,
  ).toBe(true);
}

describe("DEFAULT_OVERHEAD_GAS vs XIP-2's measurements", () => {
  it.each([1, 7, 9] as const)("submitCompliance[0x0%i]", (type) => {
    expectCovers(
      `submitCompliance[${String(type)}]`,
      DEFAULT_OVERHEAD_GAS.submitCompliance[type],
      MEASURED.submitCompliance[type],
      STEP,
    );
  });

  it.each(["recordSubSettlement", "registerTrade", "submitPattern"] as const)("%s", (field) => {
    expectCovers(field, DEFAULT_OVERHEAD_GAS[field], MEASURED[field], STEP);
  });

  it.each(MEASURED.finalizeTrade)(
    "finalizeTradeBase + %i * finalizeTradePerLeg",
    (legs, measured) => {
      const n = BigInt(legs);
      expectCovers(
        `finalizeTrade at N = ${String(legs)}`,
        DEFAULT_OVERHEAD_GAS.finalizeTradeBase + n * DEFAULT_OVERHEAD_GAS.finalizeTradePerLeg,
        measured,
        STEP + n * PER_LEG_STEP,
      );
    },
  );
});

describe.skipIf(!process.env.CI && !existsSync(SNAPSHOT))("XIP-2 constants vs ERC-8262", () => {
  it.each(Object.entries(SNAPSHOT_AT_MEASUREMENT))(
    "%s is still the snapshot the defaults were measured beside",
    (test, recorded) => {
      expect(existsSync(SNAPSHOT), `missing ${SNAPSHOT}`).toBe(true);
      const match = new RegExp(`^${test}\\(\\) \\(gas: (\\d+)\\)$`, "m").exec(
        readFileSync(SNAPSHOT, "utf8"),
      );
      expect(match, `${test} missing from ${SNAPSHOT}`).not.toBeNull();
      expect(
        BigInt((match as RegExpExecArray)[1]),
        `${test} moved: re-measure DEFAULT_OVERHEAD_GAS (src/settlement-gas.ts) and XIP-2's table`,
      ).toBe(recorded);
    },
  );

  it("MAX_DIFFUSION_WINDOW = SettlementRegistry TRADE_TTL - Oracle MAX_PROOF_AGE", () => {
    expect(MAX_DIFFUSION_WINDOW).toBe(
      solidityDuration("SettlementRegistry.sol", "TRADE_TTL") -
        solidityDuration("ERC8262Oracle.sol", "MAX_PROOF_AGE"),
    );
  });
});

const SOLIDITY_UNITS: Record<string, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3_600,
  days: 86_400,
};

function solidityDuration(file: string, name: string): number {
  const source = readFileSync(resolve(ERC_8262, "src", file), "utf8");
  const match = new RegExp(`\\b${name} = (\\d+) (seconds|minutes|hours|days);`).exec(source);
  expect(match, `${name} missing from src/${file}`).not.toBeNull();
  const [, amount, unit] = match as RegExpExecArray;
  return Number(amount) * SOLIDITY_UNITS[unit];
}
