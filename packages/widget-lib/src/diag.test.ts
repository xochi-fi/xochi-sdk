import { describe, expect, it } from "vitest";
import {
  DIAG_AMOUNT_BUCKETS,
  DIAG_ONCHAIN_CODES,
  DIAG_CODES,
  DIAG_STAGES,
  RAMP_RECOVERY_CODES,
  diagAmountBucket,
  toDiagFailureEvent,
} from "./index.js";

describe("diag vocabulary", () => {
  it("buckets USD values by range, never passing the value through", () => {
    expect(DIAG_AMOUNT_BUCKETS).toEqual(["lt10", "10_100", "100_1k", "1k_10k", "gt10k"]);
    expect([0, 9.99, 10, 99.99, 100, 999, 1_000, 9_999, 10_000, 1e9].map(diagAmountBucket)).toEqual(
      [0, 0, 1, 1, 2, 2, 3, 3, 4, 4],
    );
    for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY, null, undefined])
      expect(diagAmountBucket(value)).toBeUndefined();
  });

  it("is closed, lowercase snake case, and covers every ramp recovery code", () => {
    for (const code of DIAG_CODES) expect(code).toMatch(/^[a-z][a-z_]*$/);
    expect(new Set(DIAG_CODES).size).toBe(DIAG_CODES.length);
    for (const code of RAMP_RECOVERY_CODES) expect(DIAG_CODES).toContain(code);
    for (const stages of Object.values(DIAG_STAGES))
      for (const stage of stages) expect(stage).toMatch(/^[a-z][a-z_]*$/);
  });

  it("rebuilds an event from checked fields only", () => {
    const event = {
      name: "diag:failure",
      kind: "failure",
      flow: "send",
      stage: "confirm",
      code: "reverted",
    };
    const rebuilt = toDiagFailureEvent(event);
    expect(rebuilt).toEqual(event);
    expect(rebuilt).not.toBe(event);
    expect(toDiagFailureEvent({ ...event, chainId: "8453" })).toBeNull();
    expect(toDiagFailureEvent({ ...event, extra: undefined })).toBeNull();
    expect(toDiagFailureEvent({ ...event, flow: "__proto__" })).toBeNull();
    expect(toDiagFailureEvent(null)).toBeNull();
  });
});

describe("on-chain-visible codes", () => {
  it("carry no chain and no range", () => {
    for (const code of DIAG_ONCHAIN_CODES) {
      expect(DIAG_CODES).toContain(code);
      const base = { name: "diag:failure", kind: "failure", flow: "swap", stage: "settle", code };
      expect(toDiagFailureEvent(base)).toEqual(base);
      expect(toDiagFailureEvent({ ...base, chainId: 8453 })).toBeNull();
      expect(toDiagFailureEvent({ ...base, amountBucket: 2 })).toBeNull();
    }
  });
});
