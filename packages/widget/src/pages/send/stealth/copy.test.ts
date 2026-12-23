import { describe, expect, it } from "vitest";
import { refusalWords, STEALTH_SEND_COPY } from "./copy.js";

describe("refusal words", () => {
  it.each([
    ["temporarily_unavailable", STEALTH_SEND_COPY.tryLater],
    ["account_unsupported", STEALTH_SEND_COPY.cantSend],
    ["bundler_refused", STEALTH_SEND_COPY.cantSend],
    ["authorization_signature_required", STEALTH_SEND_COPY.cantSend],
    ["authorization_signature_invalid", STEALTH_SEND_COPY.cantSend],
    ["prepare_expired", STEALTH_SEND_COPY.cantSend],
    ["validation_failed", STEALTH_SEND_COPY.cantSend],
    ["announcement_invalid", STEALTH_SEND_COPY.cantSend],
  ] as const)("%s reads %s", (refusal, words) => {
    expect(refusalWords(refusal)).toBe(words);
  });
});
