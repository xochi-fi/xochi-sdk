import { describe, it, expect } from "vitest";
import { describeSwapState } from "./swapStatusCopy.js";

describe("describeSwapState", () => {
  it("returns null for pre-submit states that never show in the settled feed", () => {
    for (const s of ["idle", "pending", "quoting", "quoted", "signing"] as const) {
      expect(describeSwapState(s)).toBeNull();
    }
  });

  it("frames a pulled/executing order as 'payment received', not a dead spinner", () => {
    const copy = describeSwapState("executing", { substatus: "pulled" });
    expect(copy?.tone).toBe("progress");
    expect(copy?.headline).toMatch(/payment received/i);
    expect(copy?.detail).toBeUndefined();
  });

  it.each(["awaiting_deposit", "signing", "executing"] as const)(
    "shows only waiting copy while %s has no confirmed payment",
    (status) => {
      expect(
        describeSwapState(status, {
          elapsedMs: 800_000,
          expectedFillSeconds: 30,
          rampRecovery: true,
        }),
      ).toEqual({ tone: "progress", headline: "Waiting for payment." });
    },
  );

  it("keeps the age-based support path for a funded row with no local clock", () => {
    const input = { elapsedMs: 700_000, expectedFillSeconds: 30 };
    expect(describeSwapState("settling", input)?.detail).toBe(
      "Still settling. Need help? hello@xochi.fi",
    );
  });

  it.each([{ hasSettlementReceipt: true }, { substatus: "filled" }])(
    "gives settlement evidence precedence on an executing row",
    (proof) => {
      const copy = describeSwapState("executing", { ...proof, elapsedMs: 700_000 });
      expect(copy?.headline).toBe("Payment received -- settling");
      expect(copy?.detail).toBeUndefined();
    },
  );

  it("names the destination chain while settling", () => {
    expect(describeSwapState("settling", { destChainName: "Arbitrum" })?.headline).toBe(
      "Settling on Arbitrum",
    );
  });

  it("uses factual progress once the confirmed fill passes the fallback threshold", () => {
    const copy = describeSwapState("settling", {
      destChainName: "Arbitrum",
      fillElapsedMs: 120_000,
    });
    expect(copy?.detail).toBe("This is taking longer than usual.");
  });

  it("shows the quote’s fill bound before the slow threshold", () => {
    const copy = describeSwapState("settling", {
      destChainName: "Arbitrum",
      fillElapsedMs: 20_000,
      expectedFillSeconds: 30,
    });
    expect(copy?.detail).toBe("Est. 30s");
  });

  it("drops the estimate once its window expires", () => {
    expect(
      describeSwapState("settling", { expectedFillSeconds: 30, fillElapsedMs: 31_000 })?.detail,
    ).toBe("This is taking longer than usual.");
  });

  it("uses the fill clock for a longer quote window even after a long deposit wait", () => {
    const input = { expectedFillSeconds: 120, elapsedMs: 800_000 };
    expect(describeSwapState("settling", { ...input, fillElapsedMs: 100_000 })?.detail).toBe(
      "Est. 120s",
    );
    expect(describeSwapState("settling", { ...input, fillElapsedMs: 121_000 })?.detail).toMatch(
      /taking longer than usual/i,
    );
  });

  it("omits an estimate above the 600-second display ceiling or without observed fill progress", () => {
    expect(
      describeSwapState("settling", { expectedFillSeconds: 601, fillElapsedMs: 0 })?.detail,
    ).toBeUndefined();
    expect(describeSwapState("executing", { expectedFillSeconds: 30 })?.detail).toBeUndefined();
  });

  it("omits the quote's fill bound before deposit and after delivery", () => {
    const quote = { expectedFillSeconds: 30 };
    expect(describeSwapState("awaiting_deposit", quote)?.detail).toBeUndefined();
    expect(
      describeSwapState("settling", { ...quote, substatus: "filled" })?.detail,
    ).toBeUndefined();
  });

  it("drops the open-ended reassurance for an actionable line once clearly stuck", () => {
    const copy = describeSwapState("settling", {
      destChainName: "Arbitrum",
      fillElapsedMs: 700_000,
    });
    expect(copy?.detail).toMatch(/hello@xochi\.fi/i);
    expect(copy?.detail).not.toMatch(/taking longer than usual/i);
  });

  it("never escalates to the stuck/slow copy once a fill receipt has landed (#255/#268)", () => {
    // Same elapsed time as the stuck case above, but the public fill receipt is
    // on-chain -- the order is settled, so it must not read "still settling, email us".
    const copy = describeSwapState("settling", {
      destChainName: "Arbitrum",
      fillElapsedMs: 700_000,
      hasSettlementReceipt: true,
    });
    expect(copy?.detail).toBeUndefined();
  });

  it("keeps refunded distinct from failed", () => {
    expect(describeSwapState("refunded")?.tone).toBe("refund");
    expect(describeSwapState("failed")?.tone).toBe("error");
    expect(describeSwapState("completed")?.tone).toBe("success");
  });
});

describe("describeSwapState: substatus as a delivery signal (xochi#376)", () => {
  it("never escalates to the stuck copy once the solver reports the leg filled", () => {
    // The live failure this guards: Riddler holds top-level `settling` with
    // `substatus: filled` for hours and reports no fill hash. Without this the
    // feed told the user to email support about a swap that had already landed.
    const copy = describeSwapState("settling", {
      destChainName: "Ethereum",
      fillElapsedMs: 700_000,
      substatus: "filled",
    });
    expect(copy?.detail).toBeUndefined();
  });

  it("still escalates while the leg is only filling, not filled", () => {
    const copy = describeSwapState("settling", {
      destChainName: "Ethereum",
      fillElapsedMs: 700_000,
      substatus: "filling",
    });
    expect(copy?.detail).toMatch(/hello@xochi\.fi/i);
  });
});

describe("describeSwapState: a delivered order still gets a support path (xochi#376)", () => {
  it("escalates accurately rather than silently once a delivered order is long overdue", () => {
    // The incident: funds delivered to a stealth address, claim never becomes
    // possible. Suppressing every escalation would leave the user waiting calmly
    // forever with nowhere to go. Deliberately far past the 10-minute window that
    // #255/#268 suppresses, so a swap that finalizes shortly after delivery is
    // still never sent to support.
    const copy = describeSwapState("settling", {
      destChainName: "Ethereum",
      elapsedMs: 4_000_000,
      substatus: "filled",
    });
    expect(copy?.detail).toMatch(/Funds arrived/i);
    expect(copy?.detail).toMatch(/hello@xochi\.fi/i);
    // ...but never the untrue "still settling" claim.
    expect(copy?.detail).not.toMatch(/still settling/i);
  });

  it("stays quiet about support while a delivered order is merely slow", () => {
    for (const elapsedMs of [120_000, 700_000]) {
      const copy = describeSwapState("settling", {
        destChainName: "Ethereum",
        elapsedMs,
        substatus: "filled",
      });
      expect(copy?.detail).toBeUndefined();
    }
  });
});

describe("describeSwapState: a shielded payout waiting on the recipient", () => {
  it("says the Aztec payment is made and the recipient's receipt is next", () => {
    const copy = describeSwapState("settling", {
      destChainName: "Aztec",
      elapsedMs: 20_000,
      substatus: "awaiting_recipient",
    });
    expect(copy).toEqual({
      tone: "progress",
      headline: "Shielded payout sent. Waiting for the recipient to confirm receipt.",
    });
  });

  // Only the recipient's receipt clears it, so time alone never sends the payer
  // to support, however long the recipient takes.
  it("never escalates to support while waiting", () => {
    for (const elapsedMs of [700_000, 4_000_000, 86_400_000]) {
      const copy = describeSwapState("settling", {
        destChainName: "Aztec",
        elapsedMs,
        substatus: "awaiting_recipient",
      });
      expect(copy?.headline).toBe(
        "Shielded payout sent. Waiting for the recipient to confirm receipt.",
      );
      expect(copy?.detail).toBeUndefined();
    }
  });

  // The history poll keeps the marker on a completed read that carries none.
  it("reads complete once the receipt completes it, marker or not", () => {
    expect(describeSwapState("completed", { substatus: "awaiting_recipient" })).toEqual({
      tone: "success",
      headline: "Complete",
    });
  });
});
