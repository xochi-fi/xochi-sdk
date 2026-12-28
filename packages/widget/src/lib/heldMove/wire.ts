/**
 * Riddler's held-move wire (item 633, final 2026-12-22): `POST /xochi/claim/held/prepare`
 * and `/submit`, proxied by the Worker under `/api/stealth` (the proxy routes are not
 * built yet). Token amounts are decimal strings; `retryAfter` is an integer (at most a day).
 */

import { z } from "zod";

export const HELD_PREPARE_PATH = "/api/stealth/claim/held/prepare";
export const HELD_CASHOUT_PREPARE_PATH = "/api/stealth/claim/held/cashout/prepare";
export const HELD_SUBMIT_PATH = "/api/stealth/claim/held/submit";

export const HELD_REFUSALS = [
  "partial_not_supported",
  "chain_unsupported",
  "token_unsupported",
  "nothing_to_move",
  "destination_invalid",
  "ownership_proof_invalid",
  "announcement_invalid",
  "recipient_cannot_move_token",
  "fee_too_high",
  "not_eligible",
  "free_move_used",
  "daily_budget_exhausted",
  "move_too_costly",
  "sponsorship_unavailable",
  "paymaster_refused",
  "rate_limited",
  "account_unsupported",
] as const;

export type HeldRefusal = (typeof HELD_REFUSALS)[number];

/**
 * Submit codes. How each submit answer reads (sent, not sent, maybe sent) is `sendHeld`'s
 * rule in flow.ts (Riddler 6c33671c2).
 * Riddler's code is `validation_failed`; `validation` is the earlier draft's.
 */
const SUBMIT_CODES = [
  "bundler_refused",
  "authorization_signature_required",
  "authorization_signature_invalid",
  "validation",
  "validation_failed",
  "bundler_unavailable",
  "temporarily_unavailable",
  "prepare_expired",
  "internal_error",
] as const;

/** Refusals only a cash-out gives (item 719), from prepare and, for most, submit. */
const CASHOUT_CODES = [
  "sale_invalid",
  "amount_below_minimum",
  "amount_over_cap",
  "rate_out_of_band",
  "deposit_not_found",
  "cashout_not_enabled",
  "sale_paused",
  "active_intent_blocks_withdrawal",
] as const;

const HELD_CODES = [...HELD_REFUSALS, ...SUBMIT_CODES, ...CASHOUT_CODES] as const;

export type HeldCode = (typeof HELD_CODES)[number];

const bigint = z
  .string()
  .regex(/^\d{1,78}$/u)
  .transform((value) => BigInt(value));
const hex = z.string().regex(/^0x[0-9a-fA-F]*$/u);

export interface HeldAnnouncementRequest {
  schemeId: 1;
  ephemeralPubKey: string;
  viewTag: number;
}

export interface HeldPrepareRequest {
  chainId: number;
  heldAddress: string;
  token: string;
  destination: string;
  announcement?: HeldAnnouncementRequest;
  sourceAddress: string;
  fundingTxHash?: string;
  ownershipProof: string;
  proofIssuedAt: number;
}

/** What a sale at the live rate adds, all of it. */
export interface HeldMarketRequest {
  rateMode: "market";
  spreadBps: number;
  maxStaleness: number;
  oracleAdapter: string;
  oracleFeed: string;
  oracleInvert: boolean;
}

/** A sale's terms as Riddler encodes them. */
export interface HeldSaleRequest extends Partial<HeldMarketRequest> {
  escrow: string;
  paymentMethod: string;
  payeeDetails: string;
  gatingService: string;
  currency: string;
  amount: string;
  minConversionRate: string;
  intentMin: string;
  intentMax: string;
  intentGuardian: string;
}

/**
 * `POST /xochi/claim/held/cashout/prepare` (item 719, Riddler item 720); answers as a
 * held-move prepare, whose other extra fields (`reserve`, `lockedAmount`, `freesAt`) are unused.
 */
export type HeldCashoutRequest = {
  chainId: number;
  heldAddress: string;
  token: string;
  ownershipProof: string;
  proofIssuedAt: number;
} & (
  | { action: "open"; sale: HeldSaleRequest }
  | { action: "withdraw"; escrow: string; depositId: string }
);

export const heldPrepareSchema = z.object({
  userOpHash: hex,
  chainId: z.number().int().positive(),
  entryPoint: z.string(),
  userOperation: z.record(z.string(), z.unknown()),
  eip7702Auth: z.unknown().optional(),
  mode: z.enum(["self_pay", "sponsored", "native"]),
  amountOut: bigint,
  feeCap: bigint,
  carriesRecipientCredit: z.boolean().optional(),
  validUntil: z
    .union([
      z
        .string()
        .regex(/^\d{1,12}$/u)
        .transform(Number),
      z.null(),
    ])
    .optional(),
  /**
   * An open only: whether another address ever listed this payout account on Peer. It only
   * colours a line, so anything else is read as absent and never fails the prepare.
   */
  payeeSeen: z.enum(["elsewhere", "not_seen", "unknown"]).optional().catch(undefined),
});

export type HeldPrepared = z.infer<typeof heldPrepareSchema>;

export const heldRefusalSchema = z.object({
  code: z.enum(HELD_CODES),
  retryAfter: z.number().int().nonnegative().max(86_400).optional(),
});

export interface HeldSubmitRequest {
  /** The chain prepare served; the Xochi API routes by it and strips it before Riddler. */
  chainId: number;
  userOpHash: string;
  signature: string;
  authorizationSignature?: string;
}

export const heldSubmitSchema = z.object({
  status: z.enum(["landed", "pending", "reverted"]),
  txHash: hex.optional(),
  opHash: hex.optional(),
  feeCharged: bigint.optional(),
  /** The sale a landed cash-out opened. */
  depositId: z
    .string()
    .regex(/^\d{1,78}$/u)
    .optional(),
  announced: z.enum(["delivered", "pending", "not_applicable"]).optional(),
});

export type HeldSubmitted = z.infer<typeof heldSubmitSchema>;

/**
 * Chains whose ERC-5564 announcer Riddler pins; elsewhere an announcement is refused. 84532
 * (Base Sepolia, testnet only) takes the same singleton from the testnet deploy's
 * `XOCHI_ANNOUNCER_ADDRESS`, not from Riddler's canonical list.
 */
export const ANNOUNCE_CHAINS: ReadonlySet<number> = new Set([8453, 42161, 100, 4663, 84532]);
