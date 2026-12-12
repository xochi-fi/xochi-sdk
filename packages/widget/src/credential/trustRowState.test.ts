/**
 * The Trust row's states from real data shapes: statuses as the Oracle read
 * returns them (`CredentialStatus`), a record as decoded from the recording
 * transaction (`ReceiptRecord`), and providers parsed from deploy settings
 * with ERC-8262's own address file. Valid, expiring at the 2 h boundary,
 * none, a valid read that runs out (expired to none), time that ticks
 * between reads, failed and stale reads, the best of several proofs, a
 * tier only as the server names it and only for the proof its unlocks list
 * describes, a short time left for the row and a long one for the name,
 * Xochi's ids as one mark, and a rate only when the server names both fees.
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
  collapseOwn,
  heldPolicy,
  leftLong,
  leftShort,
  POLICY_WORDS,
  policyTier,
  providerTip,
  signedBy,
  trustRowView,
  unlockTier,
  unlocksScope,
  withPhase,
  type StatusReading,
} from "./trustRowState.js";

const HASH = `0x${"ab".repeat(32)}` as const;
const TX = `0x${"cd".repeat(32)}` as const;
const RECORDED = 1_800_000_000;
const TTL = 86_400;
const REFETCH = 60_000;
/** The device clock at the read; reads are judged at chain time `at`. */
const READ_MS = 5_000_000;

const settings = parseCredentialProofSettings({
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
});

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
/** Trust economics live; the unlocks list describes a 0x04 on US rules (jurisdiction 1). */
const SCOPE = unlocksScope(1, true);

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
    scope: SCOPE,
    offer: "two",
    saving: null,
  });

describe("Trust row", () => {
  it("is valid, with the signers as marks and a one-line tip of the rules and time left", () => {
    const row = view([reading(valid(), RECORDED + TTL - (18 * 3600 + 22 * 60))]);
    expect(row.state).toBe("valid");
    // No tier named by the server: the state itself, never an invented tier.
    expect(row.word).toBe("Valid");
    expect(row.policy).toBe("two");
    expect(row.badges.map((badge) => badge.name)).toEqual(["Human Passport", "ZKPassport"]);
    expect(row.rules).toEqual({ code: "US", name: "US rules (BSA)", flag: "us" });
    // No provider count, names, fee or network in the tip.
    expect(row.tip).toBe("Valid US rules attestation · 18 hours left");
    expect(row.left).toBeNull();
    expect(row.rate).toBeNull();
    // The row omits valid-state time; the tip and name say it in words.
    expect(row.label).toBe("Trust: valid US rules (BSA) attestation, 18 hours left");
    // The full account stays in the receipt.
    expect(row.by).toBe("2 signed, 2 required: Human Passport, ZKPassport (test signers)");
  });

  it("gives each mark its own tip: the provider's name, and test signer on a stand-in", () => {
    const [human] = settings.providers;
    expect(human === undefined ? null : providerTip(human)).toBe("Human Passport · test signer");
    expect(providerTip(providerDisplay("3", "Kestrel Screening"))).toBe("Kestrel Screening");
  });

  it("says the time left in three characters at most", () => {
    expect(leftShort(18 * 3600 + 22 * 60)).toBe("18h");
    // Minutes below 1 h, whole hours from 1 h, floored: `1h` covers 60 to
    // 119 minutes, so the count never appears to go up.
    expect(leftShort(60 * 60 - 1)).toBe("59m");
    expect(leftShort(60 * 60)).toBe("1h");
    expect(leftShort(100 * 60)).toBe("1h");
    expect(leftShort(2 * 3600 - 1)).toBe("1h");
    expect(leftShort(2 * 3600)).toBe("2h");
    expect(leftShort(72 * 60)).toBe("1h");
    expect(leftShort(60)).toBe("1m");
    expect(leftShort(59)).toBe("<1m");
    expect(leftShort(0)).toBe("<1m");
    expect(leftShort(24 * 3600)).toBe("24h");
    expect(leftShort(100 * 3600)).toBe("4d");
    // Never goes up as time runs down, and never wider than three characters.
    let previous = Infinity;
    for (let seconds = 26 * 3600; seconds >= 0; seconds -= 37) {
      const text = leftShort(seconds);
      const value = text === "<1m" ? 0 : Number(text.slice(0, -1)) * (text.endsWith("h") ? 60 : 1);
      expect(value).toBeLessThanOrEqual(previous);
      previous = value;
      expect(text.length).toBeLessThanOrEqual(3);
    }
  });

  it("says the time left in words for the accessible name", () => {
    expect(leftLong(18 * 3600 + 22 * 60)).toBe("18 hours");
    expect(leftLong(2 * 3600)).toBe("2 hours");
    expect(leftLong(3600 + 12 * 60)).toBe("1 hour 12 minutes");
    expect(leftLong(3600 + 60)).toBe("1 hour 1 minute");
    expect(leftLong(3600)).toBe("1 hour");
    expect(leftLong(45 * 60 + 59)).toBe("45 minutes");
    expect(leftLong(60)).toBe("1 minute");
    expect(leftLong(59)).toBe("less than a minute");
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
    const saving = proofSaving("0.15%", { feeBps: 22, stable: true });
    const held = trustRowView({
      pick: pickTrust([reading(valid(), RECORDED + TTL - 18 * 3600)], READ_MS, REFETCH),
      record: twoOfThree,
      providers: settings.providers,
      tier: { tier: "Verified", fee: "0.15%" },
      scope: SCOPE,
      offer: "two",
      saving,
    });
    // The quote on screen may still charge the full fee: the time left only,
    // no fee. A 0x09 is not what the unlocks list describes: no tier either.
    expect(held.word).toBe("Valid");
    expect(held.tip).toBe("Valid US rules attestation · 18 hours left");
    expect(held.rate).toBeNull();
    const none = trustRowView({
      pick: pickTrust([reading({ state: "none" }, RECORDED)], READ_MS, REFETCH),
      record: null,
      providers: settings.providers,
      tier: { tier: "Verified", fee: "0.15%" },
      scope: SCOPE,
      offer: "two",
      saving,
    });
    // A rate, for every swap in the proof's 24 h: it holds before an amount is typed.
    expect(none.rate).toBe("0.15% fee");
    expect(none.tip).toBe("Prove: 0.15% fee instead of 0.22% for 24h");
    expect(none.label).toBe(
      "Trust: no proof. Prove: 0.15% fee instead of 0.22% for 24h. Open to prove",
    );
    // An accessible name reads a comma where the tip shows a middle dot.
    expect(view([reading({ state: "none" }, RECORDED)], READ_MS, null).label).toBe(
      "Trust: no proof. Prove: 2 providers check your wallet, 24h. Open to prove",
    );
  });

  it("names a tier and fee only as the server names them", () => {
    const named = unlockTier(["Private settlement", "Verified fee 0.15%"], true);
    expect(named).toEqual({ tier: "Verified", fee: "0.15%" });
    expect(unlockTier(["Verified fee 0.15%"], false)).toEqual({ tier: "Verified", fee: null });
    expect(unlockTier(["Private settlement"], true)).toEqual({ tier: null, fee: null });
    expect(unlockTier(null, true)).toEqual({ tier: null, fee: null });
    expect(unlocksScope(1, false)).toBeNull();
    expect(unlocksScope(1, true)).toEqual({ proofType: 4, jurisdictionId: 1 });
    const credential = {
      proofType: 4,
      txHash: TX,
      providerId: 1n,
      credentialType: 1,
      credentialRoot: HASH,
    } as const;
    const held = (change: Partial<StatusReading>, scope = SCOPE) =>
      trustRowView({
        pick: pickTrust([reading(valid(), RECORDED + 60, change)], READ_MS, REFETCH),
        record: credential,
        providers: settings.providers,
        tier: named,
        scope,
        offer: "two",
        saving: null,
      });
    // The proof the unlocks list describes: a 0x04 on the deploy's rules.
    const row = held({ proofType: 4 });
    expect(row.word).toBe("Verified");
    expect(row.tip).toBe("Valid US rules attestation · 23 hours left");
    expect(row.label).toBe("Trust: Verified, valid US rules (BSA) attestation, 23 hours left");
    // A 0x09, another jurisdiction, or trust economics off: no tier claimed.
    expect(held({ proofType: 9 }).word).toBe("Valid");
    expect(held({ proofType: 4, jurisdictionId: 0 }).word).toBe("Valid");
    expect(held({ proofType: 4 }, null).word).toBe("Valid");
    expect(held({ proofType: 4 }, null).label).not.toContain("Verified");
    // No quote on screen: no rate to state, only the tier named, and only
    // while trust economics is live.
    const none = view([reading({ state: "none" }, RECORDED)], READ_MS, twoOfThree, named as never);
    expect(none.rate).toBeNull();
    expect(none.tip).toBe("Prove to unlock Verified for 24h");
    const off = trustRowView({
      pick: pickTrust([reading({ state: "none" }, RECORDED)], READ_MS, REFETCH),
      record: null,
      providers: settings.providers,
      tier: named,
      scope: null,
      offer: "two",
      saving: null,
    });
    expect(off.tip).toBe("Prove: 2 providers check your wallet · 24h");
  });

  it("turns expiring one second under 2 h left, not at exactly 2 h", () => {
    const expiresAt = RECORDED + TTL;
    expect(view([reading(valid(), expiresAt - EXPIRING_SECONDS)]).state).toBe("valid");
    const under = view([reading(valid(), expiresAt - EXPIRING_SECONDS + 1)]);
    expect(under.state).toBe("expiring");
    expect(under.left).toBe("1h");
    expect(under.tip).toBe("Valid US rules attestation · 1 hour 59 minutes left");
    expect(under.label).toBe(
      "Trust: valid US rules (BSA) attestation, expires in 1 hour 59 minutes, open to renew",
    );
    const later = view([reading(valid(), expiresAt - (3600 + 12 * 60))]);
    expect(later.left).toBe("1h");
    const hour = view([reading(valid(), expiresAt - 59 * 60)]);
    expect(hour.left).toBe("59m");
    expect(hour.tip).toBe("Valid US rules attestation · 59 minutes left");
    expect(later.tip).toBe("Valid US rules attestation · 1 hour 12 minutes left");
    expect(later.label).toBe(
      "Trust: valid US rules (BSA) attestation, expires in 1 hour 12 minutes, open to renew",
    );
    const last = view([reading(valid(), expiresAt - 30)]);
    expect(last.left).toBe("<1m");
    expect(last.label).toContain("expires in less than a minute");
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
    // No fee named: what proving does, in plain words, never a made-up saving.
    expect(row.rate).toBeNull();
    expect(row.tip).toBe("Prove: 2 providers check your wallet · 24h");
    expect(row.tip).not.toContain("solver");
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
    expect(view([{ ...fresh, failed: true }]).tip).toBe("Could not read your proof · retrying");
    // The network adds nothing to a read in progress.
    const checking = view([reading(undefined, RECORDED, { checkedAt: null, checkedAtMs: null })]);
    expect(checking.word).toBe("Checking");
    expect(checking.tip).toBe("Reading your proof");
    expect(checking.label).toBe("Trust: reading your proof");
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
    expect(row.policy).toBe("one");
    expect(row.badges.map((badge) => badge.name)).toEqual(["Human Passport"]);
    expect(row.by).toBe("Human Passport (test signer)");
  });

  it("names an unread signer without guessing", () => {
    const row = view([reading(valid(), RECORDED + 60)], READ_MS, null);
    expect(row.badges).toEqual([]);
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
      scope: SCOPE,
      offer: "two",
      saving: null,
    });
    expect(row.badges.map((badge) => badge.name)).toEqual(["Xochi History", "Human Passport"]);
    expect(row.by).toBe(
      "2 signed, 2 required: Xochi + 1 independent provider: Human Passport (test signer)",
    );
    expect(row.policy).toBe("two");
  });

  const rowFor = (signers: bigint[], providers: ProviderDisplay[], thresholdM = 2) =>
    trustRowView({
      pick: pickTrust([reading(valid(), RECORDED + 60)], READ_MS, REFETCH),
      record: { proofType: 9, txHash: TX, signers, thresholdM },
      providers,
      tier: NO_TIER,
      scope: SCOPE,
      offer: "two",
      saving: null,
    });

  it("counts two ids mapped to Xochi History as one attestor", () => {
    const xochi5 = providerDisplay("5", { catalog: "xochi-history", testSigner: true });
    expect(countedSigners([xochi, xochi5])).toBe(1);
    const row = rowFor([4n, 5n], [xochi, xochi5]);
    expect(row.policy).toBe("one");
    expect(row.by).toBe("1 signed, 2 required: Xochi only");
    // One mark for Xochi, so two ids never read as two attestors.
    expect(row.badges.map((badge) => badge.id)).toEqual(["4"]);
    expect(collapseOwn([xochi, human, xochi5]).map((badge) => badge.id)).toEqual(["4", "1"]);
    expect(rowFor([4n, 1n, 5n], [xochi, human, xochi5]).badges).toHaveLength(2);
  });

  it("counts Xochi's key under a plain Xochi name as Xochi", () => {
    const issuer = providerDisplay("2", "Xochi test issuer");
    expect(issuer.own).toBe(true);
    expect(providerDisplay("3", "Kestrel Screening").own).toBe(false);
    expect(
      heldPolicy({ proofType: 9, txHash: TX, signers: [4n, 2n], thresholdM: 2 }, [xochi, issuer]),
    ).toBe("one");
    expect(rowFor([4n, 2n], [xochi, issuer]).policy).toBe("one");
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
    expect(row.word).toBe("Valid");
    expect(row.tip).toBe("Valid US rules attestation · 23 hours left");
    expect(heldPolicy(null, [])).toBeNull();
  });
});

describe("withPhase", () => {
  const idle = trustRowView({
    pick: { kind: "none" },
    record: null,
    providers: [],
    tier: { tier: null, fee: null },
    scope: null,
    offer: "one",
    saving: null,
  });

  it("leaves an idle row as it is", () => {
    expect(withPhase(idle, "idle", null)).toBe(idle);
  });

  it("says where a flow is once the picker closed mid-flow", () => {
    const proving = withPhase(idle, "proving", null);
    expect(proving).toMatchObject({ word: "Proving...", rate: null, left: null });
    expect(proving.label).toBe("Trust: proving your proof. Open to follow it");
    expect(withPhase(idle, "requesting", null).word).toBe("Signing...");
    expect(withPhase(idle, "submitting", null).word).toBe("Recording...");
  });

  it("names the send-by time while a proof waits to be sent", () => {
    const ready = withPhase(idle, "confirming", "9:40 PM");
    expect(ready).toMatchObject({ word: "Send proof", left: "by 9:40 PM" });
    expect(ready.label).toBe("Trust: proof ready to send by 9:40 PM. Open to send it");
  });
});
