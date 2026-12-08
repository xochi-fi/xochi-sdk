/**
 * XIP-2's gas and time constants vs the ERC-8262 checkout they come from.
 *
 * `DEFAULT_OVERHEAD_GAS.submitCompliance` / `submitPattern` must equal what
 * ERC-8262's `.gas-snapshot` gives with the formula in `src/settlement-gas.ts`;
 * when the snapshot moves (the Oracle size refactor, ERC-8262 #38) this fails
 * until the table is regenerated. `MAX_DIFFUSION_WINDOW` must equal the
 * registry's `TRADE_TTL` minus the Oracle's `MAX_PROOF_AGE`.
 *
 * Needs a sibling ERC-8262 checkout (or ERC_8262_PATH); skipped otherwise
 * locally, fails under CI.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_OVERHEAD_GAS } from "../src/settlement-gas.js";
import { MAX_DIFFUSION_WINDOW } from "../src/execution-orchestrator.js";

const TEST_DIR = new URL(".", import.meta.url).pathname;
const ERC_8262 = process.env.ERC_8262_PATH ?? resolve(TEST_DIR, "../../../../ERC-8262");
const SNAPSHOT = resolve(ERC_8262, ".gas-snapshot");

const INTRINSIC_GAS = 21_000n;
const CALLDATA_GAS_PER_BYTE = 16n;

function snapshotGas(snapshot: string, test: string): bigint {
  const match = new RegExp(`^GasBenchmarkTest:${test}\\(\\) \\(gas: (\\d+)\\)$`, "m").exec(
    snapshot,
  );
  expect(match, `${test} missing from ${SNAPSHOT}`).not.toBeNull();
  return BigInt((match as RegExpExecArray)[1]);
}

/** Execution gas + intrinsic + calldata, rounded up to the next 1,000. */
function transactionGas(execution: bigint, calldataBytes: bigint): bigint {
  const total = execution + INTRINSIC_GAS + calldataBytes * CALLDATA_GAS_PER_BYTE;
  return ((total + 999n) / 1_000n) * 1_000n;
}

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

describe.skipIf(!process.env.CI && !existsSync(SNAPSHOT))("XIP-2 constants vs ERC-8262", () => {
  it.each([
    ["submitCompliance", "test_gas_submitCompliance_COMPLIANCE", 9_060n],
    ["submitPattern", "test_gas_submitCompliance_PATTERN", 9_124n],
  ] as const)("%s matches %s", (field, test, calldataBytes) => {
    expect(existsSync(SNAPSHOT), `missing ${SNAPSHOT}`).toBe(true);
    const measured = transactionGas(
      snapshotGas(readFileSync(SNAPSHOT, "utf8"), test),
      calldataBytes,
    );
    expect(
      DEFAULT_OVERHEAD_GAS[field],
      `DEFAULT_OVERHEAD_GAS.${field} vs the snapshot: regenerate (src/settlement-gas.ts)`,
    ).toBe(measured);
  });

  it("MAX_DIFFUSION_WINDOW = SettlementRegistry TRADE_TTL - Oracle MAX_PROOF_AGE", () => {
    expect(MAX_DIFFUSION_WINDOW).toBe(
      solidityDuration("SettlementRegistry.sol", "TRADE_TTL") -
        solidityDuration("ERC8262Oracle.sol", "MAX_PROOF_AGE"),
    );
  });
});
