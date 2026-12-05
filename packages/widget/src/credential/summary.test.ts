import { describe, expect, it } from "vitest";

import type { CredentialStatus } from "./flow.js";
import { credentialSummary, type CredentialSummaryInput } from "./summary.js";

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
      { state: "valid", recordedAt: 0, expiresAt: 90_000, renewDue: false },
      { statusError: "RPC down" },
    );
    expect(shown.summary).toMatch(/^Verified on Base Sepolia until t90000/);
    expect(shown.refreshError).toBe("Could not refresh: RPC down. Showing the status as of t1000.");
  });

  it("tells a revoked attestation apart from an expired one", () => {
    const revoked = at({ state: "revoked", recordedAt: 0, expiresAt: 90_000 });
    expect(revoked.summary).toBe("Your credential proof on Base Sepolia was revoked.");
    expect(revoked.summary).not.toMatch(/expired/);
    expect(revoked.action).toBe("Prove again");

    const expired = at({ state: "expired", recordedAt: 0, expiresAt: 500 });
    expect(expired.summary).toBe("Your credential proof expired t500.");
    expect(expired.action).toBe("Renew");
  });

  it("reports an attestation the Oracle holds not live for another reason", () => {
    expect(at({ state: "invalid", recordedAt: 0, expiresAt: 90_000 }).summary).toBe(
      "Your credential proof on Base Sepolia is not valid.",
    );
  });

  it("offers renewal only inside the window", () => {
    expect(at({ state: "valid", recordedAt: 0, expiresAt: 4_600, renewDue: true })).toMatchObject({
      action: "Renew",
      note: "Expires soon: renew to stay verified.",
    });
    expect(at({ state: "valid", recordedAt: 0, expiresAt: 90_000, renewDue: false })).toMatchObject(
      { action: null, note: null },
    );
  });

  it("offers a first proof when there is none", () => {
    expect(at({ state: "none" })).toMatchObject({
      summary: "No credential proof on Base Sepolia yet.",
      action: "Prove credential",
    });
  });
});
