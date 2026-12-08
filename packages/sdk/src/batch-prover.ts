/**
 * BatchProver -- XIP-1 sequential proof generation for split trades.
 *
 * Generates compliance proofs for all sub-trades in a SplitPlan.
 * Proofs are generated sequentially because the Barretenberg backend
 * is not concurrency-safe.
 */

import type { Hex } from "viem";
import type { ERC8262Prover } from "./prover.js";
import type { ProofResult } from "./types.js";
import type { ComplianceInput } from "./inputs/compliance.js";
import type { RiskScoreInput } from "./inputs/risk-score.js";
import type { SplitPlan, SplitConfig } from "./split.js";
import type { ExecutionPlan } from "./execution-orchestrator.js";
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
 * Generate every leg's proof of an ExecutionPlan (XIP-2) up front. Adapter
 * over proveBatch.
 *
 * Only for `diffusionWindow == 0`: the Oracle refuses a proof older than
 * `MAX_PROOF_AGE` (1 hour) and requires non-decreasing proof timestamps per
 * subject and jurisdiction, so a diffused plan proves each leg just before
 * submitting it (`prover.proveCompliance`, dated from the chain head by a
 * prover with a `client`; leave `timestamp` unset).
 *
 * @throws when `plan.config.diffusionWindow > 0`, before proving anything
 */
export async function provePlan(
  prover: ERC8262Prover,
  plan: ExecutionPlan,
  baseInput: ComplianceInput | RiskScoreInput,
): Promise<BatchProveResult> {
  if (plan.config.diffusionWindow > 0) {
    throw new Error(
      `provePlan proves every leg up front, but diffusionWindow is ${String(plan.config.diffusionWindow)}s ` +
        `and the Oracle refuses proofs older than MAX_PROOF_AGE (${String(DEFAULT_MAX_PROOF_AGE)}s): ` +
        `prove each leg just before submitting it`,
    );
  }
  const splitPlan: SplitPlan = {
    tradeId: plan.tradeId,
    subTrades: plan.subTrades.map((st) => ({ index: st.index, amount: st.amount })),
    totalAmount: plan.totalAmount,
    splitConfig: plan.config.splitConfig,
  };
  return proveBatch(prover, splitPlan, baseInput);
}
