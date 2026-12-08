/**
 * Leg proofs for XIP-2 plans: the compliance proof type every leg of a trade
 * carries (`ExecutionConfig.legProofType`), checked at plan time against the
 * Oracle's jurisdiction policy, and `proveLeg`, which proves one leg just
 * before it is submitted.
 *
 * The Oracle (ERC-8262 `_validateAndExtractTimestamp`; XIP-1 Oracle constraint
 * 6) refuses 0x01 (`SignedSignalsRequired`) and 0x07 (`MultiProviderRequired`)
 * in a jurisdiction whose floor `minMultiProviderThreshold` is above 1 (US, SG,
 * UAE), and accepts 0x09 there only with `threshold_m >= floor`
 * (`BelowJurisdictionMinProviders`). Every 0x09 leg is proved just in time, so
 * it needs M provider signatures over its own payload within `MAX_PROOF_AGE`
 * of its submission, at each leg's time across the whole diffusion window.
 */

import {
  COMPLIANCE_PROOF_TYPES,
  MAX_PROVIDERS_MULTI,
  MIN_MULTI_PROVIDER_THRESHOLDS,
  PROOF_TYPES,
} from "./constants.js";
import { assertSingleProviderAllowed } from "./errors.js";
import type { ExecutionPlan } from "./execution-orchestrator.js";
import type { ComplianceInput } from "./inputs/compliance.js";
import type { ComplianceSignedInput } from "./inputs/compliance-signed.js";
import type { ComplianceMultiSignedInput } from "./inputs/compliance-multi-signed.js";
import type { ERC8262Prover } from "./prover.js";
import { DEFAULT_MAX_PROOF_AGE } from "./recency.js";
import type { ProofResult } from "./types.js";

/** The compliance proof types a leg can carry, the ones `recordSubSettlement` accepts. */
export type LegProofType =
  | typeof PROOF_TYPES.COMPLIANCE
  | typeof PROOF_TYPES.COMPLIANCE_SIGNED
  | typeof PROOF_TYPES.COMPLIANCE_MULTI_SIGNED;

export const LEG_PROOF_TYPES = COMPLIANCE_PROOF_TYPES as readonly LegProofType[];

/** One leg's prover input, in the plan's `legProofType`. */
export type LegProofInput =
  | { proofType: typeof PROOF_TYPES.COMPLIANCE; input: ComplianceInput }
  | { proofType: typeof PROOF_TYPES.COMPLIANCE_SIGNED; input: ComplianceSignedInput }
  | { proofType: typeof PROOF_TYPES.COMPLIANCE_MULTI_SIGNED; input: ComplianceMultiSignedInput };

export interface ResolvedLegProof {
  legProofType: LegProofType;
  /** 0x09 only: the M provider signatures every leg carries. */
  legSigners?: number;
}

/**
 * The leg proof type a trade in `jurisdictionId` uses: `legProofType` if the
 * Oracle accepts it there, else a throw. Default 0x09 where the floor is above
 * 1 (US, SG, UAE), 0x01 elsewhere. For 0x09, `legSigners` (default: the floor)
 * must be in [floor, `MAX_PROVIDERS_MULTI`].
 *
 * @throws `MultiProviderRequiredError` for 0x01 / 0x07 where the floor is above
 *   1; `Error` for a non-compliance type, an unknown jurisdiction, `legSigners`
 *   on a non-0x09 type, or `legSigners` outside [floor, `MAX_PROVIDERS_MULTI`]
 */
export function resolveLegProof(
  jurisdictionId: number,
  legProofType: number | undefined,
  legSigners: number | undefined,
): ResolvedLegProof {
  const floor: number | undefined =
    MIN_MULTI_PROVIDER_THRESHOLDS[jurisdictionId as keyof typeof MIN_MULTI_PROVIDER_THRESHOLDS];
  if (floor === undefined) {
    throw new Error(`Unknown jurisdiction ID: ${String(jurisdictionId)}`);
  }
  if (legProof === undefined) {
    if (floor > 1) {
      throw new Error(
        `Jurisdiction ${String(jurisdictionId)} accepts only COMPLIANCE_MULTI_SIGNED (0x09) legs ` +
          `with M >= ${String(floor)}: configure legProof { proofType: 0x09, thresholdM } and a ` +
          `LegInputSource that collects M provider signatures per leg within MAX_PROOF_AGE`,
      );
    }
    return { proofType: PROOF_TYPES.COMPLIANCE };
  }
  if (type !== PROOF_TYPES.COMPLIANCE_MULTI_SIGNED) {
    assertSingleProviderAllowed(jurisdictionId, type);
    if (legSigners !== undefined) {
      throw new Error(
        `legSigners applies to COMPLIANCE_MULTI_SIGNED (0x09) legs only, legProofType is ${String(type)}`,
      );
    }
    return { legProofType: type as LegProofType };
  }
  const m = legSigners ?? floor;
  if (!Number.isInteger(m) || m < floor || m > MAX_PROVIDERS_MULTI) {
    throw new Error(
      `legSigners must be an integer in [${String(floor)}, ${String(MAX_PROVIDERS_MULTI)}], got ` +
        `${String(m)}: jurisdiction ${String(jurisdictionId)} requires at least ${String(floor)} ` +
        `provider signatures on every 0x09 leg, collected within MAX_PROOF_AGE ` +
        `(${String(DEFAULT_MAX_PROOF_AGE)}s) of its submission, and the configured providers cannot meet it`,
    );
  }
  return { legProofType: PROOF_TYPES.COMPLIANCE_MULTI_SIGNED, legSigners: m };
}

/**
 * Prove one leg of `plan` now, from `legInput`: call it just before submitting
 * the leg, with signatures (0x07, 0x09) collected over a timestamp from the
 * chain head. Before proving, re-checks the plan's leg proof type against the
 * jurisdiction and refuses an input whose proof type, jurisdiction or M
 * differs from the plan's.
 */
export async function proveLeg(
  prover: ERC8262Prover,
  plan: Pick<ExecutionPlan, "jurisdictionId" | "config">,
  legInput: LegProofInput,
): Promise<ProofResult> {
  const expected = resolveLegProof(
    plan.jurisdictionId,
    plan.config.legProofType,
    plan.config.legSigners,
  );
  if (legInput.proofType !== expected.legProofType) {
    throw new Error(
      `Leg input is proof type ${String(legInput.proofType)}, the plan's legs are ${String(expected.legProofType)}`,
    );
  }
  if (legInput.input.jurisdictionId !== plan.jurisdictionId) {
    throw new Error(
      `Leg input is for jurisdiction ${String(legInput.input.jurisdictionId)}, the plan's is ${String(plan.jurisdictionId)}`,
    );
  }
  switch (legInput.proofType) {
    case PROOF_TYPES.COMPLIANCE:
      return prover.proveCompliance(legInput.input);
    case PROOF_TYPES.COMPLIANCE_SIGNED:
      return prover.proveComplianceSigned(legInput.input);
    case PROOF_TYPES.COMPLIANCE_MULTI_SIGNED: {
      const planned = expected.legSigners as number;
      if (legInput.input.thresholdM < planned) {
        throw new Error(
          `Leg input has M = ${String(legInput.input.thresholdM)}, below the plan's legSigners ${String(planned)}`,
        );
      }
      return prover.proveComplianceMultiSigned(legInput.input);
    }
  }
}
