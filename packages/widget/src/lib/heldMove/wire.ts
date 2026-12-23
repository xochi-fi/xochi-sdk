/**
 * Riddler's held-move wire (item 633, final 2026-12-22): `POST /xochi/claim/held/prepare`
 * and `/submit`, proxied by the Worker under `/api/stealth` (the proxy routes are not
 * built yet). Token amounts are decimal strings; `retryAfter` is an integer (at most a day).
 */

import { z } from "zod";

export const HELD_PREPARE_PATH = "/api/stealth/claim/held/prepare";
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
 * Submit answers by HTTP status, within 11 s: 422 (and the multi-claim 400) never broadcast;
 * 503 (bundler_unavailable, temporarily_unavailable, rate_limited) never reached the bundler,
 * so resubmit the same op after `retryAfter`; 200 `pending` (an op still unsettled at the
 * deadline) polls the same op, then waits for the nonce; a 500 `internal_error` (Riddler
 * #1665) comes only before any send attempt, so it is final and never sent; 410 (prepare_expired) and anything
 * else say nothing about broadcast.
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

const HELD_CODES = [...HELD_REFUSALS, ...SUBMIT_CODES] as const;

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
  announced: z.enum(["delivered", "pending", "not_applicable"]).optional(),
});

export type HeldSubmitted = z.infer<typeof heldSubmitSchema>;

/** Chains whose ERC-5564 announcer Riddler pins; elsewhere an announcement is refused. */
export const ANNOUNCE_CHAINS: ReadonlySet<number> = new Set([8453, 42161, 100, 4663]);
