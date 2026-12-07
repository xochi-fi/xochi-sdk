/**
 * The Trust row's states from real data shapes: a status as the Oracle read
 * returns it (`CredentialStatus`), a record as decoded from the recording
 * transaction (`ReceiptRecord`), and providers parsed from deploy settings
 * with ERC-8262's own address file. Valid, expiring at the 2 h boundary,
 * none, and a valid read that has since run out (expired to none).
 */

import { describe, expect, it } from "vitest";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import type { CredentialStatus } from "./flow.js";
import type { ReceiptRecord } from "./receipt.js";
import { parseCredentialProofSettings } from "./settings.js";
import { EXPIRING_SECONDS, tierFee, trustRowView } from "./trustRowState.js";

const HASH = `0x${"ab".repeat(32)}` as const;
const TX = `0x${"cd".repeat(32)}` as const;
const RECORDED = 1_800_000_000;
const TTL = 86_400;

const settings = parseCredentialProofSettings(
  {
    live: true,
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example.test/",
    deployment: DEPLOYMENT,
    proofTypes: [4, 9],
    providerNames: {
      "84532": {
        "1": { catalog: "human-passport", testSigner: true },
        "2": { catalog: "zkpassport", testSigner: true },
        "3": { catalog: "chainalysis", testSigner: true },
      },
    },
  },
  { staging: true },
);

const valid: CredentialStatus = {
  state: "valid",
  recordedAt: RECORDED,
  expiresAt: RECORDED + TTL,
  publicInputsHash: HASH,
  proofHash: HASH,
  renewDue: false,
};

const twoOfThree: ReceiptRecord = {
  proofType: 9,
  txHash: TX,
  signers: [1n, 2n],
  thresholdM: 2,
};

const view = (
  status: CredentialStatus | null,
  checkedAt: number | null,
  record: ReceiptRecord | null = twoOfThree,
  feesLive = true,
) => trustRowView({ status, record, checkedAt, providers: settings.providers, feesLive });

describe("fees from the schedule", () => {
  it("reads Standard 0.22% and Verified 0.15% from @xochi/client's TIERS", () => {
    expect(tierFee("Standard")).toBe("0.22%");
    expect(tierFee("Verified")).toBe("0.15%");
  });
});

describe("Trust row", () => {
  it("is valid with the signers' badges and a two-line tooltip", () => {
    const row = view(valid, RECORDED + TTL - (18 * 3600 + 22 * 60));
    expect(row.state).toBe("valid");
    expect(row.tier).toBe("Verified");
    expect(row.badges.map((badge) => badge.initials)).toEqual(["H", "Z"]);
    expect(row.tip).toEqual([
      "✓ Verified · 0.15% fee · 18h 22m left",
      "by Human Passport (test signer), ZKPassport (test signer)",
    ]);
    expect(row.left).toBeNull();
  });

  it("badges only the one provider of a recorded 0x04", () => {
    const row = view(valid, RECORDED + 60, {
      proofType: 4,
      txHash: TX,
      providerId: 3n,
      credentialType: 1,
      credentialRoot: HASH,
    });
    expect(row.badges.map((badge) => badge.name)).toEqual(["Chainalysis"]);
  });

  it("says fees are unchanged while trust economics is off", () => {
    const row = view(valid, RECORDED + 60, twoOfThree, false);
    expect(row.fee).toBeNull();
    expect(row.tip[0]).toBe("✓ Verified · fees unchanged · 23h 59m left");
  });

  it("turns expiring one second under 2 h left, not at exactly 2 h", () => {
    const atBoundary = view(valid, valid.expiresAt - EXPIRING_SECONDS);
    expect(atBoundary.state).toBe("valid");
    const under = view(valid, valid.expiresAt - EXPIRING_SECONDS + 1);
    expect(under.state).toBe("expiring");
    expect(under.left).toBe("1h 59m");
    const later = view(valid, valid.expiresAt - (3600 + 12 * 60));
    expect(later.tip).toEqual(["Verified ends in 1h 12m · click to renew"]);
    expect(later.label).toBe("Trust: Verified, ends in 1h 12m, open to renew");
  });

  it("is none, Standard, without a proof", () => {
    const row = view({ state: "none" }, RECORDED, null);
    expect(row.state).toBe("none");
    expect(row.tier).toBe("Standard");
    expect(row.fee).toBe("0.22%");
    expect(row.badges).toEqual([]);
    expect(row.tip).toEqual(["Standard fees · prove to unlock Verified"]);
  });

  it("falls to none once a valid read has run out, and for an expired or withdrawn proof", () => {
    expect(view(valid, valid.expiresAt).state).toBe("none");
    expect(view(valid, valid.expiresAt + 1).state).toBe("none");
    expect(view({ ...valid, state: "expired" }, valid.expiresAt + 5).state).toBe("none");
    expect(view({ ...valid, state: "revoked" }, RECORDED + 60).state).toBe("none");
  });

  it("is checking before the first status read", () => {
    expect(view(null, null).state).toBe("checking");
  });

  it("names an unread signer without guessing", () => {
    const row = view(valid, RECORDED + 60, null);
    expect(row.badges).toEqual([]);
    expect(row.tip[1]).toBe("by an unread provider");
  });
});
