/**
 * The Trust row (Candidate D, Swap panel): the From wallet's ERC-8262 proof
 * as one compact button, as a pure function of the status reads.
 *
 *     valid     [doc+check] Trust: Proven (H)(Z)
 *     expiring  [doc+clock] Trust: Proven (H)(Z) 1h 12m     under 2 h left
 *     none      [dashed]    Trust: Prove                     never proved, expired,
 *                                                             withdrawn, invalidated
 *     checking  [dashed]    Trust: reading                   not read yet, a failed
 *                                                             read, or a stale one
 *
 * The row reads every proof type and jurisdiction the deploy offers
 * (`pickTrust`) and shows the valid one that lasts longest. Time is chain
 * time advanced by the device clock since the read (`liveSeconds`), so the
 * time left ticks between reads. A tier name and fee show only when the
 * server names them in what a proof unlocks (`unlockTier`); a proof alone
 * reads "Proven", since tiers are score-based.
 */

import type { TierName } from "@xochi/client";

import type { CredentialStatus, PanelProofType } from "./flow.js";
import { signersPhrase, type ProviderDisplay } from "./providerCatalog.js";
import type { ReceiptRecord } from "./receipt.js";
import { formatLeft } from "./receiptView.js";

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

export type TrustRowState = "valid" | "expiring" | "none" | "checking";

export interface TrustRowView {
  state: TrustRowState;
  /** The row's word: the named tier or `Proven`, `Prove`, or `reading`. */
  word: string;
  /** `1h 12m`, on the row while expiring. */
  left: string | null;
  /** The providers that signed, in record order; none until a record is read. */
  badges: readonly ProviderDisplay[];
  /** The tooltip, one line per entry (pointer users; the label carries it all). */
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

export function trustRowView(input: {
  pick: TrustPick;
  record: ReceiptRecord | null;
  providers: readonly ProviderDisplay[];
  tier: { tier: TierName | null; fee: string | null };
  /** The chain the proof is read on (`Base Sepolia`). */
  network: string;
}): TrustRowView {
  const { pick, network } = input;
  const { tier, fee } = input.tier;
  if (pick.kind === "checking") {
    const text = pick.failed ? "Could not read your proof · retrying" : "Reading your proof";
    return {
      state: "checking",
      word: "reading",
      left: null,
      badges: [],
      tip: [text, network],
      label: `Trust: ${text.toLowerCase()}, ${network}`,
    };
  }
  if (pick.kind === "none") {
    const first =
      tier === null
        ? "No proof on record"
        : `Prove to unlock ${tier}${fee === null ? "" : ` (${fee} fee)`}`;
    return {
      state: "none",
      word: "Prove",
      left: null,
      badges: [],
      tip: [first, network],
      // The pointer tip's words, for every user: the tier and fee it unlocks.
      label: `Trust: no proof on ${network}${tier === null ? "" : `, prove to unlock ${tier}${fee === null ? "" : ` (${fee} fee)`}`}, open to prove`,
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
  const by = badges.length > 0 ? `by ${signersPhrase(badges)}` : "by an unread provider";
  const leftText = formatLeft(pick.left);
  const word = tier ?? "Proven";
  if (pick.left < EXPIRING_SECONDS) {
    return {
      state: "expiring",
      word,
      left: leftText,
      badges,
      tip: [`${tier ?? "Proof"} ends in ${leftText} · click to renew`, `${by} · ${network}`],
      label: `Trust: ${word}, ends in ${leftText}, ${by}, ${network}, open to renew`,
    };
  }
  return {
    state: "valid",
    word,
    left: null,
    badges,
    tip: [`${word}${fee === null ? "" : `, ${fee} fee`} · ${leftText} left`, `${by} · ${network}`],
    label: `Trust: ${word}${fee === null ? "" : `, ${fee} fee`}, ${leftText} left, ${by}, ${network}`,
  };
}
