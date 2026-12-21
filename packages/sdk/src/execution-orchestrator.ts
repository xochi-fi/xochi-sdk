/**
 * ExecutionOrchestrator -- XIP-2 split settlement execution planning
 * (xochi-fi/XIPs#10 at `2f2ec62`).
 *
 * Composes split planning, venue assignment and diffusion scheduling into one
 * plan, synchronously. The caller executes it leg by leg (XIP-2 "Execution
 * flow"); the SDK never sleeps, sends a transaction or re-plans on its own.
 */

import { isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from "viem";
import type { JurisdictionId } from "./constants.js";
import { DEFAULT_MAX_PROOF_AGE } from "./recency.js";
import { planSplit, DEFAULT_SPLIT_CONFIG, type SplitConfig } from "./split.js";
import { DEFAULT_OVERHEAD_GAS, tradeOverheadGas, validateOverheadGas } from "./settlement-gas.js";
import { assignVenues, type VenueId, type VenueConstraints } from "./venue-router.js";
import { scheduleDiffusion, type ScheduledSubTrade } from "./diffusion-scheduler.js";
import { resolveLegProof, type LegProofType } from "./leg-proof.js";
import { TRADE_TTL_SECONDS } from "./settlement-registry.js";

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
   * Compliance proof type of every leg; it must be one the jurisdiction
   * accepts. Default 0x09 in US, SG and UAE, 0x01 elsewhere.
   */
  legProofType?: LegProofType;
  /**
   * 0x09 legs only: M, the provider signatures each leg carries, collected
   * within `MAX_PROOF_AGE` of its submission. Default the jurisdiction's floor
   * (`MIN_MULTI_PROVIDER_THRESHOLDS`); a value below it is refused.
   */
  legSigners?: number;
  /**
   * `contracts.SettlementRegistry` from `deployments/<chainId>.json`; the zero
   * address means the chain has none, and then a plan of two or more legs is refused.
   */
  settlementRegistry: Address;
}

/** `ExecutionConfig` with defaults applied and the leg proof type resolved. */
export type ResolvedExecutionConfig = ExecutionConfig & { legProofType: LegProofType };

export interface ExecutionPlan {
  /**
   * The id `registerTrade` is called with. Use the id `SettlementRegistryClient.registerPlan`
   * returns for every later registry call: under ERC-8262 #38 the registry derives it.
   */
  tradeId: Hex;
  jurisdictionId: JurisdictionId;
  subTrades: ScheduledSubTrade[];
  totalAmount: bigint;
  config: ResolvedExecutionConfig;
  /** The caller's quoted output for `totalAmount` at plan time; without it `checkTotalDeviation` is disabled. */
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
  settlementRegistry: zeroAddress,
};

/** Every `ExecutionConfig` key; the record type keeps it complete. */
const EXECUTION_CONFIG_KEYS: Record<keyof ExecutionConfig, true> = {
  splitConfig: true,
  maxGasUnits: true,
  maxSlippagePerSubTrade: true,
  maxTotalDeviationBps: true,
  diffusionWindow: true,
  venuePreference: true,
  legProofType: true,
  legSigners: true,
  settlementRegistry: true,
};

/**
 * Longest accepted `diffusionWindow`: `TRADE_TTL - MAX_PROOF_AGE` = 601,200 s.
 * It leaves one hour after the last scheduled leg to record it and to prove,
 * submit and finalize the pattern proof before the trade expires. It is
 * planned against the initial `TRADE_TTL`: `markBlocked` can move a blocked
 * trade's `expiresAt` later (up to 90 days), but only while a governance block
 * stops its legs, so no schedule counts on that time.
 */
export const MAX_DIFFUSION_WINDOW = TRADE_TTL_SECONDS - DEFAULT_MAX_PROOF_AGE;

function validateBps(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > 10_000) {
    throw new Error(`${name} must be an integer in [1, 10000] bps, got ${String(value)}`);
  }
}

/**
 * Refuse a config key `ExecutionConfig` does not have. A JavaScript caller
 * still passing `maxGasBudget`, or a typo such as `maxGasUnit`, would
 * otherwise plan with the default unlimited budget without a word.
 */
function validateConfigKeys(config: object): void {
  if ("maxGasBudget" in config) {
    throw new Error(
      "maxGasBudget was renamed to maxGasUnits, which covers the whole trade " +
        "(Oracle and registry calls included): raise the budget by the trade overhead",
    );
  }
  for (const key of Object.keys(config)) {
    if (!Object.hasOwn(EXECUTION_CONFIG_KEYS, key)) {
      throw new Error(`Unknown ExecutionConfig key: ${key}`);
    }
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
  if (typeof config.settlementRegistry !== "string" || !isAddress(config.settlementRegistry)) {
    throw new Error(
      `settlementRegistry must be an address (zero if the chain has none), got ${String(config.settlementRegistry)}`,
    );
  }
}

/**
 * Plan a trade: split it (XIP-1), assign a venue per leg and schedule the legs.
 * Validates everything before returning, so before any proof or transaction.
 *
 * @param referenceOut the caller's quoted output for `totalAmount` now, the
 *   base of `checkTotalDeviation`
 * @throws when the config is invalid or has a key `ExecutionConfig` lacks
 *   (`maxGasBudget` included); when the jurisdiction refuses `legProofType`
 *   (`MultiProviderRequiredError`) or `legSigners` is below its floor; when the
 *   plan has two or more legs and `settlementRegistry` is zero; or when
 *   `maxGasUnits > 0n` cannot pay for the trade's Oracle and registry calls
 *   plus every leg at the cheapest qualified venue
 */
export function planExecution(
  totalAmount: bigint,
  jurisdictionId: JurisdictionId,
  submitter: Address,
  constraints: VenueConstraints,
  config?: Partial<ExecutionConfig>,
  referenceOut?: bigint,
): ExecutionPlan {
  const overrides: Partial<ExecutionConfig> = config ?? {};
  validateConfigKeys(overrides);
  const merged: ExecutionConfig = {
    ...DEFAULT_EXECUTION_CONFIG,
    ...overrides,
    splitConfig: {
      ...DEFAULT_SPLIT_CONFIG,
      ...overrides.splitConfig,
    },
  };
  validateExecutionConfig(merged);
  if (referenceOut !== undefined && referenceOut <= 0n) {
    throw new Error(`referenceOut must be > 0, got ${String(referenceOut)}`);
  }
  const { legProofType, legSigners } = resolveLegProof(
    jurisdictionId,
    merged.legProofType,
    merged.legSigners,
  );
  const resolved: ResolvedExecutionConfig = { ...merged, legProofType, legSigners };
  const overheadGas = constraints.overheadGas ?? DEFAULT_OVERHEAD_GAS;
  validateOverheadGas(overheadGas);

  const splitPlan = planSplit(totalAmount, jurisdictionId, submitter, resolved.splitConfig);
  const legs = splitPlan.subTrades.length;
  if (legs >= 2 && isAddressEqual(resolved.settlementRegistry, zeroAddress)) {
    throw new Error(
      `A ${String(legs)}-leg split needs a SettlementRegistry, but settlementRegistry is the zero ` +
        `address (none on this chain): raise splitConfig.splitThreshold to settle unsplit, or use ` +
        `a chain whose deployment has a SettlementRegistry`,
    );
  }
  const overhead = tradeOverheadGas(legs, overheadGas, legProofType);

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
    referenceOut,
    venueBudget,
    estimatedGas: assignments.reduce((sum, a) => sum + a.estimatedGas, overhead),
  };
}

/**
 * The total-deviation check before leg `k = received.length` (XIP-2 Execution
 * flow, rule 6): with `E_i = referenceOut * amount_i / totalAmount`, leg `k`
 * passes iff `(sum over i < k of (E_i - received[i]) + (E_k - quote)) * 10000
 * <= maxTotalDeviationBps * referenceOut`. When it fails, do not submit leg `k`
 * and abort the remaining legs.
 *
 * Disabled (always `true`) for a plan without `referenceOut`.
 *
 * @param received output received by each settled leg, legs `0..k-1` in index order
 * @param quote minimum output quoted for leg `k`
 * @throws when every leg is already settled
 */
export function checkTotalDeviation(
  plan: ExecutionPlan,
  received: readonly bigint[],
  quote: bigint,
): boolean {
  const k = received.length;
  if (k >= plan.subTrades.length) {
    throw new Error(
      `No leg ${String(k)} to check: the plan has ${String(plan.subTrades.length)} legs`,
    );
  }
  const referenceOut = plan.referenceOut;
  if (referenceOut === undefined) {
    return true;
  }

  let deviation = 0n;
  for (let i = 0; i <= k; i++) {
    const expected = (referenceOut * plan.subTrades[i].amount) / plan.totalAmount;
    deviation += expected - (i < k ? received[i] : quote);
  }
  return deviation * 10_000n <= BigInt(plan.config.maxTotalDeviationBps) * referenceOut;
}
