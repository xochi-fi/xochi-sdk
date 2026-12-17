import { describe, expect, it } from "vitest";

import type { CredentialStatus } from "./flow.js";
import { CREDENTIAL_REFUSAL_CODES, type CredentialRefusal } from "./request.js";
import {
  credentialRefusalNotice,
  credentialSummary,
  proofNoun,
  type CredentialSummaryInput,
} from "./summary.js";

const PIH = `0x${"ab".repeat(32)}` as const;

const base: CredentialSummaryInput = {
  refused: false,
  status: undefined,
  statusError: null,
  checkedAt: 1_000,
  network: "Base Sepolia",
  formatTime: (seconds) => `t${String(seconds)}`,
};

const at = (status: CredentialStatus, change: Partial<CredentialSummaryInput> = {}) =>
  credentialSummary({ ...base, status, ...change });

describe("credentialSummary", () => {
  it("refuses a host-relayed wallet before anything else", () => {
    expect(credentialSummary({ ...base, refused: true, statusError: "boom" })).toMatchObject({
      action: null,
      refreshError: null,
      summary: expect.stringMatching(/wallet connected in the widget/) as unknown,
    });
  });

  it("shows a first-load failure as the summary with the error to retry", () => {
    expect(credentialSummary({ ...base, statusError: "RPC down" })).toEqual({
      summary: "Could not check your credential.",
      note: null,
      refreshError: "RPC down",
      action: null,
    });
  });

  it("keeps a failed refresh visible after the first load", () => {
    const shown = at(
      {
        state: "valid",
        recordedAt: 0,
        publicInputsHash: PIH,
        proofHash: PIH,
        expiresAt: 90_000,
        renewDue: false,
      },
      { statusError: "RPC down" },
    );
    expect(shown.summary).toMatch(/^Verified on Base Sepolia until t90000/);
    expect(shown.refreshError).toBe("Could not refresh: RPC down. Showing the status as of t1000.");
  });

  it("tells a revoked attestation apart from an expired one", () => {
    const revoked = at({
      state: "revoked",
      recordedAt: 0,
      publicInputsHash: PIH,
      proofHash: PIH,
      expiresAt: 90_000,
    });
    expect(revoked.summary).toBe("Your credential proof on Base Sepolia was revoked.");
    expect(revoked.summary).not.toMatch(/expired/);
    expect(revoked.action).toBe("Prove credential again");

    const expired = at({
      state: "expired",
      recordedAt: 0,
      publicInputsHash: PIH,
      proofHash: PIH,
      expiresAt: 500,
    });
    expect(expired.summary).toBe("Your credential proof expired t500.");
    expect(expired.action).toBe("Renew");
  });

  it("reports an attestation the Oracle holds not live for another reason", () => {
    expect(
      at({
        state: "invalid",
        recordedAt: 0,
        publicInputsHash: PIH,
        proofHash: PIH,
        expiresAt: 90_000,
      }).summary,
    ).toBe("Your credential proof on Base Sepolia is not valid.");
  });

  it("offers renewal any time, with the soon-to-expire note only inside the window", () => {
    expect(
      at({
        state: "valid",
        recordedAt: 0,
        publicInputsHash: PIH,
        proofHash: PIH,
        expiresAt: 4_600,
        renewDue: true,
      }),
    ).toMatchObject({
      action: "Renew",
      note: "Expires soon: renew to stay verified.",
    });
    expect(
      at({
        state: "valid",
        recordedAt: 0,
        publicInputsHash: PIH,
        proofHash: PIH,
        expiresAt: 90_000,
        renewDue: false,
      }),
    ).toMatchObject({ action: "Renew", note: null });
  });

  it("offers a first proof when there is none", () => {
    expect(at({ state: "none" })).toMatchObject({
      summary: "No credential proof on Base Sepolia yet.",
      action: "Prove credential",
    });
  });

  it("names the chosen proof: 0x09 is compliance with its M of N", () => {
    const proof = proofNoun(9, 2, 3);
    expect(at({ state: "none" }, { proof })).toMatchObject({
      summary: "No compliance proof on Base Sepolia yet.",
      action: "Prove compliance (2 of 3)",
    });
    expect(
      at(
        {
          state: "revoked",
          recordedAt: 0,
          publicInputsHash: PIH,
          proofHash: PIH,
          expiresAt: 90_000,
        },
        { proof },
      ),
    ).toMatchObject({
      summary: "Your compliance proof on Base Sepolia was revoked.",
      note: "Prove your compliance again to be verified.",
      action: "Prove compliance (2 of 3) again",
    });
    expect(credentialSummary({ ...base, proof, statusError: "RPC down" }).summary).toBe(
      "Could not check your compliance.",
    );
    expect(proofNoun(4, 2, 3)).toEqual({ noun: "credential", label: "credential" });
  });
});

describe("credentialRefusalNotice", () => {
  const NOW = 1_000_000_000;
  const notice = (
    code: CredentialRefusal["code"],
    retryAfterMs: number | null = null,
    status = 429,
  ) =>
    credentialRefusalNotice({
      refusal: { status, code, rawCode: null, message: "m", retryAfterSeconds: null },
      retryAtMs: retryAfterMs === null ? null : NOW + retryAfterMs,
      nowMs: NOW,
      network: "Base Sepolia",
      formatTime: (seconds) => `t${String(seconds)}`,
    });

  it("says what happened and when to retry (also for the action), with a support line", () => {
    expect(notice("RATE_LIMITED_IP_DAILY_NEW_HOLDER", 3_600_000)).toEqual({
      message: "Daily limit reached on your network. Try again tomorrow.",
      detail: "Daily limit · RATE_LIMITED_IP_DAILY_NEW_HOLDER · HTTP 429",
      tone: "wait",
      retry: "after t1003620",
    });
    // The busy queue's Retry-After is 5 s.
    expect(notice("ISSUER_BUSY", 5_000, 503)).toMatchObject({
      message: "The credential service is busy; try again in a few seconds.",
      retry: "in a few seconds",
    });
    // Without a retry time the sentence says when.
    expect(notice("ISSUER_BUSY", null, 503)).toMatchObject({
      message: "The credential service is busy; try again in a few seconds.",
      retry: null,
    });
    expect(notice("RATE_LIMITED_GLOBAL", 60_000).retry).toBe("in a minute");
    // A retry time already past is no wait.
    expect(notice("RATE_LIMITED_IP", -1_000).retry).toBeNull();
  });

  it("is yellow for waits and red only for refusals no retry can fix", () => {
    const hard = [
      "BAD_SIGNATURE",
      "WRONG_DEPLOYMENT",
      "ORIGIN_NOT_ALLOWED",
      "NOT_FOUND",
      "CLIENT_ADDRESS_MISSING",
      "MALFORMED",
      "WORLD_ID_ALREADY_USED",
      "WORLD_ID_REQUIRED",
    ];
    const codes = [...CREDENTIAL_REFUSAL_CODES, "RATE_LIMITED", "UNKNOWN"] as const;
    for (const code of codes) {
      expect(notice(code).tone, code).toBe(hard.includes(code) ? "hard" : "wait");
    }
  });

  it("rounds a retry clock time up to the next minute, never early", () => {
    // 15:05:01 must read 15:06, not 15:05 (the panel shows hours and minutes).
    const at = (offsetMs: number) =>
      credentialRefusalNotice({
        refusal: {
          status: 429,
          code: "RATE_LIMITED_IP",
          rawCode: null,
          message: "",
          retryAfterSeconds: null,
        },
        retryAtMs: NOW + offsetMs,
        nowMs: NOW,
        network: "Base Sepolia",
        formatTime: (seconds) => `t${String(seconds)}`,
      }).retry;
    // NOW is 1_000_000 s; 1_000_000 + 121 s rounds up to 1_000_140 (a minute boundary).
    expect(at(121_000)).toBe("after t1000140");
    // A whole minute stays as it is.
    expect(at(140_000)).toBe("after t1000140");
    // Sub-second remainders round up too.
    expect(at(140_001)).toBe("after t1000200");
  });

  it("keeps every message concise, without a support tail", () => {
    const codes = [...CREDENTIAL_REFUSAL_CODES, "RATE_LIMITED", "UNKNOWN"] as const;
    for (const code of codes) {
      const { message } = notice(code, 600_000);
      expect(
        message.split(/[.!?](\s|$)/).filter((part) => part.trim() !== "").length,
        code,
      ).toBeLessThanOrEqual(2);
      expect(message, code).not.toMatch(/support|operator|contact/i);
      expect(message.length, code).toBeLessThanOrEqual(80);
    }
  });

  it("has plain-language copy for every code, legacy and unknown ones included", () => {
    const codes = [...CREDENTIAL_REFUSAL_CODES, "RATE_LIMITED", "UNKNOWN"] as const;
    const messages = codes.map((code) => notice(code).message);
    for (const [index, message] of messages.entries()) {
      expect(message, codes[index]).toMatch(/^[A-Z].*\.$/);
      expect(message, codes[index]).not.toMatch(/_|undefined|null|\(\d{3}\)/);
    }
    // One message per code: none is a copy of another.
    expect(new Set(messages).size).toBe(codes.length);
  });

  it("names the retry time for every rate limit, in the sentence and for the action", () => {
    for (const code of CREDENTIAL_REFUSAL_CODES.filter((c) => c.startsWith("RATE_LIMITED"))) {
      const shown = notice(code, 600_000);
      expect(shown.retry, code).toBe("after t1000620");
      if (code === "RATE_LIMITED_IP_DAILY_NEW_HOLDER") {
        expect(shown.message, code).toBe(
          "Daily limit reached on your network. Try again tomorrow.",
        );
      } else if (code === "RATE_LIMITED_IP") {
        expect(shown.message, code).toMatch(/\. Try again at t1000620\.$/);
      } else {
        expect(shown.message, code).toMatch(/; try again after t1000620\.$/);
      }
    }
  });

  it("labels every code in the support line, ahead of the raw code", () => {
    const codes = [...CREDENTIAL_REFUSAL_CODES, "RATE_LIMITED", "UNKNOWN"] as const;
    for (const code of codes) {
      expect(notice(code).detail, code).toMatch(new RegExp(`^[A-Z][a-z ]+ · ${code} · HTTP 429$`));
    }
  });

  it("keeps an unknown code verbatim in the detail line", () => {
    expect(
      credentialRefusalNotice({
        refusal: {
          status: 429,
          code: "UNKNOWN",
          rawCode: "RATE_LIMITED_MOON",
          message: "",
          retryAfterSeconds: null,
        },
        retryAtMs: null,
        nowMs: NOW,
        network: "Base Sepolia",
        formatTime: String,
      }),
    ).toEqual({
      message: "The credential service refused the request; try again later.",
      detail: "Refused · RATE_LIMITED_MOON · HTTP 429",
      tone: "wait",
      retry: null,
    });
  });
});
