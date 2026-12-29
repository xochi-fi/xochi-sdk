import { describe, expect, it } from "vitest";
import { markRefusal, refusalWords, rowStatus, STEALTH_SEND_COPY } from "./copy.js";
import { shortUnits } from "./rows.js";

describe("refusal words", () => {
  it.each([
    ["temporarily_unavailable", STEALTH_SEND_COPY.tryLater],
    ["account_unsupported", STEALTH_SEND_COPY.cantSend],
    ["bundler_refused", STEALTH_SEND_COPY.cantSend],
    ["authorization_signature_required", STEALTH_SEND_COPY.cantSend],
    ["authorization_signature_invalid", STEALTH_SEND_COPY.cantSend],
    ["prepare_expired", STEALTH_SEND_COPY.cantSend],
    ["validation_failed", STEALTH_SEND_COPY.cantSend],
    ["announcement_invalid", STEALTH_SEND_COPY.cantPay],
    ["recipient_cannot_move_token", STEALTH_SEND_COPY.cantPay],
    ["destination_invalid", STEALTH_SEND_COPY.cantPay],
    ["chain_unsupported", STEALTH_SEND_COPY.cantSend],
    ["token_unsupported", STEALTH_SEND_COPY.cantSend],
    ["offline", STEALTH_SEND_COPY.offlineShort],
    ["daily_budget_exhausted", "Try tomorrow."],
  ] as const)("%s reads %s", (refusal, words) => {
    expect(refusalWords(refusal)).toBe(words);
  });
});

describe("refusal marks", () => {
  it("hold Try tomorrow until the next 00:00 UTC", () => {
    const at = Date.UTC(2026, 11, 23, 18, 30);
    const mark = markRefusal("daily_budget_exhausted", at);
    expect(mark.until).toBe(Date.UTC(2026, 11, 24));
    expect(rowStatus(mark, at)).toBe("Try tomorrow");
    expect(rowStatus(mark, Date.UTC(2026, 11, 24))).toBeNull();
  });

  it("never put Too small on the list for a fee refusal", () => {
    expect(rowStatus(markRefusal("fee_too_high"))).toBeNull();
  });
});

describe("amounts", () => {
  it.each([
    [1_234_567_890_123_456_789n, 18, "1.23456"],
    [20_000_000n, 6, "20"],
    [12_000n, 6, "0.012"],
    [1_999_999n, 18, "0.00000000000199999"],
    [123_456_789_000n, 6, "123456"],
    [1_234_567_890n, 0, "1234567890"],
  ])("shortens %s (%i decimals) to %s, rounding down", (amount, decimals, short) => {
    expect(shortUnits(amount, decimals)).toBe(short);
  });
});
