/**
 * Leg proof types against the Oracle's jurisdiction policy (ERC-8262
 * `_validateAndExtractTimestamp`): where the multi-provider floor is above 1
 * (US, SG, UAE) 0x01 and 0x07 legs revert, so a plan there carries 0x09 legs
 * with M >= floor, and `proveLeg` never proves anything else. No Barretenberg:
 * the prover is a stand-in that records calls.
 */

import { describe, expect, it, vi } from "vitest";
import { JURISDICTIONS, MIN_MULTI_PROVIDER_THRESHOLDS } from "../src/constants.js";
import { MultiProviderRequiredError } from "../src/errors.js";
import { planExecution, type ExecutionPlan } from "../src/execution-orchestrator.js";
import { proveLeg, resolveLegProof, type LegProofInput } from "../src/leg-proof.js";
import { DEFAULT_GAS_ESTIMATES } from "../src/venue-router.js";
import type { ComplianceInput } from "../src/inputs/compliance.js";
import type { ComplianceMultiSignedInput } from "../src/inputs/compliance-multi-signed.js";
import type { ERC8262Prover } from "../src/prover.js";
import type { ProofResult } from "../src/types.js";

const ETH = 10n ** 18n;
const SUBMITTER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const REGISTRY = "0x04B9DA745E522fA9c763215b591C8bF3380c3Ab5" as const;
const constraints = { trustScore: 60, gasEstimates: DEFAULT_GAS_ESTIMATES };
const { EU, US } = JURISDICTIONS;

describe("resolveLegProof", () => {
  // Every jurisdiction: the default and the single-provider refusal follow the mirrored floor.
  it("follows MIN_MULTI_PROVIDER_THRESHOLDS for every jurisdiction", () => {
    for (const j of Object.values(JURISDICTIONS)) {
      const floor = MIN_MULTI_PROVIDER_THRESHOLDS[j];
      if (floor > 1) {
        expect(resolveLegProof(j, undefined, undefined), `jurisdiction ${j}`).toEqual({
          legProofType: 0x09,
          legSigners: floor,
        });
        for (const type of [0x01, 0x07]) {
          expect(() => resolveLegProof(j, type, undefined)).toThrow(MultiProviderRequiredError);
        }
      } else {
        expect(resolveLegProof(j, undefined, undefined), `jurisdiction ${j}`).toEqual({
          legProofType: 0x01,
        });
        expect(resolveLegProof(j, 0x07, undefined)).toEqual({ legProofType: 0x07 });
      }
      expect(resolveLegProof(j, 0x09, floor)).toEqual({ legProofType: 0x09, legSigners: floor });
    }
  });

  it("refuses an unknown jurisdiction", () => {
    expect(() => resolveLegProof(9, undefined, undefined)).toThrow("Unknown jurisdiction ID: 9");
  });
});

describe("proveLeg", () => {
  const usPlan = planExecution(500n * ETH, US, SUBMITTER, constraints, {
    diffusionWindow: 600,
    settlementRegistry: REGISTRY,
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

  it("proves a 0x09 leg signed by the plan's M", async () => {
    const { prover, proveComplianceMultiSigned, result } = recordingProver();
    expect(usPlan.config.legSigners).toBe(2);
    expect(await proveLeg(prover, usPlan, { proofType: 0x09, input: multiInput(2) })).toBe(result);
    expect(proveComplianceMultiSigned).toHaveBeenCalledWith(multiInput(2));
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
      "has M = 1, below the plan's legSigners 2",
    ],
  ] as const)("refuses an input with %s before proving", async (_, legInput, message) => {
    const { prover, proveCompliance, proveComplianceMultiSigned } = recordingProver();
    await expect(proveLeg(prover, usPlan, legInput as LegProofInput)).rejects.toThrow(message);
    expect(proveCompliance).not.toHaveBeenCalled();
    expect(proveComplianceMultiSigned).not.toHaveBeenCalled();
  });

  // A plan edited after planExecution still cannot prove 0x01 where the Oracle refuses it.
  it("refuses a US plan rewritten to 0x01 legs", async () => {
    const { prover, proveCompliance } = recordingProver();
    const edited: ExecutionPlan = {
      ...usPlan,
      config: { ...usPlan.config, legProofType: 0x01, legSigners: undefined },
    };
    await expect(
      proveLeg(prover, edited, {
        proofType: 0x01,
        input: { jurisdictionId: US } as ComplianceInput,
      }),
    ).rejects.toThrow(MultiProviderRequiredError);
    expect(proveCompliance).not.toHaveBeenCalled();
  });
});
