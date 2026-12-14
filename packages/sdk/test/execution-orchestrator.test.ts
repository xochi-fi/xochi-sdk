/**
 * ExecutionOrchestrator unit tests -- pipeline composition and the XIP-2
 * vectors of xochi-fi/XIPs#9 at f3867e2 (venue routing R4-R7, S8, total
 * deviation, no split, plan validation P1-P4, end to end). The gas figures
 * follow `DEFAULT_OVERHEAD_GAS` as measured at ERC-8262 main 78eab2c
 * (`src/settlement-gas.ts`); the XIP's table moves with them in its follow-up.
 */

import { afterEach, describe, it, expect, vi } from "vitest";
import { zeroAddress } from "viem";
import {
  checkTotalDeviation,
  DEFAULT_EXECUTION_CONFIG,
  MAX_DIFFUSION_WINDOW,
  planExecution,
  type ExecutionConfig,
} from "../src/execution-orchestrator.js";
import { JURISDICTIONS } from "../src/constants.js";
import { MultiProviderRequiredError } from "../src/errors.js";
import { DEFAULT_OVERHEAD_GAS, tradeOverheadGas } from "../src/settlement-gas.js";
import { DEFAULT_GAS_ESTIMATES } from "../src/venue-router.js";
import type { VenueConstraints } from "../src/venue-router.js";

const ETH = 10n ** 18n;
const SUBMITTER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const REGISTRY = "0x04B9DA745E522fA9c763215b591C8bF3380c3Ab5" as const;
const { EU, US, UK, SG, UAE } = JURISDICTIONS;

/** XIP-2 Test Cases default: N = 5, amounts [90e18 x4, 90e18 + 3]. */
const XIP_TOTAL = 450n * ETH + 3n;
/** overhead(5), EU, 0x01: 3,218,000 + 5 * 3,428,300 (XIP-2 "Test Cases" shape). */
const OVERHEAD_5 = 20_359_500n;

const highTrust: VenueConstraints = {
  trustScore: 60,
  gasEstimates: DEFAULT_GAS_ESTIMATES,
};

const lowTrust: VenueConstraints = {
  trustScore: 10,
  gasEstimates: DEFAULT_GAS_ESTIMATES,
};

/** `planExecution` on a chain with a registry unless the config says otherwise. */
function plan(
  total: bigint,
  constraints: VenueConstraints = highTrust,
  config: Partial<ExecutionConfig> = {},
  referenceOut?: bigint,
  jurisdictionId: (typeof JURISDICTIONS)[keyof typeof JURISDICTIONS] = EU,
) {
  return planExecution(
    total,
    jurisdictionId,
    SUBMITTER,
    constraints,
    { settlementRegistry: REGISTRY, ...config },
    referenceOut,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("planExecution", () => {
  it("splits into sub-trades above threshold", () => {
    const p = plan(500n * ETH, highTrust, {
      splitConfig: { splitThreshold: 100n * ETH, maxSubTrades: 10, minSubTradeSize: 1n * ETH },
    });

    expect(p.subTrades).toHaveLength(5);
    const sum = p.subTrades.reduce((acc, st) => acc + st.amount, 0n);
    expect(sum).toBe(500n * ETH);
  });

  it("assigns venues based on trust score", () => {
    const p = plan(500n * ETH, highTrust, { venuePreference: ["shielded", "public"] });
    // Trust 60 qualifies for shielded, unlimited gas
    for (const st of p.subTrades) {
      expect(st.venue).toBe("shielded");
    }
  });

  // L1 stealth is open to all, so a low-trust plan lands on stealth. Only shielded (Aztec)
  // stays gated at Verified.
  it("plans stealth for low trust, shielded only when qualified", () => {
    const p = plan(500n * ETH, lowTrust, { venuePreference: ["shielded", "stealth", "public"] });
    for (const st of p.subTrades) {
      expect(st.venue).toBe("stealth");
    }

    const shieldedOnly = plan(500n * ETH, lowTrust, { venuePreference: ["shielded", "public"] });
    for (const st of shieldedOnly.subTrades) {
      expect(st.venue).toBe("public");
    }
  });

  it("applies diffusion window", () => {
    const p = plan(500n * ETH, highTrust, { diffusionWindow: 300 });
    const maxTs = Math.max(...p.subTrades.map((st) => st.targetTimestamp));
    expect(maxTs).toBeGreaterThan(0);
    expect(maxTs).toBeLessThanOrEqual(300);
  });

  it("sets all timestamps to 0 with no diffusion", () => {
    const p = plan(500n * ETH, highTrust, { diffusionWindow: 0 });
    for (const st of p.subTrades) {
      expect(st.targetTimestamp).toBe(0);
    }
  });

  it("returns single trade below threshold", () => {
    const p = plan(50n * ETH);
    expect(p.subTrades).toHaveLength(1);
    expect(p.subTrades[0].amount).toBe(50n * ETH);
  });

  it("defaults: unlimited gas, 100 bps total deviation, no registry, no referenceOut", () => {
    expect(DEFAULT_EXECUTION_CONFIG.maxGasUnits).toBe(0n);
    expect(DEFAULT_EXECUTION_CONFIG.maxTotalDeviationBps).toBe(100);
    expect(DEFAULT_EXECUTION_CONFIG.settlementRegistry).toBe(zeroAddress);
    const p = plan(XIP_TOTAL);
    expect(p.config.maxGasUnits).toBe(0n);
    expect(p.config.maxTotalDeviationBps).toBe(100);
    expect(p.venueBudget).toBe(0n);
    expect(p.referenceOut).toBeUndefined();
  });

  // -- Gas model --

  it("overhead(N) = 3,218,000 + 3,428,300 * N (0x01), 3,507,300 (0x07), 3,658,300 (0x09); one leg submitCompliance alone", () => {
    expect(tradeOverheadGas(1, DEFAULT_OVERHEAD_GAS, 0x01)).toBe(3_231_000n);
    expect(tradeOverheadGas(1, DEFAULT_OVERHEAD_GAS, 0x07)).toBe(3_310_000n);
    expect(tradeOverheadGas(1, DEFAULT_OVERHEAD_GAS, 0x09)).toBe(3_461_000n);
    for (let n = 2; n <= 16; n++) {
      expect(tradeOverheadGas(n, DEFAULT_OVERHEAD_GAS, 0x01)).toBe(
        3_218_000n + 3_428_300n * BigInt(n),
      );
      expect(tradeOverheadGas(n, DEFAULT_OVERHEAD_GAS, 0x07)).toBe(
        3_218_000n + 3_507_300n * BigInt(n),
      );
      expect(tradeOverheadGas(n, DEFAULT_OVERHEAD_GAS, 0x09)).toBe(
        3_218_000n + 3_658_300n * BigInt(n),
      );
    }
    expect(tradeOverheadGas(5, DEFAULT_OVERHEAD_GAS, 0x01)).toBe(OVERHEAD_5);
  });

  it("DEFAULT_OVERHEAD_GAS is the ERC-8262 main overhead table", () => {
    expect(DEFAULT_OVERHEAD_GAS).toEqual({
      submitCompliance: { 1: 3_231_000n, 7: 3_310_000n, 9: 3_461_000n },
      recordSubSettlement: 186_000n,
      registerTrade: 146_000n,
      submitPattern: 2_973_000n,
      finalizeTradeBase: 99_000n,
      finalizeTradePerLeg: 11_300n,
    });
  });

  it("R4: maxGasUnits = 21,259,500 -> leg 4 shielded, legs 0-3 public, total 21,019,500", () => {
    const p = plan(XIP_TOTAL, highTrust, {
      venuePreference: ["shielded", "public"],
      maxGasUnits: 21_259_500n,
    });
    expect(p.subTrades.map((st) => st.amount)).toEqual([
      90n * ETH,
      90n * ETH,
      90n * ETH,
      90n * ETH,
      90n * ETH + 3n,
    ]);
    expect(p.subTrades.map((st) => st.venue)).toEqual([
      "public",
      "public",
      "public",
      "public",
      "shielded",
    ]);
    expect(p.venueBudget).toBe(900_000n);
    expect(p.estimatedGas).toBe(21_019_500n);
  });

  it("R5: maxGasUnits = 20,684,500 -> all public, exactly on budget", () => {
    const p = plan(XIP_TOTAL, highTrust, {
      venuePreference: ["shielded", "public"],
      maxGasUnits: 20_684_500n,
    });
    expect(p.subTrades.map((st) => st.venue)).toEqual(Array(5).fill("public"));
    expect(p.estimatedGas).toBe(20_684_500n);
  });

  it("R6: maxGasUnits = 20,684,499 throws", () => {
    expect(() =>
      plan(XIP_TOTAL, highTrust, {
        venuePreference: ["shielded", "public"],
        maxGasUnits: 20_684_499n,
      }),
    ).toThrow("Venue gas budget 324999 is below 5 x 65000 = 325000 gas");
  });

  it("R7: a budget at or below the overhead (20,359,499 / 20,359,500) throws before routing", () => {
    for (const maxGasUnits of [20_359_499n, OVERHEAD_5]) {
      expect(() =>
        plan(XIP_TOTAL, highTrust, { venuePreference: ["shielded", "public"], maxGasUnits }),
      ).toThrow(`does not cover the Oracle and registry gas of a 5-leg trade (${OVERHEAD_5})`);
    }
  });

  it("caller-supplied overheadGas replaces the defaults", () => {
    const p = plan(XIP_TOTAL, {
      ...highTrust,
      overheadGas: {
        ...DEFAULT_OVERHEAD_GAS,
        submitCompliance: { ...DEFAULT_OVERHEAD_GAS.submitCompliance, 1: 3_500_000n },
      },
    });
    // 5 legs * 269,000 more per leg, venue gas 5 * 65,000 (public by default).
    expect(p.estimatedGas).toBe(OVERHEAD_5 + 5n * 269_000n + 325_000n);
  });

  it("rejects a negative or missing overheadGas field", () => {
    expect(() =>
      plan(XIP_TOTAL, {
        ...highTrust,
        overheadGas: { ...DEFAULT_OVERHEAD_GAS, registerTrade: -1n },
      }),
    ).toThrow("overheadGas.registerTrade must be a bigint >= 0");
    expect(() =>
      plan(XIP_TOTAL, {
        ...highTrust,
        overheadGas: { ...DEFAULT_OVERHEAD_GAS, submitCompliance: { 1: 1n } as never },
      }),
    ).toThrow("overheadGas.submitCompliance[7] must be a bigint >= 0");
  });

  // -- Plan validation (P1-P4) --

  it.each([
    [US, 0x01],
    [US, 0x07],
    [SG, 0x01],
    [SG, 0x07],
    [UAE, 0x01],
    [UAE, 0x07],
  ] as const)(
    "P1: jurisdiction %i refuses legProofType %i, split or not",
    (jurisdictionId, legProofType) => {
      for (const total of [XIP_TOTAL, 50n * ETH]) {
        let thrown: unknown;
        try {
          plan(total, highTrust, { legProofType }, undefined, jurisdictionId);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(MultiProviderRequiredError);
        expect((thrown as MultiProviderRequiredError).floor).toBe(2);
      }
    },
  );

  it("P2: US with legProofType unset -> 0x09; overhead(5) = 21,509,500", () => {
    const p = plan(XIP_TOTAL, highTrust, {}, undefined, US);
    expect(p.config.legProofType).toBe(0x09);
    expect(p.config.legSigners).toBe(2);
    expect(p.jurisdictionId).toBe(US);
    // all public, venue gas 5 * 65,000
    expect(p.estimatedGas).toBe(21_509_500n + 325_000n);
    // A budget sized for 0x01 legs does not cover 0x09 legs.
    expect(() => plan(XIP_TOTAL, highTrust, { maxGasUnits: 21_509_500n }, undefined, US)).toThrow(
      "does not cover the Oracle and registry gas of a 5-leg trade (21509500)",
    );
  });

  it.each([SG, UAE])("defaults to 0x09 in jurisdiction %i, 0x01 in EU and UK", (j) => {
    expect(plan(XIP_TOTAL, highTrust, {}, undefined, j).config.legProofType).toBe(0x09);
    expect(plan(XIP_TOTAL, highTrust, {}, undefined, EU).config.legProofType).toBe(0x01);
    expect(plan(XIP_TOTAL, highTrust, {}, undefined, UK).config.legProofType).toBe(0x01);
  });

  it("accepts 0x07 and 0x09 legs where the floor is 1", () => {
    expect(plan(XIP_TOTAL, highTrust, { legProofType: 0x07 }).config.legProofType).toBe(0x07);
    const p = plan(XIP_TOTAL, highTrust, { legProofType: 0x09 }, undefined, UK);
    expect(p.config.legSigners).toBe(1);
  });

  // Just-in-time 0x09 legs need M provider signatures each, within MAX_PROOF_AGE.
  it.each([1, 6, 2.5])("refuses legSigners = %s in US (floor 2, at most 5)", (legSigners) => {
    expect(() => plan(XIP_TOTAL, highTrust, { legSigners }, undefined, US)).toThrow(
      "jurisdiction 1 requires at least 2 provider signatures on every 0x09 leg, collected within " +
        "MAX_PROOF_AGE (3600s) of its submission, and the configured providers cannot meet it",
    );
  });

  it("accepts legSigners at or above the floor and refuses it on single-provider legs", () => {
    expect(plan(XIP_TOTAL, highTrust, { legSigners: 3 }, undefined, US).config.legSigners).toBe(3);
    expect(() => plan(XIP_TOTAL, highTrust, { legProofType: 0x01, legSigners: 1 })).toThrow(
      "legSigners applies to COMPLIANCE_MULTI_SIGNED (0x09) legs only",
    );
  });

  it("refuses a non-compliance legProofType", () => {
    expect(() => plan(XIP_TOTAL, highTrust, { legProofType: 0x02 as never })).toThrow(
      "legProofType must be a compliance type (0x01, 0x07, 0x09), got 2",
    );
  });

  it("P3: refuses N = 5 without a registry; N = 1 needs none", () => {
    expect(() => plan(XIP_TOTAL, highTrust, { settlementRegistry: zeroAddress })).toThrow(
      "A 5-leg split needs a SettlementRegistry, but settlementRegistry is the zero address",
    );
    expect(() => planExecution(XIP_TOTAL, EU, SUBMITTER, highTrust)).toThrow(
      "needs a SettlementRegistry",
    );
    const single = planExecution(100n * ETH, EU, SUBMITTER, highTrust);
    expect(single.subTrades).toHaveLength(1);
    expect(single.config.settlementRegistry).toBe(zeroAddress);
  });

  it("refuses a settlementRegistry that is not an address", () => {
    expect(() => plan(50n * ETH, highTrust, { settlementRegistry: "0x1234" })).toThrow(
      "settlementRegistry must be an address",
    );
  });

  // A JavaScript caller still passing the old field must not get an unlimited budget.
  it("P4: refuses the renamed maxGasBudget field", () => {
    expect(() =>
      plan(XIP_TOTAL, highTrust, { maxGasBudget: 1_000_000n } as Partial<ExecutionConfig>),
    ).toThrow("maxGasBudget was renamed to maxGasUnits");
  });

  it("refuses an unknown config key, such as a typo of maxGasUnits", () => {
    expect(() =>
      plan(XIP_TOTAL, highTrust, { maxGasUnit: 1_000_000n } as Partial<ExecutionConfig>),
    ).toThrow("Unknown ExecutionConfig key: maxGasUnit");
  });

  it("treats a null config as no overrides", () => {
    const p = planExecution(50n * ETH, EU, SUBMITTER, highTrust, null as never);
    expect(p.config.maxGasUnits).toBe(0n);
  });

  // -- No split, no registry --

  it("no split: 100e18 is one leg whose gas is 3,231,000 + venue gas", () => {
    const p = planExecution(100n * ETH, EU, SUBMITTER, highTrust);
    expect(p.subTrades).toHaveLength(1);
    expect(p.subTrades[0].amount).toBe(100n * ETH);
    expect(p.estimatedGas).toBe(3_231_000n + 65_000n);

    // A budget of exactly that fits; one less does not.
    expect(
      planExecution(100n * ETH, EU, SUBMITTER, highTrust, { maxGasUnits: 3_296_000n }).venueBudget,
    ).toBe(65_000n);
    expect(() =>
      planExecution(100n * ETH, EU, SUBMITTER, highTrust, { maxGasUnits: 3_295_999n }),
    ).toThrow("Venue gas budget 64999 is below 1 x 65000 = 65000 gas");
  });

  // -- End to end, steps 1-4 --

  it("end to end: 5 shielded legs, gas 22,359,500, scheduled inside the bounds", () => {
    const p = plan(XIP_TOTAL, highTrust, {
      venuePreference: ["shielded", "stealth"],
      maxGasUnits: 0n,
      diffusionWindow: 600,
    });
    expect(p.subTrades.map((st) => st.venue)).toEqual(Array(5).fill("shielded"));
    expect(p.estimatedGas).toBe(22_359_500n);
    const lo = [0, 122, 244, 367, 489];
    const hi = [110, 232, 355, 477, 599];
    p.subTrades.forEach((st, i) => {
      expect(st.targetTimestamp).toBeGreaterThanOrEqual(lo[i]);
      expect(st.targetTimestamp).toBeLessThanOrEqual(hi[i]);
    });
  });

  // -- Advisory schedule: planning never sleeps, sets a timer or returns a promise --

  it("plans synchronously without timers, even at MAX_DIFFUSION_WINDOW", () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    const p = plan(XIP_TOTAL, highTrust, { diffusionWindow: MAX_DIFFUSION_WINDOW });

    expect(p).not.toBeInstanceOf(Promise);
    expect(p.subTrades).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
  });

  // -- Validation --

  it("MAX_DIFFUSION_WINDOW is TRADE_TTL - MAX_PROOF_AGE = 601,200 s", () => {
    expect(MAX_DIFFUSION_WINDOW).toBe(601_200);
  });

  it("S8: rejects a diffusionWindow above MAX_DIFFUSION_WINDOW, accepts it exactly", () => {
    expect(() => plan(XIP_TOTAL, highTrust, { diffusionWindow: 601_201 })).toThrow(
      "diffusionWindow must be a finite number in [0, 601200] seconds",
    );
    expect(plan(XIP_TOTAL, highTrust, { diffusionWindow: 601_200 }).subTrades).toHaveLength(5);
  });

  it.each([-1, NaN, Infinity])("rejects diffusionWindow %s", (diffusionWindow) => {
    expect(() => plan(500n * ETH, highTrust, { diffusionWindow })).toThrow(
      "diffusionWindow must be a finite number in [0, 601200] seconds",
    );
  });

  it.each([0, 10_001, 1.5, NaN])("rejects maxSlippagePerSubTrade %s", (maxSlippagePerSubTrade) => {
    expect(() => plan(500n * ETH, highTrust, { maxSlippagePerSubTrade })).toThrow(
      "maxSlippagePerSubTrade must be an integer in [1, 10000] bps",
    );
  });

  it.each([0, 10_001, 1.5, NaN])("rejects maxTotalDeviationBps %s", (maxTotalDeviationBps) => {
    expect(() => plan(500n * ETH, highTrust, { maxTotalDeviationBps })).toThrow(
      "maxTotalDeviationBps must be an integer in [1, 10000] bps",
    );
  });

  it("rejects a negative maxGasUnits", () => {
    expect(() => plan(500n * ETH, highTrust, { maxGasUnits: -1n })).toThrow(
      "maxGasUnits must be a bigint >= 0",
    );
  });

  it("rejects empty venuePreference", () => {
    expect(() => plan(500n * ETH, highTrust, { venuePreference: [] })).toThrow(
      "venuePreference must not be empty",
    );
  });

  it("rejects a referenceOut that is not positive", () => {
    expect(() => plan(XIP_TOTAL, highTrust, {}, 0n)).toThrow("referenceOut must be > 0");
  });

  // -- End-to-end invariant --

  // Owner decision 2026-12-14: the planner caps at MAX_SUB_TRADES (16).
  it("never plans more than 16 legs, and refuses maxSubTrades above 16", () => {
    const p = plan(10_000n * ETH, highTrust, {
      splitConfig: { splitThreshold: 100n * ETH, maxSubTrades: 16, minSubTradeSize: 1n * ETH },
    });
    expect(p.subTrades).toHaveLength(16);
    expect(p.estimatedGas).toBe(tradeOverheadGas(16, DEFAULT_OVERHEAD_GAS, 0x01) + 16n * 65_000n);
    expect(() =>
      plan(10_000n * ETH, highTrust, {
        splitConfig: { splitThreshold: 100n * ETH, maxSubTrades: 17, minSubTradeSize: 1n * ETH },
      }),
    ).toThrow("maxSubTrades must be an integer in [2, 16] (MAX_SUB_TRADES), got 17");
  });

  it("sub-trade sum equals totalAmount regardless of config", () => {
    const configs: Partial<ExecutionConfig>[] = [
      { diffusionWindow: 0 },
      { diffusionWindow: 600 },
      { venuePreference: ["public"] },
      { splitConfig: { splitThreshold: 50n * ETH, maxSubTrades: 16, minSubTradeSize: 1n * ETH } },
    ];

    for (const cfg of configs) {
      const p = plan(500n * ETH, highTrust, cfg);
      const sum = p.subTrades.reduce((acc, st) => acc + st.amount, 0n);
      expect(sum).toBe(500n * ETH);
    }
  });
});

describe("checkTotalDeviation (XIP-2 Execution flow rule 6)", () => {
  // USDC, 6 decimals. E = [269,999,999,999 x4, 270,000,000,000].
  const REFERENCE_OUT = 1_350_000_000_000n;
  const p = plan(XIP_TOTAL, highTrust, { maxTotalDeviationBps: 100 }, REFERENCE_OUT);
  const received = [264_999_999_999n, 263_999_999_999n]; // shortfalls 5e9, 6e9

  it("records referenceOut on the plan", () => {
    expect(p.referenceOut).toBe(REFERENCE_OUT);
  });

  it("leg 2 quoted 266,999,999,999: cumulative 14e9 > 13.5e9, abort", () => {
    expect(checkTotalDeviation(p, received, 266_999_999_999n)).toBe(false);
  });

  it("leg 2 quoted 267,499,999,999: cumulative exactly 13.5e9, submit", () => {
    expect(checkTotalDeviation(p, received, 267_499_999_999n)).toBe(true);
    expect(checkTotalDeviation(p, received, 267_499_999_998n)).toBe(false);
  });

  it("uses E_4 = 270,000,000,000 for the remainder leg", () => {
    const atExpected = Array(4).fill(269_999_999_999n);
    expect(checkTotalDeviation(p, atExpected, 270_000_000_000n - 13_500_000_000n)).toBe(true);
    expect(checkTotalDeviation(p, atExpected, 270_000_000_000n - 13_500_000_001n)).toBe(false);
  });

  it("an earlier surplus offsets a later shortfall", () => {
    // +20e9 surplus on leg 0, then a 33.5e9 shortfall quoted for leg 1: net 13.5e9.
    expect(checkTotalDeviation(p, [289_999_999_999n], 236_499_999_999n)).toBe(true);
  });

  it("is disabled without referenceOut", () => {
    const noReference = plan(XIP_TOTAL);
    expect(checkTotalDeviation(noReference, [], 1n)).toBe(true);
  });

  it("refuses to check past the last leg", () => {
    expect(() => checkTotalDeviation(p, Array(5).fill(1n), 1n)).toThrow(
      "No leg 5 to check: the plan has 5 legs",
    );
  });
});
