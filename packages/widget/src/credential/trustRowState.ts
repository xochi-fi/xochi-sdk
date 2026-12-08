/**
 * The Trust row (Candidate D, Swap panel): the From wallet's ERC-8262 proof
 * as one compact line, as a pure function of the status reads.
 *
 *     valid     [doc+check] Trust: Verified  (H) (Z)  testnet
 *     expiring  [doc+clock] Trust: Verified 99m  (H) (Z)  testnet   under 2 h left;
 *                                                         the clock and time in yellow
 *     none      [dashed]    Trust: Prove 0.15% fee         never proved, expired,
 *                                                          withdrawn, invalidated
 *     checking  [dashed]    Trust: Checking                not read yet, a failed
 *                                                          read, or a stale one
 *
 * States differ by glyph and word; the only colour is the expiring warning.
 * The row reads every proof type and jurisdiction the deploy offers
 * (`pickTrust`) and shows the valid one that lasts longest. Time is chain
 * time advanced by the device clock since the read (`liveSeconds`), so the
 * time left ticks between reads; it is never wider than three characters
 * (`leftShort`).
 *
 * Its word is the trust tier only as the server names it (`unlockTier`, from
 * the capabilities' unlocks list), else the state itself (`Valid`): never a
 * tier the widget makes up. The providers that signed show as their own
 * marks, each with its name as its tip; the policy tier the record meets
 * (`heldPolicy`: two attestors needs a 0x09 with M >= 2 and two distinct
 * counted signers, Xochi counted once) stays in the picker's receipt. A rate
 * is stated only without a proof, and only when the server names both fees,
 * the proven one and this route's (`savings.ts`); a held proof says how long
 * it lasts, never what it saves.
 */

import type { TierName } from "@xochi/client";

import type { CredentialStatus, PanelProofType } from "./flow.js";
import { signersPhrase, type ProviderDisplay } from "./providerCatalog.js";
import type { ReceiptRecord } from "./receipt.js";
import { rulesOf, type Rules } from "./rules.js";
import { formatBps, type Saving } from "./savings.js";

/** Under this much time left, the row shows its time left in yellow and the picker asks to renew. */
export const EXPIRING_SECONDS = 2 * 3600;

/** One status read for one proof type and jurisdiction. */
export interface StatusReading {
  proofType: PanelProofType;
  jurisdictionId: number;
  status: CredentialStatus | undefined;
  /** Chain seconds the status was judged at. */
  checkedAt: number | null;
  /** Device milliseconds when it was read. */
  checkedAtMs: number | null;
  /** The last read failed (the data, if any, is the one before). */
  failed: boolean;
}

/** The reading's chain time now: its chain time plus the device time since the read. */
export function liveSeconds(reading: StatusReading, nowMs: number): number | null {
  if (reading.checkedAt === null || reading.checkedAtMs === null) return null;
  return reading.checkedAt + Math.max(0, Math.floor((nowMs - reading.checkedAtMs) / 1000));
}

/** Older than twice the refetch interval: the reads have stopped landing. */
export function isStale(reading: StatusReading, nowMs: number, refetchMs: number): boolean {
  return reading.checkedAtMs === null || nowMs - reading.checkedAtMs > 2 * refetchMs;
}

export type TrustPick =
  | { kind: "checking"; failed: boolean }
  | { kind: "none" }
  | { kind: "proof"; reading: StatusReading; now: number; left: number };

/**
 * The proof the row shows: the fresh valid one that lasts longest, else none
 * when every read is fresh and says so, else checking.
 */
export function pickTrust(
  readings: readonly StatusReading[],
  nowMs: number,
  refetchMs: number,
): TrustPick {
  let best: { reading: StatusReading; now: number; left: number } | null = null;
  let unsure = readings.length === 0;
  let failed = false;
  for (const reading of readings) {
    const now = liveSeconds(reading, nowMs);
    if (reading.failed) failed = true;
    if (
      reading.status === undefined ||
      now === null ||
      reading.failed ||
      isStale(reading, nowMs, refetchMs)
    ) {
      unsure = true;
      continue;
    }
    if (reading.status.state !== "valid") continue;
    const left = reading.status.expiresAt - now;
    if (left <= 0) continue;
    if (best === null || left > best.left) best = { reading, now, left };
  }
  if (best !== null) return { kind: "proof", ...best };
  return unsure ? { kind: "checking", failed } : { kind: "none" };
}

const TIER_NAMES: readonly TierName[] = [
  "Standard",
  "Trusted",
  "Verified",
  "Premium",
  "Institutional",
];

/**
 * The tier and fee a proof unlocks, only as the server names them in its
 * unlocks list (`unlocks.ts`), e.g. `Verified fee 0.15%`. The fee shows only
 * while trust economics is live. Nothing named: both null.
 */
export function unlockTier(
  unlocks: readonly string[] | null,
  feesLive: boolean,
): { tier: TierName | null; fee: string | null } {
  for (const entry of unlocks ?? []) {
    const tier = TIER_NAMES.find((name) => new RegExp(`\\b${name}\\b`).test(entry));
    if (tier === undefined) continue;
    const fee = feesLive ? (/\d+(?:\.\d+)?\s?%/.exec(entry)?.[0].replace(/\s/g, "") ?? null) : null;
    return { tier, fee };
  }
  return { tier: null, fee: null };
}

/**
 * The plan's policy tiers, as solvers declare which they fill. `sanctions`
 * (an unsigned proof) is named for completeness; the widget never makes one.
 */
export type PolicyTier = "sanctions" | "one" | "two";

/** The tier a proof would meet by its type and threshold M (what Prove offers). */
export function policyTier(proofType: PanelProofType, thresholdM: number): PolicyTier {
  return proofType === 9 && thresholdM >= 2 ? "two" : "one";
}

/**
 * Distinct attestors among a record's signers: Xochi's own signal counts once,
 * however many ids it holds (`own`: the Xochi History entry, or any plain name
 * starting "Xochi").
 */
export function countedSigners(signers: readonly ProviderDisplay[]): number {
  const independent = new Set(
    signers.filter((provider) => provider.own !== true).map((provider) => provider.id),
  );
  return independent.size + (signers.some((provider) => provider.own === true) ? 1 : 0);
}

/**
 * The tier a held proof meets, from its read record only: two attestors needs
 * a 0x09 whose M is at least 2 and at least 2 distinct counted signers (Xochi
 * at most one). Null until the record is read; never the jurisdiction's floor.
 */
export function heldPolicy(
  record: ReceiptRecord | null,
  signers: readonly ProviderDisplay[],
): PolicyTier | null {
  if (record === null) return null;
  if (record.proofType !== 9) return "one";
  return record.thresholdM >= 2 && countedSigners(signers) >= 2 ? "two" : "one";
}

/** A tier's name in the picker's receipt (`two` is the floor: two or more distinct providers). */
export const POLICY_WORDS: Readonly<Record<PolicyTier, string>> = {
  sanctions: "Sanctions only",
  one: "1 provider",
  two: "2 providers",
};

/**
 * What proving does, in a first-time user's words, when the server names no
 * fee or tier: providers check the wallet (they attest to it; the holder
 * proves nothing to them), and the proof is reused for 24 h.
 */
export const POLICY_OFFERS: Readonly<Record<PolicyTier, string>> = {
  sanctions: "your wallet is checked against sanctions lists",
  one: "a provider checks your wallet",
  two: "2 providers check your wallet",
};

export type TrustRowState = "valid" | "expiring" | "none" | "checking";

export interface TrustRowView {
  state: TrustRowState;
  /** The held proof's policy tier, from its read record; null before it is read or without a proof. */
  policy: PolicyTier | null;
  /** The row's word: the tier as the server names it, else `Valid`; `Prove`; `Checking`. */
  word: string;
  /** `0.15% fee` beside Prove, when the server names both fees (`savings.ts`); else null. */
  rate: string | null;
  /** `99m`, on the row while expiring. */
  left: string | null;
  /** The providers that signed, in record order; none until a record is read. */
  badges: readonly ProviderDisplay[];
  /** The rules the proof is filed under. */
  rules: Rules | null;
  /** Who signed, in full (`2 signed, 2 required: ...`), for the receipt and the name; null without a proof. */
  by: string | null;
  /** The tooltip: one line (pointer users; the label carries it all). */
  tip: string;
  /** The button's accessible name: state in words, never colour alone. */
  label: string;
}

/** Provider ids that signed the recorded proof, as strings. */
export function signerIds(record: ReceiptRecord | null): readonly string[] {
  if (record === null) return [];
  return record.proofType === 9
    ? record.signers.map((id) => String(id))
    : [String(record.providerId)];
}

/**
 * Who signed, with Xochi counted once and apart (at most one provider):
 * `Human Passport, ZKPassport (test signers)`, or `Xochi + 1 independent
 * provider: Human Passport (test signer)`.
 */
export function signedBy(badges: readonly ProviderDisplay[]): string {
  const own = badges.filter((provider) => provider.own === true);
  if (own.length === 0) return signersPhrase(badges);
  const others = badges.filter((provider) => provider.own !== true);
  const count = new Set(others.map((provider) => provider.id)).size;
  return count === 0
    ? "Xochi only"
    : `Xochi + ${String(count)} independent ${count === 1 ? "provider" : "providers"}: ${signersPhrase(others)}`;
}

/**
 * How long a proof still lasts, in three characters at most: `18h`, `99m`,
 * `<1m` (`2d` past 99 hours, which a 24 h proof never reaches).
 */
export function leftShort(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "<1m";
  if (minutes < 100) return `${String(minutes)}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 100 ? `${String(hours)}h` : `${String(Math.floor(hours / 24))}d`;
}

/** The held proof in one line: `Valid US rules attestation · 18h left`. */
export function validText(rules: Rules, left: string): string {
  return `Valid ${rules.code} rules attestation · ${left} left`;
}

/**
 * What proving brings, in one line: the rate when the server names both fees
 * (`Prove: 0.15% fee instead of 0.22% for 24h`), else the tier it names, else
 * what proving does. Never a figure the server did not give.
 */
export function proveText(input: {
  tier: TierName | null;
  saving: Saving | null;
  offer: PolicyTier | null;
}): string {
  const { tier, saving, offer } = input;
  if (saving !== null)
    return `Prove: ${formatBps(saving.toBps)} fee instead of ${formatBps(saving.fromBps)} for 24h`;
  if (tier !== null) return `Prove to unlock ${tier} for 24h`;
  if (offer !== null) return `Prove: ${POLICY_OFFERS[offer]} · lasts 24h`;
  return "No proof on record";
}

/** A provider's own tip: its name, and `test signer` on a staging stand-in key. */
export function providerTip(provider: ProviderDisplay): string {
  return provider.testSigner ? `${provider.name} · test signer` : provider.name;
}

export function trustRowView(input: {
  pick: TrustPick;
  record: ReceiptRecord | null;
  /**
   * Every provider a record may name as its signer (`settings.signers`: the
   * config providers plus a named 0x04-only provider such as World ID's 4).
   * Badges only: who counts toward an M of N is the record's own signers.
   */
  providers: readonly ProviderDisplay[];
  tier: { tier: TierName | null; fee: string | null };
  /** The policy tier of the proof Prove would make. */
  offer: PolicyTier | null;
  /** The rate proving would bring on this route, or null (`savings.ts`); a held proof shows none. */
  saving: Saving | null;
}): TrustRowView {
  const { pick, saving } = input;
  const { tier } = input.tier;
  if (pick.kind === "checking") {
    const text = pick.failed ? "Could not read your proof · retrying" : "Reading your proof";
    return {
      state: "checking",
      policy: null,
      word: "Checking",
      rate: null,
      left: null,
      badges: [],
      rules: null,
      by: null,
      tip: text,
      label: `Trust: ${text.toLowerCase().replace(" · ", ", ")}`,
    };
  }
  if (pick.kind === "none") {
    const tip = proveText({ tier, saving, offer: input.offer });
    return {
      state: "none",
      policy: null,
      word: "Prove",
      rate: saving === null ? null : `${formatBps(saving.toBps)} fee`,
      left: null,
      badges: [],
      rules: null,
      by: null,
      tip,
      label: `Trust: no proof. ${tip}. Open to prove`,
    };
  }
  const byId = new Map(input.providers.map((provider) => [provider.id, provider]));
  const badges = signerIds(input.record).map(
    (id) =>
      byId.get(id) ?? {
        id,
        name: `Provider ${id}`,
        caption: null,
        initials: id.slice(0, 2),
        logo: null,
        testSigner: false,
      },
  );
  const record = input.record;
  const policy = heldPolicy(record, badges);
  // `2 signed, 2 required: ...` for an M-of-N record, else just who signed.
  const multi = record !== null && record.proofType === 9;
  const by =
    badges.length === 0
      ? "an unread provider"
      : multi
        ? `${String(countedSigners(badges))} signed, ${String(record.thresholdM)} required: ${signedBy(badges)}`
        : signedBy(badges);
  const leftText = leftShort(pick.left);
  const rules = rulesOf(pick.reading.jurisdictionId);
  const word = tier ?? "Valid";
  const tip = validText(rules, leftText);
  const expiring = pick.left < EXPIRING_SECONDS;
  // The marks are their own controls; the name says the state, the time and the rules.
  const label = `Trust: ${tier === null ? "" : `${tier}, `}valid ${rules.name} attestation, ${leftText} left${expiring ? ", open to renew" : ""}`;
  return {
    state: expiring ? "expiring" : "valid",
    policy,
    word,
    rate: null,
    left: expiring ? leftText : null,
    badges,
    rules,
    by,
    tip,
    label,
  };
}
