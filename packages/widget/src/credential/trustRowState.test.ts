/**
 * The Trust row's states from real data shapes: statuses as the Oracle read
 * returns them (`CredentialStatus`), a record as decoded from the recording
 * transaction (`ReceiptRecord`), and providers parsed from deploy settings
 * with ERC-8262's own address file. Valid, expiring at the 2 h boundary,
 * none, a valid read that runs out (expired to none), time that ticks
 * between reads, failed and stale reads, the best of several proofs, and a
 * tier only as the server names it.
 */

import { describe, expect, it } from "vitest";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import type { CredentialStatus } from "./flow.js";
import type { ReceiptRecord } from "./receipt.js";
import { parseCredentialProofSettings } from "./settings.js";
import { signersPhrase, type ProviderDisplay } from "./providerCatalog.js";
import {
  EXPIRING_SECONDS,
  liveSeconds,
  pickTrust,
  trustRowView,
  unlockTier,
  type StatusReading,
} from "./trustRowState.js";

const HASH = `0x${"ab".repeat(32)}` as const;
const TX = `0x${"cd".repeat(32)}` as const;
const RECORDED = 1_800_000_000;
const TTL = 86_400;
const REFETCH = 60_000;
/** The device clock at the read; reads are judged at chain time `at`. */
const READ_MS = 5_000_000;

const settings = parseCredentialProofSettings(
  {
    live: true,
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example.test/",
    deployment: DEPLOYMENT,
    proofTypes: [4, 9],
    jurisdictionIds: [0, 1],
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

const valid = (expiresAt = RECORDED + TTL): CredentialStatus => ({
  state: "valid",
  recordedAt: RECORDED,
  expiresAt,
  publicInputsHash: HASH,
  proofHash: HASH,
  renewDue: false,
});

const twoOfThree: ReceiptRecord = { proofType: 9, txHash: TX, signers: [1n, 2n], thresholdM: 2 };

const reading = (
  status: CredentialStatus | undefined,
  at: number,
  change: Partial<StatusReading> = {},
): StatusReading => ({
  proofType: 9,
  jurisdictionId: 1,
  status,
  checkedAt: at,
  checkedAtMs: READ_MS,
  failed: false,
  ...change,
});

const NO_TIER = { tier: null, fee: null };

const view = (
  readings: StatusReading[],
  nowMs = READ_MS,
  record: ReceiptRecord | null = twoOfThree,
  tier: { tier: "Verified" | null; fee: string | null } = NO_TIER,
) =>
  trustRowView({
    pick: pickTrust(readings, nowMs, REFETCH),
    record,
    providers: settings.providers,
    tier,
    network: "Base Sepolia",
  });

describe("Trust row", () => {
  it("is valid, Proven, with the signers' badges and the chain in its tooltip", () => {
    const row = view([reading(valid(), RECORDED + TTL - (18 * 3600 + 22 * 60))]);
    expect(row.state).toBe("valid");
    expect(row.word).toBe("Proven");
    expect(row.badges.map((badge) => badge.name)).toEqual(["Human Passport", "ZKPassport"]);
    expect(row.tip).toEqual([
      "Proven · 18h 22m left",
      "by Human Passport, ZKPassport (test signers) · Base Sepolia",
    ]);
  });

  it("names a tier and fee only as the server names them", () => {
    const named = unlockTier(["Private settlement", "Verified fee 0.15%"], true);
    expect(named).toEqual({ tier: "Verified", fee: "0.15%" });
    expect(unlockTier(["Verified fee 0.15%"], false)).toEqual({ tier: "Verified", fee: null });
    expect(unlockTier(["Private settlement"], true)).toEqual({ tier: null, fee: null });
    expect(unlockTier(null, true)).toEqual({ tier: null, fee: null });
    const row = view([reading(valid(), RECORDED + 60)], READ_MS, twoOfThree, named as never);
    expect(row.word).toBe("Verified");
    expect(row.tip[0]).toBe("Verified, 0.15% fee · 23h 59m left");
    // The accessible name carries what the pointer tip shows: tier and fee.
    expect(row.label).toContain("Trust: Verified, 0.15% fee, 23h 59m left");
    const none = view([reading({ state: "none" }, RECORDED)], READ_MS, twoOfThree, named as never);
    expect(none.label).toBe(
      "Trust: no proof on Base Sepolia, prove to unlock Verified (0.15% fee), open to prove",
    );
  });

  it("turns expiring one second under 2 h left, not at exactly 2 h", () => {
    const expiresAt = RECORDED + TTL;
    expect(view([reading(valid(), expiresAt - EXPIRING_SECONDS)]).state).toBe("valid");
    const under = view([reading(valid(), expiresAt - EXPIRING_SECONDS + 1)]);
    expect(under.state).toBe("expiring");
    expect(under.left).toBe("1h 59m");
    const later = view([reading(valid(), expiresAt - (3600 + 12 * 60))]);
    expect(later.tip[0]).toBe("Proof ends in 1h 12m · click to renew");
  });

  it("ticks between reads: device time since the read advances chain time", () => {
    const expiresAt = RECORDED + TTL;
    const read = reading(valid(), expiresAt - EXPIRING_SECONDS);
    expect(liveSeconds(read, READ_MS + 1_500)).toBe(expiresAt - EXPIRING_SECONDS + 1);
    expect(view([read], READ_MS).state).toBe("valid");
    expect(view([read], READ_MS + 1_000).state).toBe("expiring");
  });

  it("is none, Prove, without a proof, with no tier or fee", () => {
    const row = view([reading({ state: "none" }, RECORDED)], READ_MS, null);
    expect(row.state).toBe("none");
    expect(row.word).toBe("Prove");
    expect(row.badges).toEqual([]);
    expect(row.tip).toEqual(["No proof on record", "Base Sepolia"]);
  });

  it("falls to none when a valid read runs out, and for an expired or withdrawn proof", () => {
    const expiresAt = RECORDED + TTL;
    const read = reading(valid(), expiresAt - 30);
    expect(view([read], READ_MS).state).toBe("expiring");
    expect(view([read], READ_MS + 30_000).state).toBe("none");
    const ended = (state: "expired" | "revoked"): CredentialStatus => ({
      state,
      recordedAt: RECORDED,
      expiresAt,
      publicInputsHash: HASH,
      proofHash: HASH,
    });
    expect(view([reading(ended("expired"), expiresAt + 5)]).state).toBe("none");
    expect(view([reading(ended("revoked"), RECORDED + 60)]).state).toBe("none");
  });

  it("checks again instead of trusting a failed or stale read", () => {
    const fresh = reading(valid(), RECORDED + 60);
    expect(view([{ ...fresh, failed: true }]).state).toBe("checking");
    expect(view([{ ...fresh, failed: true }]).tip[0]).toBe("Could not read your proof · retrying");
    expect(view([fresh], READ_MS + 2 * REFETCH).state).toBe("valid");
    expect(view([fresh], READ_MS + 2 * REFETCH + 1).state).toBe("checking");
    expect(view([reading(undefined, RECORDED, { checkedAt: null, checkedAtMs: null })]).state).toBe(
      "checking",
    );
  });

  it("shows the valid proof that lasts longest across types and jurisdictions", () => {
    const at = RECORDED + 60;
    const pick = pickTrust(
      [
        reading({ state: "none" }, at, { proofType: 4, jurisdictionId: 0 }),
        reading(valid(RECORDED + 3600), at, { proofType: 4, jurisdictionId: 1 }),
        reading(valid(), at, { proofType: 9, jurisdictionId: 0 }),
        reading({ state: "none" }, at, { proofType: 9, jurisdictionId: 1 }),
      ],
      READ_MS,
      REFETCH,
    );
    expect(pick.kind).toBe("proof");
    if (pick.kind === "proof")
      expect([pick.reading.proofType, pick.reading.jurisdictionId]).toEqual([9, 0]);
    // A valid proof shows even while another read is still out.
    expect(
      pickTrust(
        [reading(valid(), at), reading(undefined, at, { checkedAt: null, checkedAtMs: null })],
        READ_MS,
        REFETCH,
      ).kind,
    ).toBe("proof");
  });

  it("names an unread signer without guessing", () => {
    const row = view([reading(valid(), RECORDED + 60)], READ_MS, null);
    expect(row.badges).toEqual([]);
    expect(row.tip[1]).toBe("by an unread provider · Base Sepolia");
  });
});

describe("signersPhrase", () => {
  const stand = (name: string, testSigner = true): ProviderDisplay => ({
    id: name,
    name,
    caption: null,
    initials: name.slice(0, 2),
    logo: null,
    testSigner,
  });

  it("says test signer once, singular or plural", () => {
    expect(signersPhrase([stand("Human Passport")])).toBe("Human Passport (test signer)");
    expect(signersPhrase([stand("Human Passport"), stand("ZKPassport")])).toBe(
      "Human Passport, ZKPassport (test signers)",
    );
  });

  it("marks only the stand-ins in a mix, and nothing for real keys", () => {
    expect(signersPhrase([stand("Human Passport"), stand("ZKPassport", false)])).toBe(
      "Human Passport (test signer), ZKPassport",
    );
    expect(signersPhrase([stand("ZKPassport", false)])).toBe("ZKPassport");
  });
});
