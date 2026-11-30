/**
 * Cash out from Stealth (`peer_offramp`): which scanned payments qualify, what source a
 * cash-out spends, the user-facing copy, and the live port to the Worker.
 *
 * The source is always the announced stealth account and the key is always the per-payment
 * stealth key. Nothing here reads, accepts or sends the connected wallet.
 */

import {
  announcedPayout,
  decodeAnnouncementMetadata,
  encodeRefundMetaAddress,
  type CashoutAccount,
  type PreparedCashout,
  type StealthKeys,
} from "@xochi/signer";
import {
  CASHOUT_PATHS,
  TRUSTED_7702_DELEGATES,
  cashoutErrorCode,
  parseCashoutRails,
  type CashoutRail,
  type CashoutCancelBody,
  type CashoutPrepareBody,
  type CashoutStatus,
  type CashoutStatusBody,
  type CashoutSubmitBody,
} from "@xochi/client";
import { bytesToHex, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import type { ChainStealthPayment } from "../../hooks/useStealthScanner.js";
import { apiGet, apiPost } from "../../lib/api.js";
import type { StealthCashoutConfig } from "../../config.js";

/** The spend a cash-out makes, read only from the scan. */
export interface CashoutSource {
  originChainId: number;
  /** The announced funded account. */
  stealthAddress: string;
  /** address(P'). */
  signerAddress: string;
  stealthPrivHex: Hex;
  token: string;
  amount: bigint;
  account: CashoutAccount;
}

/** The source for a scanned payment, or null when it cannot be cashed out. */
export function cashoutSource(
  payment: ChainStealthPayment,
  config: StealthCashoutConfig | undefined,
  minimum: bigint | null = config?.minimumAtomic ?? null,
): CashoutSource | null {
  if (!config || !payment.stealthPrivKey || payment.stealthPrivKey.length === 0) return null;
  const token = config.pin.originTokens[payment.chainId];
  const payout = announcedPayout(payment);
  if (!token || !payout || payout.token !== token.toLowerCase()) return null;
  if (minimum === null || payout.amount < minimum) return null;
  let account: CashoutAccount;
  if (payment.accountScheme === "eip7702") {
    account = { kind: "eip7702", trustedDelegates: TRUSTED_7702_DELEGATES[payment.chainId] ?? [] };
  } else {
    const meta = decodeAnnouncementMetadata(payment.announcement.metadata);
    if (!meta) return null;
    account = { kind: "simple_account", factory: meta.factory, salt: meta.salt };
  }
  const stealthPrivHex = bytesToHex(payment.stealthPrivKey);
  return {
    originChainId: payment.chainId,
    stealthAddress: payment.announcement.stealthAddress.toLowerCase(),
    signerAddress: privateKeyToAddress(stealthPrivHex).toLowerCase(),
    stealthPrivHex,
    token,
    amount: payout.amount,
    account,
  };
}

/**
 * Whether to offer Cash out for a payment: Ethereum or Base USDC, at or above the smallest
 * live minimum among `rails` (none: not offered). v1 cashes out the full payment.
 */
export function cashoutEligible(
  payment: ChainStealthPayment,
  config: StealthCashoutConfig | undefined,
  rails: readonly CashoutRailOption[],
): boolean {
  return cashoutSource(payment, config, cashoutMinimum(rails)) !== null;
}

/** One rail and currency the user can pick, with its live minimum and indicative rate. */
export interface CashoutRailOption {
  rail: string;
  label: string;
  currency: string;
  /** Smallest Base USDC (atomic) bucket. */
  minimum: bigint;
  /** Fiat per USDC x 10^8; prefills the rate floor. Null when none is observed. */
  indicativeRate: bigint | null;
}

/**
 * The options to offer: discovery when it lists any corridor, else the env config (the flag
 * is on, so the deploy chose those rails). `null` discovery means the server has the feature
 * off (`feature_disabled`): offer nothing.
 */
export function cashoutRailOptions(
  discovered: readonly CashoutRail[] | null,
  config: StealthCashoutConfig | undefined,
): CashoutRailOption[] {
  if (!config || discovered === null) return [];
  const label = (id: string) => config.rails.find((r) => r.id === id)?.label ?? id;
  if (discovered.length > 0) {
    return discovered.map((r) => ({
      rail: r.rail,
      label: label(r.rail),
      currency: r.currency,
      minimum: r.minBucketAmount,
      indicativeRate: r.indicativeRate,
    }));
  }
  return config.rails.flatMap((r) =>
    r.currencies.map((currency) => ({
      rail: r.id,
      label: r.label,
      currency,
      minimum: config.minimumAtomic,
      indicativeRate: null,
    })),
  );
}

/** The smallest minimum across options, or null when there are none. */
export function cashoutMinimum(rails: readonly CashoutRailOption[]): bigint | null {
  return rails.reduce<bigint | null>((m, r) => (m === null || r.minimum < m ? r.minimum : m), null);
}

/** A 10^8-scale rate as the decimal a user types ("0.985"). */
export function formatMinRate(rate: bigint): string {
  const whole = rate / 100_000_000n;
  const frac = (rate % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

/** Discovery, as the route and Trade read it: `null` when the server has the feature off. */
export async function loadCashoutRails(port: Pick<StealthCashoutPort, "rails">) {
  const res = await port.rails();
  if (!res.ok) return res.code === "feature_disabled" ? null : [];
  try {
    return parseCashoutRails(res.data);
  } catch {
    return [];
  }
}

/** The refund meta-address: the user's own keys, never anything wallet-derived. */
export function refundMetaAddressOf(keys: Pick<StealthKeys, "spendingPubKey" | "viewingPubKey">) {
  return encodeRefundMetaAddress(keys.spendingPubKey, keys.viewingPubKey);
}

/** `min_rate` from a decimal the user typed: fiat per USDC x 10^8. Null when invalid. */
export function parseMinRate(text: string): bigint | null {
  const m = /^(0|[1-9][0-9]{0,8})(?:\.([0-9]{1,8}))?$/.exec(text.trim());
  if (!m) return null;
  const rate = BigInt(m[1]!) * 100_000_000n + BigInt((m[2] ?? "").padEnd(8, "0") || "0");
  return rate > 0n ? rate : null;
}

// Copy: short lines, no explanations. Every string here is listed for owner approval.
export const CASHOUT_COPY = {
  action: "Cash out",
  title: "Cash out from Stealth",
  rail: "Rail",
  currency: "Currency",
  account: "Payout account",
  minRate: "Min rate",
  amount: "Amount",
  getQuote: "Get quote",
  listed: "Listed",
  fee: "Fee",
  remainder: "Back to Stealth",
  expires: "Quote expires",
  sign: "Sign and cash out",
  cancel: "Cancel order",
  close: "Close",
  refused: "Check failed. Nothing signed.",
  warning: [
    "Buyer sees your payout name.",
    "Not this Stealth address.",
    "Amount and time can hint.",
  ],
  info: "Details",
  delay: ["We wait a little before listing.", "This makes your order harder to match."],
  refund: ["Unsold funds come back privately.", "They arrive at a new Stealth address."],
} as const;

export const CASHOUT_STATUS_COPY: Record<CashoutStatus | "unknown", string> = {
  awaiting_approval: "Approving",
  funding: "Funding",
  listing_delayed: "Waiting to list",
  awaiting_buyer: "Listed",
  matched: "Buyer found",
  on_hold: "On hold",
  return_pending: "Returning",
  delivered: "Paid out",
  returned: "Returned",
  partially_delivered: "Partly paid out",
  cancelled: "Cancelled",
  expired: "Expired",
  unknown: "Checking",
};

export const CASHOUT_ERROR_COPY: Record<string, string> = {
  rail_unavailable: "Rail unavailable.",
  amount_out_of_range: "Amount out of range.",
  quote_expired: "Quote expired.",
  feature_disabled: "Cash out is off.",
  rate_limit_exceeded: "Too many tries. Wait.",
  approval_pending: "Approving. Retrying.",
  // A definitive approval failure: the existing refusal line, no new copy.
  approval_failed: CASHOUT_COPY.refused,
  cancel_unavailable: "Cannot cancel now.",
};
export const CASHOUT_ERROR_FALLBACK = "Try again.";

export type CashoutCall<T> = { ok: true; data: T } | { ok: false; code: string; status?: number };

/** The seam between the route and the Worker; tests substitute an in-memory port. */
export interface StealthCashoutPort {
  prepare(body: CashoutPrepareBody): Promise<CashoutCall<PreparedCashout>>;
  submit(body: CashoutSubmitBody): Promise<CashoutCall<unknown>>;
  status(body: CashoutStatusBody): Promise<CashoutCall<unknown>>;
  cancel(body: CashoutCancelBody): Promise<CashoutCall<unknown>>;
  /** GET discovery. */
  rails(): Promise<CashoutCall<unknown>>;
  nowSec(): number;
  /** A random lowercase bytes32. */
  random32(): string;
  sleep(ms: number): Promise<void>;
}

async function call<T>(path: string, body: unknown): Promise<CashoutCall<T>> {
  const result = await apiPost<T>(path, body);
  return result.success
    ? { ok: true, data: result.data }
    : {
        ok: false,
        code: cashoutErrorCode(result.error, result.errorCategory),
        status: result.status,
      };
}

const random32 = () =>
  "0x" +
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

export const liveStealthCashoutPort: StealthCashoutPort = {
  prepare: (body) => call<PreparedCashout>(CASHOUT_PATHS.prepare, body),
  submit: (body) => call(CASHOUT_PATHS.submit, body),
  status: (body) => call(CASHOUT_PATHS.status, body),
  cancel: (body) => call(CASHOUT_PATHS.cancel, body),
  rails: async () => {
    const result = await apiGet<unknown>(CASHOUT_PATHS.rails);
    return result.success
      ? { ok: true, data: result.data }
      : {
          ok: false,
          code: cashoutErrorCode(result.error, result.errorCategory),
          status: result.status,
        };
  },
  nowSec: () => Math.floor(Date.now() / 1000),
  random32,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
