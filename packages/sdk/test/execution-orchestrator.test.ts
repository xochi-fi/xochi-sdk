/**
 * ExecutionOrchestrator unit tests -- pipeline composition and the XIP-2
 * vectors (venue routing R4-R7, S8, total deviation, no split, end to end).
 */

import { afterEach, describe, it, expect, vi } from "vitest";
import {
  checkTotalDeviation,
  DEFAULT_EXECUTION_CONFIG,
  MAX_DIFFUSION_WINDOW,
  planExecution,
  type ExecutionConfig,
} from "../src/execution-orchestrator.js";
import { DEFAULT_OVERHEAD_GAS, tradeOverheadGas } from "../src/settlement-gas.js";
import { DEFAULT_GAS_ESTIMATES } from "../src/venue-router.js";
import type { VenueConstraints } from "../src/venue-router.js";

const ETH = 10n ** 18n;
const SUBMITTER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const EU = 0 as const;

/** XIP-2 Test Cases default: N = 5, amounts [90e18 x4, 90e18 + 3]. */
const XIP_TOTAL = 450n * ETH + 3n;
/**
 * overhead(5) with DEFAULT_OVERHEAD_GAS, regenerated from the pinned ERC-8262
 * snapshot (XIP-2 at XIPs#9 states 20,419,500 from an older one; the review's
 * M-3 fix). The routing vectors are XIP-2's, shifted by the same overhead.
 */
const OVERHEAD_5 = 20_427_500n;

const highTrust: VenueConstraints = {
  trustScore: 60,
  gasEstimates: DEFAULT_GAS_ESTIMATES,
};

const lowTrust: VenueConstraints = {
  trustScore: 10,
  gasEstimates: DEFAULT_GAS_ESTIMATES,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("planExecution", () => {
  it("splits into sub-trades above threshold", () => {
    const plan = planExecution(500n * ETH, EU, SUBMITTER, highTrust, {
      splitConfig: { splitThreshold: 100n * ETH, maxSubTrades: 10, minSubTradeSize: 1n * ETH },
    });

    expect(plan.subTrades).toHaveLength(5);
    const sum = plan.subTrades.reduce((acc, st) => acc + st.amount, 0n);
    expect(sum).toBe(500n * ETH);
  });

  it("assigns venues based on trust score", () => {
    const plan = planExecution(500n * ETH, EU, SUBMITTER, highTrust, {
      venuePreference: ["shielded", "public"],
    });

    // Trust 60 qualifies for shielded, unlimited gas
    for (const st of plan.subTrades) {
      expect(st.venue).toBe("shielded");
    }
  });

  // L1 stealth is open to all, so a low-trust plan lands on stealth. Only shielded (Aztec)
  // stays gated at Verified.
  it("plans stealth for low trust, shielded only when qualified", () => {
    const plan = planExecution(500n * ETH, EU, SUBMITTER, lowTrust, {
      venuePreference: ["shielded", "stealth", "public"],
    });

    for (const st of plan.subTrades) {
      expect(st.venue).toBe("stealth");
    }

    const shieldedOnly = planExecution(500n * ETH, EU, SUBMITTER, lowTrust, {
      venuePreference: ["shielded", "public"],
    });
    for (const st of shieldedOnly.subTrades) {
      expect(st.venue).toBe("public");
    }
  });

  it("applies diffusion window", () => {
    const plan = planExecution(500n * ETH, EU, SUBMITTER, highTrust, {
      diffusionWindow: 300,
    });

    // With diffusion, timestamps should span the window
    const maxTs = Math.max(...plan.subTrades.map((st) => st.targetTimestamp));
    expect(maxTs).toBeGreaterThan(0);
    expect(maxTs).toBeLessThanOrEqual(300);
  });

  it("sets all timestamps to 0 with no diffusion", () => {
    const plan = planExecution(500n * ETH, EU, SUBMITTER, highTrust, {
      diffusionWindow: 0,
    });

    for (const st of plan.subTrades) {
      expect(st.targetTimestamp).toBe(0);
    }
  });

  it("returns single trade below threshold", () => {
    const plan = planExecution(50n * ETH, EU, SUBMITTER, highTrust);

    expect(plan.subTrades).toHaveLength(1);
    expect(plan.subTrades[0].amount).toBe(50n * ETH);
  });

  it("defaults: unlimited gas, 100 bps total deviation, no referenceOut", () => {
    expect(DEFAULT_EXECUTION_CONFIG.maxGasUnits).toBe(0n);
    expect(DEFAULT_EXECUTION_CONFIG.maxTotalDeviationBps).toBe(100);
    const plan = planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust);
    expect(plan.config.maxGasUnits).toBe(0n);
    expect(plan.config.maxTotalDeviationBps).toBe(100);
    expect(plan.venueBudget).toBe(0n);
    expect(plan.referenceOut).toBeUndefined();
  });

  // -- Gas model --

  it("overhead(N) = 3,285,000 + 3,428,500 * N for N >= 2, submitCompliance alone for N = 1", () => {
    expect(tradeOverheadGas(1, DEFAULT_OVERHEAD_GAS)).toBe(3_248_000n);
    for (let n = 2; n <= 100; n++) {
      expect(tradeOverheadGas(n, DEFAULT_OVERHEAD_GAS)).toBe(3_285_000n + 3_428_500n * BigInt(n));
    }
    expect(tradeOverheadGas(5, DEFAULT_OVERHEAD_GAS)).toBe(OVERHEAD_5);
  });

  it("R4: maxGasUnits = overhead(5) + 900,000 -> leg 4 shielded, legs 0-3 public", () => {
    const plan = planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, {
      venuePreference: ["shielded", "public"],
      maxGasUnits: OVERHEAD_5 + 900_000n,
    });
    expect(plan.subTrades.map((st) => st.amount)).toEqual([
      90n * ETH,
      90n * ETH,
      90n * ETH,
      90n * ETH,
      90n * ETH + 3n,
    ]);
    expect(plan.subTrades.map((st) => st.venue)).toEqual([
      "public",
      "public",
      "public",
      "public",
      "shielded",
    ]);
    expect(plan.venueBudget).toBe(900_000n);
    expect(plan.estimatedGas).toBe(OVERHEAD_5 + 660_000n);
  });

  it("R5: maxGasUnits = overhead(5) + 325,000 -> all public, exactly on budget", () => {
    const plan = planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, {
      venuePreference: ["shielded", "public"],
      maxGasUnits: OVERHEAD_5 + 325_000n,
    });
    expect(plan.subTrades.map((st) => st.venue)).toEqual(Array(5).fill("public"));
    expect(plan.estimatedGas).toBe(OVERHEAD_5 + 325_000n);
  });

  it("R6: one gas unit short of 5 public legs throws", () => {
    expect(() =>
      planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, {
        venuePreference: ["shielded", "public"],
        maxGasUnits: OVERHEAD_5 + 324_999n,
      }),
    ).toThrow("Venue gas budget 324999 is below 5 x 65000 = 325000 gas");
  });

  it("R7: a budget at or below the overhead throws before routing", () => {
    for (const maxGasUnits of [OVERHEAD_5 - 1n, OVERHEAD_5]) {
      expect(() =>
        planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, {
          venuePreference: ["shielded", "public"],
          maxGasUnits,
        }),
      ).toThrow(`does not cover the Oracle and registry gas of a 5-leg trade (${OVERHEAD_5})`);
    }
  });

  it("caller-supplied overheadGas replaces the defaults", () => {
    const plan = planExecution(XIP_TOTAL, EU, SUBMITTER, {
      ...highTrust,
      overheadGas: { ...DEFAULT_OVERHEAD_GAS, submitCompliance: 3_500_000n },
    });
    // 5 legs * 252,000 more per leg, venue gas 5 * 65,000 (public by default).
    expect(plan.estimatedGas).toBe(OVERHEAD_5 + 5n * 252_000n + 325_000n);
  });

  it("rejects a negative overheadGas field", () => {
    expect(() =>
      planExecution(XIP_TOTAL, EU, SUBMITTER, {
        ...highTrust,
        overheadGas: { ...DEFAULT_OVERHEAD_GAS, registerTrade: -1n },
      }),
    ).toThrow("overheadGas.registerTrade must be a bigint >= 0");
  });

  // A JavaScript caller still passing the old field must not get an unlimited budget.
  it("refuses the renamed maxGasBudget field", () => {
    expect(() =>
      planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, {
        maxGasBudget: 1_000_000n,
      } as Partial<ExecutionConfig>),
    ).toThrow("maxGasBudget was renamed to maxGasUnits");
  });

  // -- No split, no registry --

  it("no split: 100e18 is one leg whose gas is submitCompliance + venue gas", () => {
    const plan = planExecution(100n * ETH, EU, SUBMITTER, highTrust);
    expect(plan.subTrades).toHaveLength(1);
    expect(plan.subTrades[0].amount).toBe(100n * ETH);
    expect(plan.estimatedGas).toBe(3_248_000n + 65_000n);

    // A budget of exactly that fits; one less does not.
    expect(
      planExecution(100n * ETH, EU, SUBMITTER, highTrust, { maxGasUnits: 3_313_000n }).venueBudget,
    ).toBe(65_000n);
    expect(() =>
      planExecution(100n * ETH, EU, SUBMITTER, highTrust, { maxGasUnits: 3_312_999n }),
    ).toThrow("Venue gas budget 64999 is below 1 x 65000 = 65000 gas");
  });

  // -- End to end, steps 1-4 --

  it("end to end: 5 shielded legs, gas 22,419,500, scheduled inside the bounds", () => {
    const plan = planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, {
      venuePreference: ["shielded", "stealth"],
      maxGasUnits: 0n,
      diffusionWindow: 600,
    });
    expect(plan.subTrades.map((st) => st.venue)).toEqual(Array(5).fill("shielded"));
    expect(plan.estimatedGas).toBe(OVERHEAD_5 + 2_000_000n);
    const lo = [0, 122, 244, 367, 489];
    const hi = [110, 232, 355, 477, 599];
    plan.subTrades.forEach((st, i) => {
      expect(st.targetTimestamp).toBeGreaterThanOrEqual(lo[i]);
      expect(st.targetTimestamp).toBeLessThanOrEqual(hi[i]);
    });
  });

  // -- Advisory schedule: planning never sleeps, sets a timer or returns a promise --

  it("plans synchronously without timers, even at MAX_DIFFUSION_WINDOW", () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    const plan = planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, {
      diffusionWindow: MAX_DIFFUSION_WINDOW,
    });

    expect(plan).not.toBeInstanceOf(Promise);
    expect(plan.subTrades).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
  });

  // -- Validation --

  it("MAX_DIFFUSION_WINDOW is TRADE_TTL - MAX_PROOF_AGE = 601,200 s", () => {
    expect(MAX_DIFFUSION_WINDOW).toBe(601_200);
  });

  it("S8: rejects a diffusionWindow above MAX_DIFFUSION_WINDOW, accepts it exactly", () => {
    expect(() =>
      planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, { diffusionWindow: 601_201 }),
    ).toThrow("diffusionWindow must be a finite number in [0, 601200] seconds");
    expect(
      planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, { diffusionWindow: 601_200 }).subTrades,
    ).toHaveLength(5);
  });

  it.each([-1, NaN, Infinity])("rejects diffusionWindow %s", (diffusionWindow) => {
    expect(() => planExecution(500n * ETH, EU, SUBMITTER, highTrust, { diffusionWindow })).toThrow(
      "diffusionWindow must be a finite number in [0, 601200] seconds",
    );
  });

  it.each([0, 10_001, 1.5, NaN])("rejects maxSlippagePerSubTrade %s", (maxSlippagePerSubTrade) => {
    expect(() =>
      planExecution(500n * ETH, EU, SUBMITTER, highTrust, { maxSlippagePerSubTrade }),
    ).toThrow("maxSlippagePerSubTrade must be an integer in [1, 10000] bps");
  });

  it.each([0, 10_001, 1.5, NaN])("rejects maxTotalDeviationBps %s", (maxTotalDeviationBps) => {
    expect(() =>
      planExecution(500n * ETH, EU, SUBMITTER, highTrust, { maxTotalDeviationBps }),
    ).toThrow("maxTotalDeviationBps must be an integer in [1, 10000] bps");
  });

  it("rejects a negative maxGasUnits", () => {
    expect(() => planExecution(500n * ETH, EU, SUBMITTER, highTrust, { maxGasUnits: -1n })).toThrow(
      "maxGasUnits must be a bigint >= 0",
    );
  });

  it("rejects empty venuePreference", () => {
    expect(() =>
      planExecution(500n * ETH, EU, SUBMITTER, highTrust, {
        venuePreference: [],
      }),
    ).toThrow("venuePreference must not be empty");
  });

  it("rejects a referenceOut that is not positive", () => {
    expect(() => planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust, {}, 0n)).toThrow(
      "referenceOut must be > 0",
    );
  });

  // -- End-to-end invariant --

  it("sub-trade sum equals totalAmount regardless of config", () => {
    const configs: Partial<ExecutionConfig>[] = [
      { diffusionWindow: 0 },
      { diffusionWindow: 600 },
      { venuePreference: ["public"] },
      { splitConfig: { splitThreshold: 50n * ETH, maxSubTrades: 20, minSubTradeSize: 1n * ETH } },
    ];

    for (const cfg of configs) {
      const plan = planExecution(500n * ETH, EU, SUBMITTER, highTrust, cfg);
      const sum = plan.subTrades.reduce((acc, st) => acc + st.amount, 0n);
      expect(sum).toBe(500n * ETH);
    }
  });
});

describe("checkTotalDeviation (XIP-2 Execution flow rule 6)", () => {
  // USDC, 6 decimals. E = [269,999,999,999 x4, 270,000,000,000].
  const REFERENCE_OUT = 1_350_000_000_000n;
  const plan = planExecution(
    XIP_TOTAL,
    EU,
    SUBMITTER,
    highTrust,
    { maxTotalDeviationBps: 100 },
    REFERENCE_OUT,
  );
  const received = [264_999_999_999n, 263_999_999_999n]; // shortfalls 5e9, 6e9

  it("records referenceOut on the plan", () => {
    expect(plan.referenceOut).toBe(REFERENCE_OUT);
  });

  it("leg 2 quoted 266,999,999,999: cumulative 14e9 > 13.5e9, abort", () => {
    expect(checkTotalDeviation(plan, received, 266_999_999_999n)).toEqual({
      withinBound: false,
      deviation: 14_000_000_000n,
      maxDeviation: 13_500_000_000n,
    });
  });

  it("leg 2 quoted 267,499,999,999: cumulative exactly 13.5e9, submit", () => {
    expect(checkTotalDeviation(plan, received, 267_499_999_999n)).toEqual({
      withinBound: true,
      deviation: 13_500_000_000n,
      maxDeviation: 13_500_000_000n,
    });
  });

  it("uses E_4 = 270,000,000,000 for the remainder leg", () => {
    const atExpected = [269_999_999_999n, 269_999_999_999n, 269_999_999_999n, 269_999_999_999n];
    expect(checkTotalDeviation(plan, atExpected, 270_000_000_000n).deviation).toBe(0n);
  });

  it("an earlier surplus offsets a later shortfall", () => {
    const result = checkTotalDeviation(plan, [289_999_999_999n], 249_999_999_999n);
    expect(result.deviation).toBe(0n);
    expect(result.withinBound).toBe(true);
  });

  it("refuses a plan without referenceOut", () => {
    const noReference = planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust);
    expect(() => checkTotalDeviation(noReference, [], 1n)).toThrow("The plan has no referenceOut");
  });

  it("refuses to check past the last leg", () => {
    expect(() => checkTotalDeviation(plan, Array(5).fill(1n), 1n)).toThrow(
      "No leg 5 to check: the plan has 5 legs",
    );
  });
});
