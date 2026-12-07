/**
 * The Trust row (Candidate D, Swap panel): the From wallet's ERC-8262 proof
 * as one compact button, as a pure function of the credential state.
 *
 *     valid     [doc+check] Trust: Verified (H)(Z)
 *     expiring  [doc+clock] Trust: Verified (H)(Z) 1h 12m    under 2 h left
 *     none      [dashed]    Trust: Standard · Prove           never proved, expired,
 *                                                              withdrawn, invalidated
 *     checking  [dashed]    Trust: ...                         status not read yet
 *
 * The tier a valid proof stands for is `PROOF_TIER` (Verified); fees come from
 * `@xochi/client`'s `TIERS` (its fee schedule), shown only while the server
 * says trust economics is live, else "fees unchanged". Badges are only the
 * providers that signed the recorded proof (the 0x04 provider, the 0x09
 * signers), when the recording transaction was read. Time is chain time
 * (`checkedAt`), as on the receipt.
 */

import { TIERS, type TierName } from "@xochi/client";

import type { CredentialStatus } from "./flow.js";
import { providerLabel, type ProviderDisplay } from "./providerCatalog.js";
import type { ReceiptRecord } from "./receipt.js";
import { formatLeft } from "./receiptView.js";

/** The tier a valid ERC-8262 proof stands for on the Trust row. */
export const PROOF_TIER: TierName = "Verified";
/** The tier without a proof. */
export const BASE_TIER: TierName = "Standard";
/** Under this much time left, the row turns amber and asks to renew. */
export const EXPIRING_SECONDS = 2 * 3600;

export type TrustRowState = "valid" | "expiring" | "none" | "checking";

export interface TrustRowView {
  state: TrustRowState;
  tier: TierName;
  /** `0.15%`: the tier's stablecoin headline fee, or null while fees are not live. */
  fee: string | null;
  /** `1h 12m`, on the row while expiring. */
  left: string | null;
  /** The providers that signed, in record order. */
  badges: readonly ProviderDisplay[];
  /** The tooltip, one line per entry. */
  tip: readonly string[];
  /** The button's accessible name: state in words, never colour alone. */
  label: string;
}

/** `0.15%`, from the fee schedule. */
export function tierFee(tier: TierName): string {
  const info = TIERS.find((entry) => entry.name === tier);
  if (info === undefined) throw new Error(`no tier ${tier}`);
  return `${info.rate.toFixed(2)}%`;
}

/** Provider ids that signed the recorded proof, as strings. */
export function signerIds(record: ReceiptRecord | null): readonly string[] {
  if (record === null) return [];
  return record.proofType === 9
    ? record.signers.map((id) => String(id))
    : [String(record.providerId)];
}

export function trustRowView(input: {
  status: CredentialStatus | null;
  record: ReceiptRecord | null;
  /** Chain seconds the status was read at; null before the first read. */
  checkedAt: number | null;
  providers: readonly ProviderDisplay[];
  /** Whether a tier changes fees at all (the server's trust economics switch). */
  feesLive: boolean;
}): TrustRowView {
  const { status, checkedAt } = input;
  if (status === null || checkedAt === null) {
    return {
      state: "checking",
      tier: BASE_TIER,
      fee: null,
      left: null,
      badges: [],
      tip: ["Reading your proof"],
      label: "Trust: reading your proof",
    };
  }
  const left = status.state === "valid" ? status.expiresAt - checkedAt : 0;
  if (status.state !== "valid" || left <= 0) {
    const fee = input.feesLive ? tierFee(BASE_TIER) : null;
    return {
      state: "none",
      tier: BASE_TIER,
      fee,
      left: null,
      badges: [],
      tip: [`${BASE_TIER} fees · prove to unlock ${PROOF_TIER}`],
      label: `Trust: ${BASE_TIER}, no proof, open to prove`,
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
        testSigner: false,
      },
  );
  const by =
    badges.length > 0 ? `by ${badges.map(providerLabel).join(", ")}` : "by an unread provider";
  const leftText = formatLeft(left);
  const fee = input.feesLive ? tierFee(PROOF_TIER) : null;
  if (left < EXPIRING_SECONDS) {
    return {
      state: "expiring",
      tier: PROOF_TIER,
      fee,
      left: leftText,
      badges,
      tip: [`${PROOF_TIER} ends in ${leftText} · click to renew`],
      label: `Trust: ${PROOF_TIER}, ends in ${leftText}, open to renew`,
    };
  }
  return {
    state: "valid",
    tier: PROOF_TIER,
    fee,
    left: null,
    badges,
    tip: [
      `✓ ${PROOF_TIER} · ${fee === null ? "fees unchanged" : `${fee} fee`} · ${leftText} left`,
      by,
    ],
    label: `Trust: ${PROOF_TIER}, ${leftText} left, ${by}`,
  };
}
