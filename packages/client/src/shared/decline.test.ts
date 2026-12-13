// Extracted from MIT-licensed @xochi/shared (Xochi Contributors, 2025-2026).
// See the package LICENSE.

import { describe, it, expect } from "vitest";
import {
  LIQUIDITY_HINT_BUCKETS_USD,
  PICK_DIFFERENT_PAIR,
  bucketLiquidityHintUsd,
  classifyDecline,
  supportedOriginSentence,
} from "./decline.js";

describe("classifyDecline", () => {
  it("uses caller-supplied origin guidance for an unsupported route", () => {
    const info = classifyDecline("unsupported_chain: pair not enabled", ["EURe"]);
    expect(info.category).toBe("route_unsupported");
    expect(info.message).toContain("EURe");
    expect(info.message).not.toContain("USDC");
    // Preserves the substring the frontend categorizer matches on.
    expect(info.message.toLowerCase()).toContain("not supported");
  });

  it("does not invent token support when origin guidance is unavailable", () => {
    for (const originTokens of [undefined, []]) {
      const info = classifyDecline("unsupported_chain", originTokens);
      expect(info.category).toBe("route_unsupported");
      expect(info.message).not.toMatch(/USDC|USDT|USDG/);
      expect(info.message).not.toContain("Send  ");
    }
  });

  // A schema rejection is not a route verdict. It used to answer a malformed
  // request with "Route not supported. Send USDC, USDT or USDG to a different
  // chain.", telling the caller to change tokens that were never the problem.
  // The offending field rides along in the response `detail`. See xochi#372.
  it("gives a validation_failed its own category, not route_unsupported", () => {
    const info = classifyDecline("validation_failed: signature: should be 130 character(s)", [
      "USDC",
      "USDT",
      "USDG",
    ]);
    expect(info.category).toBe("invalid_request");
    expect(info.message.toLowerCase()).not.toContain("not supported");
    expect(info.message).not.toContain("USDC");
  });

  // token_mismatch covers both a cross-token pair the solver does not offer and
  // a same-token route for a coin it cannot move between chains at par (ZCHF,
  // EURe). The old copy told the ZCHF user to "send that coin", i.e. exactly
  // what they were doing (xochi#673).
  it("normalizes a token_mismatch reject without blaming a coin change", () => {
    const info = classifyDecline(
      "token_mismatch: Requested token pair is not supported on this route",
      ["USDC", "USDT", "USDG"],
    );
    expect(info.category).toBe("route_unsupported");
    expect(info.message.toLowerCase()).not.toContain("keep the same coin");
    expect(info.message.toLowerCase()).not.toContain("send that coin");
    expect(info.message).not.toContain(supportedOriginSentence(["USDC", "USDT", "USDG"]));
    expect(info.message).toContain(PICK_DIFFERENT_PAIR);
    // Keeps the substring the frontend categorizer matches on.
    expect(info.message.toLowerCase()).toContain("not supported");
  });

  // Same-chain trades are live for allowlisted pairs, so this decline must not
  // say same-chain is unsupported, and must not fall into the generic branch
  // that tells the user to send USDC to a different chain (xochi#673).
  it("gives same_chain_unsupported its own copy, not the generic route one", () => {
    const info = classifyDecline("same_chain_unsupported: Same-chain swaps are not supported", [
      "USDC",
      "USDT",
      "USDG",
    ]);
    expect(info.category).toBe("route_unsupported");
    expect(info.message).not.toContain(supportedOriginSentence(["USDC", "USDT", "USDG"]));
    expect(info.message.toLowerCase()).not.toContain("same-chain swaps are not supported");
    expect(info.message.toLowerCase()).not.toContain("public");
    expect(info.message).toContain(PICK_DIFFERENT_PAIR);
    expect(info.message.toLowerCase()).toContain("not supported");
  });

  it("normalizes a below-minimum reject", () => {
    for (const reason of ["unprofitable", "amount below min fill", "order too small"]) {
      const info = classifyDecline(reason);
      expect(info.category).toBe("amount_too_small");
      expect(info.message.toLowerCase()).toContain("minimum");
    }
  });

  it("folds the live gas floor into a below-minimum reject (#754)", () => {
    const info = classifyDecline("unprofitable", undefined, undefined, 1.05);
    expect(info.category).toBe("amount_too_small");
    expect(info.message).toContain("$1.05");
    // Preserves the substring the frontend categorizer matches on.
    expect(info.message.toLowerCase()).toContain("minimum");
    // "minimum" must not fall through to the "too large" branch.
    expect(info.category).not.toBe("amount_too_large");
  });

  it("normalizes a below-minimum reject without a floor number", () => {
    const info = classifyDecline("unprofitable", undefined, undefined);
    expect(info.category).toBe("amount_too_small");
    expect(info.message.toLowerCase()).toContain("minimum");
    expect(info.message).not.toContain("$");
  });

  it("normalizes an above-maximum reject and folds in the exact cap", () => {
    const info = classifyDecline(
      "amount_above_maximum: Order amount exceeds the supported maximum",
      undefined,
      600,
    );
    expect(info.category).toBe("amount_too_large");
    expect(info.message).toContain("$600");
    // Preserves the substring the frontend categorizer matches on.
    expect(info.message.toLowerCase()).toContain("above the maximum");
    // "maximum" must not fall through to the "too small" branch.
    expect(info.category).not.toBe("amount_too_small");
  });

  it("formats a four-figure cap with a thousands separator", () => {
    const info = classifyDecline("amount_above_maximum", undefined, 2000);
    expect(info.message).toContain("$2,000");
  });

  it("normalizes an above-maximum reject without a cap number", () => {
    const info = classifyDecline("amount_above_maximum", undefined);
    expect(info.category).toBe("amount_too_large");
    expect(info.message.toLowerCase()).toContain("above the maximum");
    expect(info.message).not.toContain("$");
  });

  it("normalizes a no-liquidity reject", () => {
    const info = classifyDecline("no route found for this pair");
    expect(info.category).toBe("no_liquidity");
    expect(info.message).toBe("Not enough liquidity on this route right now.");
  });

  it("names what the route takes, bucketed, never the float (Riddler#1601)", () => {
    const info = classifyDecline("insufficient_liquidity", undefined, 7_325.5);
    expect(info).toEqual({
      category: "no_liquidity",
      message: "Not enough liquidity. Up to ~$5,000 on this route.",
    });
    expect(info.message).not.toContain("7,325");
    expect(classifyDecline("insufficient_liquidity", undefined, 73.25).message).toBe(
      "Not enough liquidity. Up to ~$50 on this route.",
    );
    expect(classifyDecline("insufficient_liquidity", undefined, 1).message).toBe(
      "Not enough liquidity. Up to ~$1 on this route.",
    );
  });

  it("says the route takes nothing at 0 (and under $1)", () => {
    for (const usd of [0, 0.42]) {
      expect(classifyDecline("insufficient_liquidity", undefined, usd)).toEqual({
        category: "no_liquidity",
        message: "No liquidity on this route. Try later.",
      });
    }
  });

  it("never suggests a privacy-mode switch in liquidity copy", () => {
    for (const usd of [undefined, 0, 1, 500, 100_000]) {
      const { message } = classifyDecline("insufficient_liquidity", undefined, usd);
      expect(message).not.toMatch(/public|stealth|private|shielded/i);
    }
  });

  it("buckets liquidity hints down on Riddler's #1601 ladder, 0 included", () => {
    expect([...LIQUIDITY_HINT_BUCKETS_USD]).toEqual([
      0, 1, 5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000,
    ]);
    const cases: [number | undefined, number | undefined][] = [
      [undefined, undefined],
      [Number.NaN, undefined],
      [Number.POSITIVE_INFINITY, undefined],
      [-1, undefined],
      [0, 0],
      [0.99, 0],
      [1, 1],
      [4.99, 1],
      [49.99, 25],
      [99.99, 50],
      [100, 100],
      [249.99, 100],
      [250, 250],
      [999, 500],
      [1_000, 1_000],
      [2_500, 2_500],
      [9_999, 5_000],
      [10_000, 10_000],
      [24_999, 10_000],
      [25_000, 25_000],
      [99_999, 50_000],
      [100_000, 100_000],
      [1e9, 100_000],
    ];
    for (const [usd, bucket] of cases)
      expect(bucketLiquidityHintUsd(usd), String(usd)).toBe(bucket);
    for (const bucket of LIQUIDITY_HINT_BUCKETS_USD) {
      expect(bucketLiquidityHintUsd(bucket)).toBe(bucket);
    }
  });

  it("normalizes an upstream auth failure before route matching", () => {
    const info = classifyDecline("unauthorized: Authentication required");
    expect(info.category).toBe("auth");
    expect(info.message.toLowerCase()).toContain("authentication required");
  });

  it("bounds an unrecognized reason and collapses whitespace", () => {
    const long = "weird\n\nreason ".repeat(40);
    const info = classifyDecline(long);
    expect(info.category).toBe("unknown");
    expect(info.message.length).toBeLessThanOrEqual(123); // 120 + "..."
    expect(info.message).not.toContain("\n");
  });

  it("returns a generic sentence for an empty reason", () => {
    expect(classifyDecline("").category).toBe("unknown");
    expect(classifyDecline("   ").message).toBe("This trade could not be quoted.");
  });
});
