/**
 * The Trust row (Candidate D, Swap panel): the From wallet's ERC-8262 proof
 * as one compact button, as a pure function of the status reads.
 *
 *     valid     [doc+check] Trust: 2+ attestors (H)(Z) testnet
 *     expiring  [doc+clock] Trust: 2+ attestors (H)(Z) testnet 1h 12m  under 2 h left
 *     none      [dashed]    Trust: Prove to save $3.18       never proved, expired,
 *                                                             withdrawn, invalidated
 *     checking  [dashed]    Trust: reading                   not read yet, a failed
 *                                                             read, or a stale one
 *
 * The row reads every proof type and jurisdiction the deploy offers
 * (`pickTrust`) and shows the valid one that lasts longest. Time is chain
 * time advanced by the device clock since the read (`liveSeconds`), so the
 * time left ticks between reads.
 *
 * Its word is the policy tier the held proof meets, the floor solvers declare
 * they fill (`heldPolicy`), from its read record only: `2+ attestors` needs a
 * 0x09 with M >= 2 and at least two distinct counted signers, Xochi counted
 * once (`countedSigners`); anything else is `1 attestor`, and before the
 * record is read the word is `reading`. The plan's third tier, sanctions
 * only, is an unsigned proof the widget does not make. A fee tier and fee
 * show only in the tooltip and only as the server names them (`unlockTier`).
 * A saving is stated only without a proof, from that fee and the quote
 * (`savings.ts`); a held proof says what it covers, never what it saves.
 */

import type { TierName } from "@xochi/client";

import type { CredentialStatus, PanelProofType } from "./flow.js";
import { signersPhrase, type ProviderDisplay } from "./providerCatalog.js";
import type { ReceiptRecord } from "./receipt.js";
import { formatLeft } from "./receiptView.js";
import { rulesOf, type Rules } from "./rules.js";
import { formatBps, savingShort, type Saving } from "./savings.js";

/** Under this much time left, the row turns amber and asks to renew. */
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

/** The row's word for a tier (wording only; `two` is the floor: two or more distinct providers). */
export const POLICY_WORDS: Readonly<Record<PolicyTier, string>> = {
  sanctions: "Sanctions only",
  one: "1 provider",
  two: "2 providers",
};

/** What a tier lets happen, when the server names no fee to save. */
export const POLICY_FILLS: Readonly<Record<PolicyTier, string>> = {
  sanctions: "lets sanctions-only solvers fill your orders",
  one: "lets 1-provider solvers fill your orders",
  two: "lets 2-provider solvers fill your orders",
};

export type TrustRowState = "valid" | "expiring" | "none" | "checking";

export interface TrustRowView {
  state: TrustRowState;
  /** The held proof's policy tier, from its read record; null before it is read or without a proof. */
  policy: PolicyTier | null;
  /** The row's word: the policy tier, `Prove`, or `reading`. */
  word: string;
  /** `save $3.18` or `save 0.07%` beside Prove, in coral; null without a saving. */
  save: string | null;
  /** `1h 12m`, on the row while expiring. */
  left: string | null;
  /** The providers that signed, in record order; none until a record is read. */
  badges: readonly ProviderDisplay[];
  /** The rules the proof is filed under (the tooltip's last line carries its mark). */
  rules: Rules | null;
  /** Who signed, in full (`2 signed, 2 required: ...`), for the receipt and the name; null without a proof. */
  by: string | null;
  /** The tooltip, one line per entry, two at most (pointer users; the label carries it all). */
  tip: readonly string[];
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
 * The tooltip's short signer list: names only, Xochi once as `Xochi`, and
 * `(test)` once when every key is a test signer (else after each stand-in):
 * `Human Passport, ZKPassport (test)`.
 */
export function signersShort(badges: readonly ProviderDisplay[]): string {
  const own = badges.some((provider) => provider.own === true);
  const others = badges.filter((provider) => provider.own !== true);
  const allTest = badges.length > 0 && badges.every((provider) => provider.testSigner);
  const names = [
    ...(own ? ["Xochi"] : []),
    ...others.map((provider) =>
      !allTest && provider.testSigner ? `${provider.name} (test)` : provider.name,
    ),
  ];
  return `${names.join(", ")}${allTest ? " (test)" : ""}`;
}

/** `18h` from 2 h up, else `1h 12m`: how long a proof still covers, as the row says it. */
export function leftShort(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  return hours >= 2 ? `${String(hours)}h` : formatLeft(seconds);
}

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** `covers your orders for 18h`: a proof is reused by every order in its life. */
export function coversText(left: string): string {
  return `covers your orders for ${left}`;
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
  /** What proving would save on the order on screen, or null (`savings.ts`); a held proof shows none. */
  saving: Saving | null;
  /** The chain the proof is read on (`Base Sepolia`). */
  network: string;
}): TrustRowView {
  const { pick, network, saving } = input;
  const { tier, fee } = input.tier;
  if (pick.kind === "checking") {
    const text = pick.failed ? "Could not read your proof · retrying" : "Reading your proof";
    return {
      state: "checking",
      policy: null,
      word: "reading",
      save: null,
      left: null,
      badges: [],
      rules: null,
      by: null,
      tip: [text, network],
      label: `Trust: ${text.toLowerCase()}, ${network}`,
    };
  }
  if (pick.kind === "none") {
    // The saving when there is one, else the fee tier the server names, else
    // what the policy tier lets happen: never a made-up figure.
    const offer = input.offer;
    const first =
      saving !== null
        ? `Prove to pay ${formatBps(saving.toBps)} instead of ${formatBps(saving.fromBps)}`
        : tier !== null
          ? `Prove to unlock ${tier}${fee === null ? "" : ` (${fee} fee)`}`
          : offer !== null
            ? `Proving ${POLICY_FILLS[offer]}`
            : "No proof on record";
    const reuse =
      saving === null
        ? null
        : saving.usd === null
          ? `Saves ${formatBps(saving.diffBps)} on every swap for 24h`
          : `Saves ${savingShort(saving).slice(5)} here, ${formatBps(saving.diffBps)} on every swap for 24h`;
    // Two lines at most: what proving brings, then its reach or the chain.
    const tip = [first, reuse ?? network];
    return {
      state: "none",
      policy: null,
      word: "Prove",
      save: saving === null ? null : savingShort(saving),
      left: null,
      badges: [],
      rules: null,
      by: null,
      tip,
      label: `Trust: no proof on ${network}, ${[first, reuse]
        .filter((line): line is string => line !== null)
        .map(lowerFirst)
        .join(", ")}, open to prove`,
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
  // `3 signed, 2 required` (Xochi counted once) for an M-of-N record.
  // `2 signed, 2 required: ...` for an M-of-N record, else just who signed;
  // the accessible name reads it after "by" when there are no counts.
  const multi = record !== null && record.proofType === 9;
  const by =
    badges.length === 0
      ? "an unread provider"
      : multi
        ? `${String(countedSigners(badges))} signed, ${String(record.thresholdM)} required: ${signedBy(badges)}`
        : signedBy(badges);
  const byName = multi && badges.length > 0 ? by : `by ${by}`;
  const leftText = leftShort(pick.left);
  const word = policy === null ? "reading" : POLICY_WORDS[policy];
  const rules = rulesOf(pick.reading.jurisdictionId);
  // A held proof covers orders; it is not credited with a saving (the quote
  // on screen may still charge the full fee). The fee tier, only as named.
  const span = coversText(leftText);
  const head = policy === null ? "Reading who signed" : word;
  // The tooltip, two lines at most: the word, the time left and the fee the
  // server names; then who signed and the rules. The accessible name keeps
  // the full account (`2 signed, 2 required: ...`, the fee tier, the chain).
  const feeText = fee === null ? "" : ` · ${fee} fee`;
  const gain = tier !== null ? `${tier}${fee === null ? "" : `, ${fee} fee`}` : null;
  const who = badges.length > 0 ? signersShort(badges) : "an unread provider";
  const tip = [`${head} · ${leftText} left${feeText}`, `${who} · ${rules.code} rules`];
  if (pick.left < EXPIRING_SECONDS) {
    return {
      state: "expiring",
      policy,
      word,
      save: null,
      left: leftText,
      badges,
      rules,
      by,
      tip,
      label: `Trust: ${head}, ends in ${leftText}${gain === null ? "" : `, ${gain}`}, ${byName}, ${rules.name}, ${network}, open to renew`,
    };
  }
  return {
    state: "valid",
    policy,
    word,
    save: null,
    left: null,
    badges,
    rules,
    by,
    tip,
    label: `Trust: ${head}, ${span}${gain === null ? "" : `, ${gain}`}, ${byName}, ${rules.name}, ${network}`,
  };
}
