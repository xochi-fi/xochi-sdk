/**
 * BatchProver -- XIP-1 sequential proof generation for split trades.
 *
 * Generates compliance proofs for all sub-trades in a SplitPlan.
 * Proofs are generated sequentially because the Barretenberg backend
 * is not concurrency-safe.
 */

import type { Hex } from "viem";
import { PROOF_TYPES } from "./constants.js";
import type { ERC8262Prover } from "./prover.js";
import type { ProofResult } from "./types.js";
import type { ComplianceInput } from "./inputs/compliance.js";
import type { RiskScoreInput } from "./inputs/risk-score.js";
import type { SplitPlan, SplitConfig } from "./split.js";
import type { ExecutionPlan } from "./execution-orchestrator.js";
import { proveLeg } from "./leg-proof.js";
import { DEFAULT_MAX_PROOF_AGE } from "./recency.js";

export interface BatchProveResult {
  tradeId: Hex;
  proofs: Array<{
    index: number;
    amount: bigint;
    proofResult: ProofResult;
  }>;
}

export async function proveBatch(
  prover: ERC8262Prover,
  plan: SplitPlan,
  baseInput: ComplianceInput | RiskScoreInput,
): Promise<BatchProveResult> {
  const proofs: BatchProveResult["proofs"] = [];

  for (const subTrade of plan.subTrades) {
    let proofResult: ProofResult;

    if ("type" in baseInput) {
      // RiskScoreInput has a `type` discriminant ("threshold" | "range")
      proofResult = await prover.proveRiskScore(baseInput);
    } else {
      proofResult = await prover.proveCompliance(baseInput);
    }

    proofs.push({
      index: subTrade.index,
      amount: subTrade.amount,
      proofResult,
    });
  }

  return {
    tradeId: plan.tradeId,
    proofs,
  };
}

/**
 * Generate every leg's COMPLIANCE (0x01) proof of an ExecutionPlan (XIP-2) up
 * front, sequentially, from the same `baseInput`.
 *
 * Only for `diffusionWindow == 0`: the Oracle refuses a proof older than
 * `MAX_PROOF_AGE` (1 hour) and requires non-decreasing proof timestamps per
 * subject and jurisdiction, so a diffused plan proves each leg with `proveLeg`
 * just before submitting it. Only for a plan whose `legProofType` is 0x01: US,
 * SG and UAE refuse 0x01 legs (their plans default to 0x09), and 0x07 / 0x09
 * legs carry signatures over each leg's own timestamp, so prove those with
 * `proveLeg`. A `RiskScoreInput` is refused: the registry rejects 0x02 legs.
 *
 * @throws before proving anything, on any of the above or a `baseInput` for
 *   another jurisdiction
 */
export async function provePlan(
  prover: ERC8262Prover,
  plan: ExecutionPlan,
  baseInput: ComplianceInput,
): Promise<BatchProveResult> {
  if ("type" in baseInput) {
    throw new Error(
      "provePlan proves COMPLIANCE (0x01) legs; a RiskScoreInput makes RISK_SCORE (0x02) proofs, " +
        "which recordSubSettlement rejects (NonComplianceProofType)",
    );
  }
  if (plan.config.diffusionWindow > 0) {
    throw new Error(
      `provePlan proves every leg up front, but diffusionWindow is ${String(plan.config.diffusionWindow)}s ` +
        `and the Oracle refuses proofs older than MAX_PROOF_AGE (${String(DEFAULT_MAX_PROOF_AGE)}s): ` +
        `prove each leg with proveLeg just before submitting it`,
    );
  }
  if (plan.config.legProofType !== PROOF_TYPES.COMPLIANCE) {
    throw new Error(
      `provePlan proves COMPLIANCE (0x01) legs, but the plan's legProofType is ` +
        `${String(plan.config.legProofType)} (jurisdiction ${String(plan.jurisdictionId)}): ` +
        `prove each leg with proveLeg`,
    );
  }
  const proofs: BatchProveResult["proofs"] = [];
  for (const leg of plan.subTrades) {
    proofs.push({
      index: leg.index,
      amount: leg.amount,
      // proveLeg re-checks the jurisdiction (0x01 refused in US, SG, UAE) and
      // the input's jurisdiction before proving.
      proofResult: await proveLeg(prover, plan, {
        proofType: PROOF_TYPES.COMPLIANCE,
        input: baseInput,
      }),
    });
  }
  return { tradeId: plan.tradeId, proofs };
}
