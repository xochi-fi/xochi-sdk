/**
 * Integration tests for XIP-1 (settlement splitting) and XIP-2 (execution planning)
 * with real Barretenberg proof generation.
 *
 * These tests exercise the full pipeline: split -> route -> schedule -> prove -> verify.
 * Requires Barretenberg (~2-3min). Run with:
 *   npm run test:integration
 */

import { describe, it, expect, afterAll } from "vitest";
import { BundledCircuitLoader } from "../src/circuits.js";
import { ERC8262Prover } from "../src/prover.js";
import { planSplit } from "../src/split.js";
import { proveBatch, provePlan } from "../src/batch-prover.js";
import { planExecution } from "../src/execution-orchestrator.js";
import type { ComplianceInput } from "../src/inputs/compliance.js";
import type { RiskScoreInput } from "../src/inputs/risk-score.js";
import type { VenueConstraints } from "../src/venue-router.js";

const loader = new BundledCircuitLoader();
const prover = new ERC8262Prover(loader);

afterAll(async () => {
  await prover.destroy();
});

const ETH = 10n ** 18n;
const ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const SUBMITTER_PADDED = "0x000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb92266";
const PROVIDER_SET_HASH = "0x14b6becf762f80a24078e62fc9a7eca246b8e406d19962dda817b173f30a94b2";
const EU = 0 as const;

const complianceInput: ComplianceInput = {
  score: 25,
  jurisdictionId: 0,
  providerSetHash: PROVIDER_SET_HASH,
  timestamp: "1700000000",
  submitter: SUBMITTER_PADDED,
};

const riskScoreInput: RiskScoreInput = {
  type: "threshold",
  score: 60,
  threshold: 5000,
  direction: "gt",
  providerSetHash: PROVIDER_SET_HASH,
  timestamp: "1700000000",
  submitter: SUBMITTER_PADDED,
};

// ============================================================
// XIP-1: proveBatch with compliance proofs
// ============================================================

describe("XIP-1: proveBatch", () => {
  it("generates verifiable compliance proofs for all sub-trades", async () => {
    const plan = planSplit(300n * ETH, EU, ADDRESS, {
      splitThreshold: 100n * ETH,
      maxSubTrades: 10,
      minSubTradeSize: 1n * ETH,
    });

    expect(plan.subTrades.length).toBeGreaterThan(1);

    const batch = await proveBatch(prover, plan, complianceInput);

    expect(batch.tradeId).toBe(plan.tradeId);
    expect(batch.proofs).toHaveLength(plan.subTrades.length);

    for (const entry of batch.proofs) {
      expect(entry.proofResult.proof).toBeInstanceOf(Uint8Array);
      expect(entry.proofResult.proof.length).toBeGreaterThan(0);
      expect(entry.proofResult.proofHex).toMatch(/^0x[0-9a-f]+$/);

      const valid = await prover.verify(
        "compliance",
        entry.proofResult.proof,
        entry.proofResult.publicInputs,
      );
      expect(valid).toBe(true);
    }
  });

  it("generates verifiable risk_score proofs for all sub-trades", async () => {
    const plan = planSplit(200n * ETH, EU, ADDRESS, {
      splitThreshold: 100n * ETH,
      maxSubTrades: 10,
      minSubTradeSize: 1n * ETH,
    });

    const batch = await proveBatch(prover, plan, riskScoreInput);

    expect(batch.proofs).toHaveLength(plan.subTrades.length);

    for (const entry of batch.proofs) {
      const valid = await prover.verify(
        "risk_score",
        entry.proofResult.proof,
        entry.proofResult.publicInputs,
      );
      expect(valid).toBe(true);
      // The batch's proof timestamp is public input 7 of every sub-trade proof.
      expect(BigInt(entry.proofResult.publicInputs[7])).toBe(1700000000n);
    }
  });

  it("handles single sub-trade (below threshold)", async () => {
    const plan = planSplit(50n * ETH, EU, ADDRESS);

    expect(plan.subTrades).toHaveLength(1);

    const batch = await proveBatch(prover, plan, complianceInput);

    expect(batch.proofs).toHaveLength(1);
    expect(batch.proofs[0].index).toBe(0);
    expect(batch.proofs[0].amount).toBe(50n * ETH);

    const valid = await prover.verify(
      "compliance",
      batch.proofs[0].proofResult.proof,
      batch.proofs[0].proofResult.publicInputs,
    );
    expect(valid).toBe(true);
  });
});

// ============================================================
// XIP-2: provePlan (full pipeline)
// ============================================================

describe("XIP-2: provePlan", () => {
  const highTrust: VenueConstraints = {
    trustScore: 60,
    gasEstimates: { public: 65_000n, stealth: 150_000n, shielded: 400_000n },
  };

  // provePlan proves every leg up front, so only for an undiffused plan; a
  // diffused plan proves each leg just before submitting it.
  it("split -> route -> schedule -> prove -> verify (compliance)", async () => {
    const plan = planExecution(250n * ETH, EU, ADDRESS, highTrust, {
      diffusionWindow: 0,
      settlementRegistry: "0x04B9DA745E522fA9c763215b591C8bF3380c3Ab5",
    });

    expect(plan.subTrades.length).toBeGreaterThan(1);

    for (const st of plan.subTrades) {
      expect(st.venue).toBeDefined();
      expect(st.targetTimestamp).toBe(0);
    }

    const batch = await provePlan(prover, plan, complianceInput);

    expect(batch.tradeId).toBe(plan.tradeId);
    expect(batch.proofs).toHaveLength(plan.subTrades.length);

    for (const entry of batch.proofs) {
      const valid = await prover.verify(
        "compliance",
        entry.proofResult.proof,
        entry.proofResult.publicInputs,
      );
      expect(valid).toBe(true);
    }
  });
});
