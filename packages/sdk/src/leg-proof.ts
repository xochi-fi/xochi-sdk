/**
 * Leg proofs for XIP-2 plans: which compliance proof type each leg of a trade
 * carries, checked against the Oracle's jurisdiction policy, and how a leg is
 * proved just before it is submitted.
 *
 * The Oracle refuses the single-provider compliance types (0x01, 0x07) in a
 * jurisdiction whose multi-provider floor is above 1 (US, SG, UAE:
 * `MultiProviderRequired`; 0x01 also `SignedSignalsRequired` where signed
 * signals are required, all of which have a floor above 1). There the only leg
 * type it accepts is COMPLIANCE_MULTI_SIGNED (0x09) with `threshold_m >= floor`,
 * so every leg needs that many fresh provider signatures within
 * `MAX_PROOF_AGE` (1 hour) of its submission. That signature collection is the
 * caller's `LegInputSource`, the prover dependency of `proveLeg` / `provePlan`.
 */

import { MAX_PROVIDERS_MULTI, MIN_MULTI_PROVIDER_THRESHOLDS, PROOF_TYPES } from "./constants.js";
import { MultiProviderRequiredError } from "./errors.js";
import type { ScheduledSubTrade } from "./diffusion-scheduler.js";
import type { ExecutionPlan } from "./execution-orchestrator.js";
import type { ComplianceInput } from "./inputs/compliance.js";
import type { ComplianceSignedInput } from "./inputs/compliance-signed.js";
import type { ComplianceMultiSignedInput } from "./inputs/compliance-multi-signed.js";
import type { ERC8262Prover } from "./prover.js";
import type { ProofResult } from "./types.js";

/** The proof type every leg of a plan carries; 0x09 with the M each leg is signed by. */
export type LegProof =
  | { proofType: typeof PROOF_TYPES.COMPLIANCE }
  | { proofType: typeof PROOF_TYPES.COMPLIANCE_SIGNED }
  | { proofType: typeof PROOF_TYPES.COMPLIANCE_MULTI_SIGNED; thresholdM: number };

/** One leg's prover input. Signed inputs carry signatures over this leg's own timestamp. */
export type LegProofInput =
  | { proofType: typeof PROOF_TYPES.COMPLIANCE; input: ComplianceInput }
  | { proofType: typeof PROOF_TYPES.COMPLIANCE_SIGNED; input: ComplianceSignedInput }
  | { proofType: typeof PROOF_TYPES.COMPLIANCE_MULTI_SIGNED; input: ComplianceMultiSignedInput };

/**
 * Produces a leg's input when the leg is about to be proved: for 0x07 and 0x09
 * it collects the provider signature(s), M of them for 0x09, over a timestamp
 * dated from the chain head now. Called once per proof attempt, so a retried
 * leg is signed afresh.
 */
export type LegInputSource = (leg: ScheduledSubTrade) => Promise<LegProofInput>;

/**
 * The leg proof a trade in `jurisdictionId` can use: `legProof` if the Oracle
 * accepts it there, else a throw naming what it requires. Without `legProof`,
 * 0x01 where the floor is 1 (EU, UK); in a stricter jurisdiction the caller
 * must configure 0x09 with the M its providers can sign each leg with.
 *
 * @throws `MultiProviderRequiredError` for 0x01 / 0x07 where the floor is above
 *   1; `Error` for a missing `legProof` there, an M below the floor or above
 *   `MAX_PROVIDERS_MULTI`, a non-compliance proof type, an unknown jurisdiction
 */
export function resolveLegProof(jurisdictionId: number, legProof: LegProof | undefined): LegProof {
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
  switch (legProof.proofType) {
    case PROOF_TYPES.COMPLIANCE:
    case PROOF_TYPES.COMPLIANCE_SIGNED:
      if (floor > 1) {
        throw new MultiProviderRequiredError(jurisdictionId, legProof.proofType, floor);
      }
      return legProof;
    case PROOF_TYPES.COMPLIANCE_MULTI_SIGNED: {
      const m = legProof.thresholdM;
      if (!Number.isInteger(m) || m < floor || m > MAX_PROVIDERS_MULTI) {
        throw new Error(
          `legProof.thresholdM must be an integer in [${String(floor)}, ${String(MAX_PROVIDERS_MULTI)}] ` +
            `for jurisdiction ${String(jurisdictionId)} (its multi-provider floor is ${String(floor)}), ` +
            `got ${String(m)}: the configured providers cannot meet the floor`,
        );
      }
      return legProof;
    }
    default: {
      const unknownType: unknown = Reflect.get(legProof, "proofType");
      throw new Error(
        `Leg proofs must be a compliance type (0x01, 0x07, 0x09), got ${String(unknownType)}`,
      );
    }
  }
}

/**
 * Prove leg `index` of `plan` now, from the input `source` returns for it:
 * call it just before submitting the leg. Refuses an input whose proof type,
 * jurisdiction or M differs from the plan's leg proof before proving.
 */
export async function proveLeg(
  prover: ERC8262Prover,
  plan: ExecutionPlan,
  index: number,
  source: LegInputSource,
): Promise<ProofResult> {
  if (!Number.isInteger(index) || index < 0 || index >= plan.subTrades.length) {
    throw new Error(`No leg ${String(index)}: the plan has ${String(plan.subTrades.length)} legs`);
  }
  const leg = plan.subTrades[index];
  const legInput = await source(leg);
  const expected = plan.legProof;
  if (legInput.proofType !== expected.proofType) {
    throw new Error(
      `Leg ${String(index)} input is proof type ${String(legInput.proofType)}, the plan's legs are ${String(expected.proofType)}`,
    );
  }
  if (legInput.input.jurisdictionId !== plan.jurisdictionId) {
    throw new Error(
      `Leg ${String(index)} input is for jurisdiction ${String(legInput.input.jurisdictionId)}, the plan's is ${String(plan.jurisdictionId)}`,
    );
  }
  switch (legInput.proofType) {
    case PROOF_TYPES.COMPLIANCE:
      return prover.proveCompliance(legInput.input);
    case PROOF_TYPES.COMPLIANCE_SIGNED:
      return prover.proveComplianceSigned(legInput.input);
    case PROOF_TYPES.COMPLIANCE_MULTI_SIGNED:
      if (
        expected.proofType === PROOF_TYPES.COMPLIANCE_MULTI_SIGNED &&
        legInput.input.thresholdM < expected.thresholdM
      ) {
        throw new Error(
          `Leg ${String(index)} input has M = ${String(legInput.input.thresholdM)}, below the plan's ${String(expected.thresholdM)}`,
        );
      }
      return prover.proveComplianceMultiSigned(legInput.input);
  }
}
