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
import { providerDisplay, signersPhrase, type ProviderDisplay } from "./providerCatalog.js";
import { proofSaving } from "./savings.js";
import {
  EXPIRING_SECONDS,
  liveSeconds,
  pickTrust,
  countedSigners,
  heldPolicy,
  POLICY_WORDS,
  policyTier,
  signedBy,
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
        "3": { catalog: "world-id", testSigner: true },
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
    offer: "two",
    saving: null,
    network: "Base Sepolia",
  });

describe("Trust row", () => {
  it("is valid, named by its policy tier, with the signers, the rules and the chain in its tooltip", () => {
    const row = view([reading(valid(), RECORDED + TTL - (18 * 3600 + 22 * 60))]);
    expect(row.state).toBe("valid");
    expect(row.word).toBe("2 providers");
    expect(row.badges.map((badge) => badge.name)).toEqual(["Human Passport", "ZKPassport"]);
    expect(row.rules).toEqual({ code: "US", name: "US rules (BSA)", flag: "us" });
    // Two lines at most: the word, time and named fee; who signed and the rules.
    expect(row.tip).toEqual([
      "2 providers · 18h left",
      "Human Passport, ZKPassport (test) · US rules",
    ]);
    // The full account stays in the accessible name and the receipt.
    expect(row.by).toBe("2 signed, 2 required: Human Passport, ZKPassport (test signers)");
    expect(row.label).toContain("2 signed, 2 required: Human Passport, ZKPassport (test signers)");
  });

  it("names the policy tier from the proof held", () => {
    expect(policyTier(9, 2)).toBe("two");
    expect(policyTier(9, 3)).toBe("two");
    expect(policyTier(9, 1)).toBe("one");
    expect(policyTier(4, 1)).toBe("one");
    expect(POLICY_WORDS.one).toBe("1 provider");
    expect(POLICY_WORDS.two).toBe("2 providers");
  });

  it("credits a held proof with no saving, only what proving would bring", () => {
    const saving = proofSaving("0.15%", { feeBps: 22, inputUsd: 4540, stable: true });
    const held = trustRowView({
      pick: pickTrust([reading(valid(), RECORDED + TTL - 18 * 3600)], READ_MS, REFETCH),
      record: twoOfThree,
      providers: settings.providers,
      tier: { tier: "Verified", fee: "0.15%" },
      offer: "two",
      saving,
      network: "Base Sepolia",
    });
    // The quote on screen may still charge the full fee: the cover only.
    expect(held.tip[0]).toBe("2 providers · 18h left · 0.15% fee");
    expect(held.tip.join("\n")).not.toContain("saving");
    expect(held.save).toBeNull();
    const none = trustRowView({
      pick: pickTrust([reading({ state: "none" }, RECORDED)], READ_MS, REFETCH),
      record: null,
      providers: settings.providers,
      tier: { tier: "Verified", fee: "0.15%" },
      offer: "two",
      saving,
      network: "Base Sepolia",
    });
    expect(none.save).toBe("save $3.18");
    expect(none.tip).toEqual([
      "Prove to pay 0.15% instead of 0.22%",
      "Saves $3.18 here, 0.07% on every swap for 24h",
    ]);
    expect(none.label).toBe(
      "Trust: no proof on Base Sepolia, prove to pay 0.15% instead of 0.22%, saves $3.18 here, 0.07% on every swap for 24h, open to prove",
    );
  });

  it("names a tier and fee only as the server names them", () => {
    const named = unlockTier(["Private settlement", "Verified fee 0.15%"], true);
    expect(named).toEqual({ tier: "Verified", fee: "0.15%" });
    expect(unlockTier(["Verified fee 0.15%"], false)).toEqual({ tier: "Verified", fee: null });
    expect(unlockTier(["Private settlement"], true)).toEqual({ tier: null, fee: null });
    expect(unlockTier(null, true)).toEqual({ tier: null, fee: null });
    const row = view([reading(valid(), RECORDED + 60)], READ_MS, twoOfThree, named as never);
    // The row names the policy tier; the fee tier is in the tip, as named.
    expect(row.word).toBe("2 providers");
    // The fee shows on the first line only as the server names it.
    expect(row.tip[0]).toBe("2 providers · 23h left · 0.15% fee");
    expect(row.tip).toHaveLength(2);
    // The accessible name carries what the pointer tip shows: tier and fee.
    expect(row.label).toContain(
      "Trust: 2 providers, covers your orders for 23h, Verified, 0.15% fee",
    );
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
    expect(later.tip[0]).toBe("2 providers · 1h 12m left");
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
    // No fee named: what the policy tier lets happen, never a made-up saving.
    expect(row.save).toBeNull();
    expect(row.tip).toEqual(["Proving lets 2-provider solvers fill your orders", "Base Sepolia"]);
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

  it("names a 0x04 credential's one provider once, without counts", () => {
    const credential = {
      proofType: 4,
      txHash: TX,
      providerId: 1n,
      credentialType: 1,
      credentialRoot: HASH,
    } as const;
    const row = view([reading(valid(), RECORDED + 60, { proofType: 4 })], READ_MS, credential);
    expect(row.word).toBe("1 provider");
    expect(row.by).toBe("Human Passport (test signer)");
    expect(row.tip[1]).toBe("Human Passport (test) · US rules");
    expect(row.label).toContain(", by Human Passport (test signer), US rules (BSA),");
  });

  it("names an unread signer without guessing", () => {
    const row = view([reading(valid(), RECORDED + 60)], READ_MS, null);
    expect(row.badges).toEqual([]);
    expect(row.tip[1]).toBe("an unread provider · US rules");
    expect(row.by).toBe("an unread provider");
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

describe("Xochi as an attestor", () => {
  const xochi = providerDisplay("4", { catalog: "xochi-history", testSigner: true });
  const human = providerDisplay("1", { catalog: "human-passport", testSigner: true });

  it("counts Xochi apart: 2 of 3 reads as Xochi + 1 independent", () => {
    expect(xochi.own).toBe(true);
    expect(signedBy([xochi, human])).toBe(
      "Xochi + 1 independent provider: Human Passport (test signer)",
    );
    expect(signedBy([human])).toBe("Human Passport (test signer)");
  });

  it("shows Xochi's badge with the others on the row", () => {
    const row = trustRowView({
      pick: pickTrust([reading(valid(), RECORDED + 60)], READ_MS, REFETCH),
      record: { proofType: 9, txHash: TX, signers: [4n, 1n], thresholdM: 2 },
      providers: [human, xochi],
      tier: NO_TIER,
      offer: "two",
      saving: null,
      network: "Base Sepolia",
    });
    expect(row.badges.map((badge) => badge.name)).toEqual(["Xochi History", "Human Passport"]);
    expect(row.tip[1]).toBe("Xochi, Human Passport (test) · US rules");
    expect(row.by).toBe(
      "2 signed, 2 required: Xochi + 1 independent provider: Human Passport (test signer)",
    );
    expect(row.word).toBe("2 providers");
  });

  const rowFor = (signers: bigint[], providers: ProviderDisplay[], thresholdM = 2) =>
    trustRowView({
      pick: pickTrust([reading(valid(), RECORDED + 60)], READ_MS, REFETCH),
      record: { proofType: 9, txHash: TX, signers, thresholdM },
      providers,
      tier: NO_TIER,
      offer: "two",
      saving: null,
      network: "Base Sepolia",
    });

  it("counts two ids mapped to Xochi History as one attestor", () => {
    const xochi5 = providerDisplay("5", { catalog: "xochi-history", testSigner: true });
    expect(countedSigners([xochi, xochi5])).toBe(1);
    const row = rowFor([4n, 5n], [xochi, xochi5]);
    expect(row.policy).toBe("one");
    expect(row.word).toBe("1 provider");
    expect(row.by).toBe("1 signed, 2 required: Xochi only");
    expect(row.tip[1]).toBe("Xochi (test) · US rules");
  });

  it("counts Xochi's key under a plain Xochi name as Xochi", () => {
    const issuer = providerDisplay("2", "Xochi test issuer");
    expect(issuer.own).toBe(true);
    expect(providerDisplay("3", "Kestrel Screening").own).toBe(false);
    expect(
      heldPolicy({ proofType: 9, txHash: TX, signers: [4n, 2n], thresholdM: 2 }, [xochi, issuer]),
    ).toBe("one");
    expect(rowFor([4n, 2n], [xochi, issuer]).word).toBe("1 provider");
  });

  it("needs M of 2 and two counted signers for two attestors", () => {
    expect(rowFor([1n, 4n], [human, xochi], 1).policy).toBe("one");
    expect(rowFor([1n, 4n], [human, xochi], 2).policy).toBe("two");
    expect(
      heldPolicy(
        {
          proofType: 4,
          txHash: TX,
          providerId: 1n,
          credentialType: 1,
          credentialRoot: HASH,
        } as never,
        [human],
      ),
    ).toBe("one");
  });

  it("reads before it names a tier: no record, no tier", () => {
    const row = view([reading(valid(), RECORDED + 60)], READ_MS, null);
    expect(row.policy).toBeNull();
    expect(row.word).toBe("reading");
    expect(row.tip[0]).toBe("Reading who signed · 23h left");
    expect(heldPolicy(null, [])).toBeNull();
  });
});
