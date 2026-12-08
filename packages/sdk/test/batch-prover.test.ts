/**
 * `provePlan` proves every leg up front only for an undiffused plan of 0x01
 * legs: the Oracle refuses a proof older than MAX_PROOF_AGE (XIP-2 Execution
 * flow, rule 2) and refuses 0x01 in US, SG and UAE. No Barretenberg: the
 * prover is a stand-in that counts calls.
 */

import { describe, expect, it, vi } from "vitest";
import { provePlan } from "../src/batch-prover.js";
import { planExecution, type ExecutionPlan } from "../src/execution-orchestrator.js";
import { MultiProviderRequiredError } from "../src/errors.js";
import { DEFAULT_GAS_ESTIMATES } from "../src/venue-router.js";
import type { ERC8262Prover } from "../src/prover.js";
import type { ComplianceInput } from "../src/inputs/compliance.js";
import type { ProofResult } from "../src/types.js";

const ETH = 10n ** 18n;
const SUBMITTER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const REGISTRY = "0x04B9DA745E522fA9c763215b591C8bF3380c3Ab5" as const;
const constraints = { trustScore: 60, gasEstimates: DEFAULT_GAS_ESTIMATES };
const euInput = { jurisdictionId: 0 } as ComplianceInput;

function countingProver() {
  const proveCompliance = vi.fn(async () => ({}) as ProofResult);
  const proveRiskScore = vi.fn(async () => ({}) as ProofResult);
  return {
    prover: { proveCompliance, proveRiskScore } as unknown as ERC8262Prover,
    proveCompliance,
    proveRiskScore,
  };
}

function planFor(jurisdictionId: 0 | 1, diffusionWindow: number): ExecutionPlan {
  return planExecution(500n * ETH, jurisdictionId, SUBMITTER, constraints, {
    diffusionWindow,
    settlementRegistry: REGISTRY,
  });
}

describe("provePlan", () => {
  it("proves every leg up front when diffusionWindow is 0", async () => {
    const plan = planFor(0, 0);
    const { prover, proveCompliance } = countingProver();

    const batch = await provePlan(prover, plan, euInput);

    expect(proveCompliance).toHaveBeenCalledTimes(5);
    expect(batch.tradeId).toBe(plan.tradeId);
    expect(batch.proofs.map((p) => p.index)).toEqual([0, 1, 2, 3, 4]);
  });

  it("refuses a diffused plan before proving any leg", async () => {
    const { prover, proveCompliance } = countingProver();
    await expect(provePlan(prover, planFor(0, 300), euInput)).rejects.toThrow(
      "provePlan proves every leg up front, but diffusionWindow is 300s",
    );
    expect(proveCompliance).not.toHaveBeenCalled();
  });

  it("refuses a US plan (0x09 legs) before proving any leg", async () => {
    const { prover, proveCompliance } = countingProver();
    await expect(
      provePlan(prover, planFor(1, 0), { jurisdictionId: 1 } as ComplianceInput),
    ).rejects.toThrow("provePlan proves COMPLIANCE (0x01) legs, but the plan's legProofType is 9");
    expect(proveCompliance).not.toHaveBeenCalled();
  });

  it("never proves 0x01 in US, even for a plan rewritten to 0x01 legs", async () => {
    const usPlan = planFor(1, 0);
    const edited: ExecutionPlan = {
      ...usPlan,
      config: { ...usPlan.config, legProofType: 0x01, legSigners: undefined },
    };
    const { prover, proveCompliance } = countingProver();
    await expect(
      provePlan(prover, edited, { jurisdictionId: 1 } as ComplianceInput),
    ).rejects.toThrow(MultiProviderRequiredError);
    expect(proveCompliance).not.toHaveBeenCalled();
  });

  it("refuses a RiskScoreInput (0x02 legs the registry rejects) before proving", async () => {
    const { prover, proveCompliance, proveRiskScore } = countingProver();
    const riskScore = { type: "threshold" } as unknown as ComplianceInput;
    await expect(provePlan(prover, planFor(0, 0), riskScore)).rejects.toThrow(
      "a RiskScoreInput makes RISK_SCORE (0x02) proofs",
    );
    expect(proveCompliance).not.toHaveBeenCalled();
    expect(proveRiskScore).not.toHaveBeenCalled();
  });

  it("refuses a base input for another jurisdiction before proving", async () => {
    const { prover, proveCompliance } = countingProver();
    await expect(
      provePlan(prover, planFor(0, 0), { jurisdictionId: 2 } as ComplianceInput),
    ).rejects.toThrow("Leg input is for jurisdiction 2, the plan's is 0");
    expect(proveCompliance).not.toHaveBeenCalled();
  });
});
