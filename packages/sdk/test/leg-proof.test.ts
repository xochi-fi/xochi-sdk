/**
 * Leg proof types against the Oracle's jurisdiction policy (ERC-8262
 * `_validateAndExtractTimestamp`): where the multi-provider floor is above 1
 * (US, SG, UAE) 0x01 and 0x07 legs revert, so a plan there must use 0x09 with
 * M >= floor and fail at plan time otherwise. No Barretenberg: the prover is a
 * stand-in that records calls.
 */

import { describe, expect, it, vi } from "vitest";
import { JURISDICTIONS, MIN_MULTI_PROVIDER_THRESHOLDS } from "../src/constants.js";
import { MultiProviderRequiredError } from "../src/errors.js";
import { planExecution } from "../src/execution-orchestrator.js";
import { proveLeg, resolveLegProof, type LegInputSource } from "../src/leg-proof.js";
import { DEFAULT_OVERHEAD_GAS } from "../src/settlement-gas.js";
import { DEFAULT_GAS_ESTIMATES } from "../src/venue-router.js";
import type { ComplianceInput } from "../src/inputs/compliance.js";
import type { ComplianceMultiSignedInput } from "../src/inputs/compliance-multi-signed.js";
import type { ERC8262Prover } from "../src/prover.js";
import type { ProofResult } from "../src/types.js";

const ETH = 10n ** 18n;
const SUBMITTER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const constraints = { trustScore: 60, gasEstimates: DEFAULT_GAS_ESTIMATES };
const { EU, US, UK, SG, UAE } = JURISDICTIONS;

describe("resolveLegProof", () => {
  it("defaults to 0x01 where the floor is 1 (EU, UK)", () => {
    expect(resolveLegProof(EU, undefined)).toEqual({ proofType: 0x01 });
    expect(resolveLegProof(UK, undefined)).toEqual({ proofType: 0x01 });
  });

  it.each([US, SG, UAE])("requires a configured 0x09 leg proof in jurisdiction %i", (j) => {
    expect(() => resolveLegProof(j, undefined)).toThrow(
      `Jurisdiction ${j} accepts only COMPLIANCE_MULTI_SIGNED (0x09) legs with M >= 2`,
    );
  });

  it.each([
    [US, 0x01],
    [US, 0x07],
    [SG, 0x01],
    [UAE, 0x07],
  ] as const)("refuses single-provider legs in %i (type %i), as the Oracle reverts", (j, type) => {
    let thrown: unknown;
    try {
      resolveLegProof(j, { proofType: type });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MultiProviderRequiredError);
    expect((thrown as MultiProviderRequiredError).floor).toBe(2);
  });

  it("accepts 0x01, 0x07 and 0x09 where the floor is 1", () => {
    expect(resolveLegProof(EU, { proofType: 0x07 })).toEqual({ proofType: 0x07 });
    expect(resolveLegProof(UK, { proofType: 0x09, thresholdM: 1 })).toEqual({
      proofType: 0x09,
      thresholdM: 1,
    });
  });

  // Every jurisdiction: single-provider legs pass iff the mirrored floor is 1.
  it("follows MIN_MULTI_PROVIDER_THRESHOLDS for every jurisdiction", () => {
    for (const j of Object.values(JURISDICTIONS)) {
      const floor = MIN_MULTI_PROVIDER_THRESHOLDS[j];
      const single = () => resolveLegProof(j, { proofType: 0x01 });
      if (floor > 1) expect(single, `jurisdiction ${j}`).toThrow(MultiProviderRequiredError);
      else expect(single(), `jurisdiction ${j}`).toEqual({ proofType: 0x01 });
      expect(resolveLegProof(j, { proofType: 0x09, thresholdM: floor })).toEqual({
        proofType: 0x09,
        thresholdM: floor,
      });
    }
  });

  it.each([1, 6, 2.5])("refuses M = %s for US (floor 2, at most 5 providers)", (m) => {
    expect(() => resolveLegProof(US, { proofType: 0x09, thresholdM: m })).toThrow(
      "the configured providers cannot meet the floor",
    );
  });

  it("refuses a non-compliance proof type and an unknown jurisdiction", () => {
    expect(() => resolveLegProof(EU, { proofType: 0x02 } as never)).toThrow(
      "Leg proofs must be a compliance type (0x01, 0x07, 0x09), got 2",
    );
    expect(() => resolveLegProof(9, undefined)).toThrow("Unknown jurisdiction ID: 9");
  });
});

describe("planExecution leg proof", () => {
  it("fails at plan time in US without a 0x09 leg proof, split or not", () => {
    for (const total of [500n * ETH, 50n * ETH]) {
      expect(() => planExecution(total, US, SUBMITTER, constraints)).toThrow(
        "Jurisdiction 1 accepts only COMPLIANCE_MULTI_SIGNED (0x09) legs with M >= 2",
      );
    }
  });

  it("fails at plan time when the configured M is below the floor", () => {
    expect(() =>
      planExecution(500n * ETH, SG, SUBMITTER, constraints, {
        legProof: { proofType: 0x09, thresholdM: 1 },
      }),
    ).toThrow("the configured providers cannot meet the floor");
  });

  it("records the resolved leg proof and jurisdiction on the plan", () => {
    const us = planExecution(500n * ETH, US, SUBMITTER, constraints, {
      legProof: { proofType: 0x09, thresholdM: 3 },
    });
    expect(us.legProof).toEqual({ proofType: 0x09, thresholdM: 3 });
    expect(us.jurisdictionId).toBe(US);
    expect(planExecution(500n * ETH, EU, SUBMITTER, constraints).legProof).toEqual({
      proofType: 0x01,
    });
  });

  // DEFAULT_OVERHEAD_GAS.submitCompliance is the 0x01 benchmark only.
  it("needs overheadGas to budget gas for 0x09 legs", () => {
    const config = {
      legProof: { proofType: 0x09, thresholdM: 2 } as const,
      maxGasUnits: 30_000_000n,
    };
    expect(() => planExecution(500n * ETH, US, SUBMITTER, constraints, config)).toThrow(
      "DEFAULT_OVERHEAD_GAS is measured for 0x01 legs only",
    );
    const plan = planExecution(
      500n * ETH,
      US,
      SUBMITTER,
      { ...constraints, overheadGas: { ...DEFAULT_OVERHEAD_GAS, submitCompliance: 3_400_000n } },
      config,
    );
    expect(plan.venueBudget).toBeGreaterThan(0n);
  });
});

describe("proveLeg", () => {
  const usPlan = planExecution(500n * ETH, US, SUBMITTER, constraints, {
    legProof: { proofType: 0x09, thresholdM: 2 },
    diffusionWindow: 600,
  });
  const multiInput = (m: number, jurisdictionId: number = US) =>
    ({ jurisdictionId, thresholdM: m }) as ComplianceMultiSignedInput;

  function recordingProver() {
    const result = {} as ProofResult;
    const proveCompliance = vi.fn(async () => result);
    const proveComplianceMultiSigned = vi.fn(async () => result);
    const prover = { proveCompliance, proveComplianceMultiSigned } as unknown as ERC8262Prover;
    return { prover, proveCompliance, proveComplianceMultiSigned, result };
  }

  it("asks the source for this leg's signed input when it is proved, then proves 0x09", async () => {
    const { prover, proveComplianceMultiSigned, result } = recordingProver();
    const source = vi.fn<LegInputSource>(async () => ({
      proofType: 0x09,
      input: multiInput(2),
    }));

    expect(await proveLeg(prover, usPlan, 3, source)).toBe(result);
    expect(source).toHaveBeenCalledTimes(1);
    expect(source).toHaveBeenCalledWith(usPlan.subTrades[3]);
    expect(proveComplianceMultiSigned).toHaveBeenCalledWith(multiInput(2));

    // A retried leg is signed afresh.
    await proveLeg(prover, usPlan, 3, source);
    expect(source).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "a different proof type",
      { proofType: 0x01, input: { jurisdictionId: US } as ComplianceInput },
      "is proof type 1, the plan's legs are 9",
    ],
    [
      "another jurisdiction",
      { proofType: 0x09, input: multiInput(2, EU) },
      "is for jurisdiction 0, the plan's is 1",
    ],
    [
      "fewer signers than planned",
      { proofType: 0x09, input: multiInput(1) },
      "has M = 1, below the plan's 2",
    ],
  ] as const)("refuses an input with %s before proving", async (_, legInput, message) => {
    const { prover, proveCompliance, proveComplianceMultiSigned } = recordingProver();
    await expect(proveLeg(prover, usPlan, 0, async () => legInput)).rejects.toThrow(message);
    expect(proveCompliance).not.toHaveBeenCalled();
    expect(proveComplianceMultiSigned).not.toHaveBeenCalled();
  });

  it("refuses a leg index outside the plan without asking the source", async () => {
    const { prover } = recordingProver();
    const source = vi.fn<LegInputSource>();
    await expect(proveLeg(prover, usPlan, 5, source)).rejects.toThrow(
      "No leg 5: the plan has 5 legs",
    );
    expect(source).not.toHaveBeenCalled();
  });
});
