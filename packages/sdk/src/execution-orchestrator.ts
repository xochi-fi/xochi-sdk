/**
 * ExecutionOrchestrator -- XIP-2 split settlement execution planning.
 *
 * Composes split planning, venue assignment and diffusion scheduling into one
 * plan, synchronously. The caller executes it leg by leg (XIP-2 "Execution
 * flow"); the SDK never sleeps, sends a transaction or re-plans on its own.
 */

import type { Address, Hex } from "viem";
import { PROOF_TYPES, type JurisdictionId } from "./constants.js";
import { DEFAULT_MAX_PROOF_AGE } from "./recency.js";
import { planSplit, DEFAULT_SPLIT_CONFIG, type SplitConfig } from "./split.js";
import { DEFAULT_OVERHEAD_GAS, tradeOverheadGas, validateOverheadGas } from "./settlement-gas.js";
import { assignVenues, type VenueId, type VenueConstraints } from "./venue-router.js";
import { scheduleDiffusion, type ScheduledSubTrade } from "./diffusion-scheduler.js";
import { resolveLegProof, type LegProof } from "./leg-proof.js";

export interface ExecutionConfig {
  splitConfig: SplitConfig;
  /** Gas units for the whole trade, Oracle and registry calls included; `0n` = unlimited. */
  maxGasUnits: bigint;
  /** Quoted slippage bound per leg, integer bps in [1, 10000]; the caller enforces it. */
  maxSlippagePerSubTrade: number;
  /** Bound on the cumulative shortfall against `referenceOut`, integer bps in [1, 10000]. */
  maxTotalDeviationBps: number;
  /** Seconds over which legs are scheduled, in [0, `MAX_DIFFUSION_WINDOW`]. */
  diffusionWindow: number;
  /** Allowed venues; order is ignored. */
  venuePreference: VenueId[];
  /**
   * Proof type of every leg, checked against the jurisdiction's Oracle policy.
   * Default: COMPLIANCE (0x01) where the multi-provider floor is 1 (EU, UK);
   * required in US, SG and UAE, where only 0x09 with `thresholdM >= floor` is accepted.
   */
  legProof?: LegProof;
}

export interface ExecutionPlan {
  /**
   * The id `registerTrade` is called with. Read the registered id from
   * `SettlementRegistryClient.registerPlan` and use that for every later
   * registry call: under ERC-8262 #38 the registry derives it from the subject.
   */
  tradeId: Hex;
  jurisdictionId: JurisdictionId;
  subTrades: ScheduledSubTrade[];
  totalAmount: bigint;
  /** Resolved, defaults applied. */
  config: ExecutionConfig;
  /** Resolved leg proof type; `proveLeg` and `provePlan` hold each leg's input to it. */
  legProof: LegProof;
  /** The caller's quoted output for `totalAmount` at plan time; without it `checkTotalDeviation` throws. */
  referenceOut?: bigint;
  /** `maxGasUnits` minus the trade's Oracle and registry gas; `0n` = unlimited. A re-plan's budget starts here. */
  venueBudget: bigint;
  /** Whole-trade estimate in gas units: Oracle and registry gas plus every leg's venue gas. */
  estimatedGas: bigint;
}

export const DEFAULT_EXECUTION_CONFIG: ExecutionConfig = {
  splitConfig: DEFAULT_SPLIT_CONFIG,
  maxGasUnits: 0n,
  maxSlippagePerSubTrade: 50,
  maxTotalDeviationBps: 100,
  diffusionWindow: 0,
  venuePreference: ["public"],
};

/** `SettlementRegistry.sol` `TRADE_TTL` (7 days): legs recorded later revert `TradeExpiredError`. */
const TRADE_TTL_SECONDS = 604_800;

/**
 * Longest accepted `diffusionWindow`: `TRADE_TTL - MAX_PROOF_AGE` = 601,200 s.
 * It leaves one hour after the last scheduled leg to record it and to prove,
 * submit and finalize the pattern proof before the trade expires.
 */
export const MAX_DIFFUSION_WINDOW = TRADE_TTL_SECONDS - DEFAULT_MAX_PROOF_AGE;

function validateBps(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > 10_000) {
    throw new Error(`${name} must be an integer in [1, 10000] bps, got ${String(value)}`);
  }
}

function validateExecutionConfig(config: ExecutionConfig): void {
  if (typeof config.maxGasUnits !== "bigint" || config.maxGasUnits < 0n) {
    throw new Error(`maxGasUnits must be a bigint >= 0, got ${String(config.maxGasUnits)}`);
  }
  validateBps("maxSlippagePerSubTrade", config.maxSlippagePerSubTrade);
  validateBps("maxTotalDeviationBps", config.maxTotalDeviationBps);
  if (
    !Number.isFinite(config.diffusionWindow) ||
    config.diffusionWindow < 0 ||
    config.diffusionWindow > MAX_DIFFUSION_WINDOW
  ) {
    throw new Error(
      `diffusionWindow must be a finite number in [0, ${String(MAX_DIFFUSION_WINDOW)}] seconds ` +
        `(MAX_DIFFUSION_WINDOW = TRADE_TTL - MAX_PROOF_AGE), got ${String(config.diffusionWindow)}`,
    );
  }
  if (config.venuePreference.length === 0) {
    throw new Error("venuePreference must not be empty");
  }
}

/**
 * Plan a trade: split it (XIP-1), assign a venue per leg and schedule the legs.
 * Validates everything before returning, so before any proof or transaction.
 *
 * @param referenceOut the caller's quoted output for `totalAmount` now, the
 *   base of `checkTotalDeviation`
 * @throws when the config is invalid, or `maxGasUnits > 0n` cannot pay for the
 *   trade's Oracle and registry calls plus every leg at the cheapest qualified venue
 */
export function planExecution(
  totalAmount: bigint,
  jurisdictionId: JurisdictionId,
  submitter: Address,
  constraints: VenueConstraints,
  config?: Partial<ExecutionConfig>,
  referenceOut?: bigint,
): ExecutionPlan {
  // A JavaScript caller still passing the old field would otherwise plan an
  // unlimited budget without a word.
  if (config !== undefined && "maxGasBudget" in config) {
    throw new Error(
      "maxGasBudget was renamed to maxGasUnits, which covers the whole trade " +
        "(Oracle and registry calls included): raise the budget by the trade overhead",
    );
  }
  const resolved: ExecutionConfig = {
    ...DEFAULT_EXECUTION_CONFIG,
    ...config,
    splitConfig: {
      ...DEFAULT_SPLIT_CONFIG,
      ...config?.splitConfig,
    },
  };

  validateExecutionConfig(resolved);
  if (referenceOut !== undefined && referenceOut <= 0n) {
    throw new Error(`referenceOut must be > 0, got ${String(referenceOut)}`);
  }
  const legProof = resolveLegProof(jurisdictionId, resolved.legProof);
  // DEFAULT_OVERHEAD_GAS.submitCompliance is measured for 0x01 only; a budget
  // sized from it for 0x07 / 0x09 legs would be a guess.
  if (
    resolved.maxGasUnits > 0n &&
    legProof.proofType !== PROOF_TYPES.COMPLIANCE &&
    constraints.overheadGas === undefined
  ) {
    throw new Error(
      `DEFAULT_OVERHEAD_GAS is measured for 0x01 legs only: pass VenueConstraints.overheadGas ` +
        `with submitCompliance for proof type ${String(legProof.proofType)} to plan a maxGasUnits budget`,
    );
  }
  const overheadGas = constraints.overheadGas ?? DEFAULT_OVERHEAD_GAS;
  validateOverheadGas(overheadGas);

  const splitPlan = planSplit(totalAmount, jurisdictionId, submitter, resolved.splitConfig);
  const legs = splitPlan.subTrades.length;
  const overhead = tradeOverheadGas(legs, overheadGas);

  let venueBudget = 0n;
  if (resolved.maxGasUnits > 0n) {
    venueBudget = resolved.maxGasUnits - overhead;
    // assignVenues reads 0n as unlimited, so an exhausted budget never reaches it.
    if (venueBudget <= 0n) {
      throw new Error(
        `maxGasUnits ${String(resolved.maxGasUnits)} does not cover the Oracle and registry ` +
          `gas of a ${String(legs)}-leg trade (${String(overhead)})`,
      );
    }
  }

  const assignments = assignVenues(
    splitPlan.subTrades,
    resolved.venuePreference,
    constraints,
    venueBudget,
  );
  const scheduled = scheduleDiffusion(
    splitPlan.subTrades,
    assignments.map((a) => a.venue),
    resolved.diffusionWindow,
  );

  return {
    tradeId: splitPlan.tradeId,
    jurisdictionId,
    subTrades: scheduled,
    totalAmount: splitPlan.totalAmount,
    config: resolved,
    legProof,
    referenceOut,
    venueBudget,
    estimatedGas: assignments.reduce((sum, a) => sum + a.estimatedGas, overhead),
  };
}

export interface TotalDeviationCheck {
  /** `false`: the next leg MUST NOT be submitted; abort the remaining legs. */
  withinBound: boolean;
  /** Cumulative shortfall against `referenceOut`, the next leg's quote included; negative is a surplus. */
  deviation: bigint;
  /** `floor(referenceOut * maxTotalDeviationBps / 10000)`. */
  maxDeviation: bigint;
}

/**
 * The total-deviation check before leg `k = received.length` (XIP-2 Execution
 * flow, rule 6): with `E_i = referenceOut * amount_i / totalAmount`, leg `k` is
 * within bound iff `sum over i < k of (E_i - received[i]) + (E_k - quotedOut)`
 * is at most `maxTotalDeviationBps` of `referenceOut`.
 *
 * @param received output received by each settled leg, legs `0..k-1` in index order
 * @param quotedOut minimum output quoted for leg `k`
 * @throws when the plan has no `referenceOut` or every leg is already settled
 */
export function checkTotalDeviation(
  plan: ExecutionPlan,
  received: readonly bigint[],
  quotedOut: bigint,
): TotalDeviationCheck {
  const referenceOut = plan.referenceOut;
  if (referenceOut === undefined) {
    throw new Error("The plan has no referenceOut: pass it to planExecution");
  }
  const k = received.length;
  if (k >= plan.subTrades.length) {
    throw new Error(
      `No leg ${String(k)} to check: the plan has ${String(plan.subTrades.length)} legs`,
    );
  }

  let deviation = 0n;
  for (let i = 0; i <= k; i++) {
    const expected = (referenceOut * plan.subTrades[i].amount) / plan.totalAmount;
    deviation += expected - (i < k ? received[i] : quotedOut);
  }
  // deviation <= floor(x / 10000) iff deviation * 10000 <= x, for integer deviation.
  const maxDeviation = (referenceOut * BigInt(plan.config.maxTotalDeviationBps)) / 10_000n;
  return { withinBound: deviation <= maxDeviation, deviation, maxDeviation };
}
