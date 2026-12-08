/**
 * `provePlan` proves every leg up front only for an undiffused plan: the Oracle
 * refuses a proof older than MAX_PROOF_AGE, so a diffused plan proves each leg
 * just before it is submitted (XIP-2 Execution flow, rule 2). No Barretenberg:
 * the prover is a stand-in that counts calls.
 */

import { describe, expect, it, vi } from "vitest";
import { provePlan } from "../src/batch-prover.js";
import { planExecution } from "../src/execution-orchestrator.js";
import { DEFAULT_GAS_ESTIMATES } from "../src/venue-router.js";
import type { ERC8262Prover } from "../src/prover.js";
import type { ComplianceInput } from "../src/inputs/compliance.js";
import type { LegInputSource } from "../src/leg-proof.js";
import type { ProofResult } from "../src/types.js";

const ETH = 10n ** 18n;
const SUBMITTER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const constraints = { trustScore: 60, gasEstimates: DEFAULT_GAS_ESTIMATES };
const source: LegInputSource = async () => ({
  proofType: 0x01,
  input: { jurisdictionId: 0 } as ComplianceInput,
});

function countingProver() {
  const proveCompliance = vi.fn(async () => ({}) as ProofResult);
  return { prover: { proveCompliance } as unknown as ERC8262Prover, proveCompliance };
}

describe("provePlan", () => {
  it("proves every leg up front when diffusionWindow is 0", async () => {
    const plan = planExecution(500n * ETH, 0, SUBMITTER, constraints, { diffusionWindow: 0 });
    const { prover, proveCompliance } = countingProver();

    const batch = await provePlan(prover, plan, source);

    expect(proveCompliance).toHaveBeenCalledTimes(5);
    expect(batch.tradeId).toBe(plan.tradeId);
    expect(batch.proofs.map((p) => p.index)).toEqual([0, 1, 2, 3, 4]);
  });

  it("refuses a diffused plan before proving any leg", async () => {
    const plan = planExecution(500n * ETH, 0, SUBMITTER, constraints, { diffusionWindow: 300 });
    const { prover, proveCompliance } = countingProver();

    await expect(provePlan(prover, plan, source)).rejects.toThrow(
      "provePlan proves every leg up front, but diffusionWindow is 300s",
    );
    expect(proveCompliance).not.toHaveBeenCalled();
  });
});
