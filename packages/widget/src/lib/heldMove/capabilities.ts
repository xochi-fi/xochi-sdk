/**
 * Riddler's held-move flags in `/capabilities` (false until set, and on any other value):
 * `heldMove` gates held moves, `heldMoveAnnouncement` their one-time address, and
 * `claimAnnouncement` a claimable payout's (P') one-time address. `heldCashout` gates
 * selling a held address's USDC on Peer and `heldCashoutWithdraw` taking it back (item 719),
 * so opening can be switched off while open sales can still be withdrawn. Top-level
 * camelCase booleans, beside the snake_case fields.
 *
 * `heldCashoutTerms` says what a sale may be, and is null while opening is off. Cash out
 * stays off when it can't be read.
 */

import { z } from "zod";

/** The most an open may be told to leave behind: a Withdraw's highest fee. */
export const RESERVE_MAX = 250_000n;

const units = z
  .string()
  .regex(/^\d{1,78}$/u)
  .transform((value) => BigInt(value));

const termsSchema = z
  .object({
    apps: z.record(z.string(), z.array(z.string())),
    maxAmount: units,
    reserve: units.refine((value) => value <= RESERVE_MAX),
  })
  .transform(({ apps, ...amounts }) => ({
    ...amounts,
    apps: Object.keys(apps).filter((app) => apps[app]!.includes("USD")),
  }));

export interface CashoutTerms {
  /** The apps it takes sales to in USD, the one currency offered here. */
  apps: readonly string[];
  /** The most one sale may be, in USDC base units. */
  maxAmount: bigint;
  /** What an open leaves at the address beside the fee, in USDC base units. */
  reserve: bigint;
}

export interface HeldMoveFlags {
  heldMove: boolean;
  heldMoveAnnouncement: boolean;
  claimAnnouncement: boolean;
  heldCashout: boolean;
  heldCashoutWithdraw: boolean;
  cashoutTerms: CashoutTerms | null;
}

export const HELD_MOVE_OFF: HeldMoveFlags = {
  heldMove: false,
  heldMoveAnnouncement: false,
  claimAnnouncement: false,
  heldCashout: false,
  heldCashoutWithdraw: false,
  cashoutTerms: null,
};

export function heldMoveFlags(raw: Record<string, unknown> | null | undefined): HeldMoveFlags {
  if (!raw) return HELD_MOVE_OFF;
  const parsed = termsSchema.safeParse(raw.heldCashoutTerms);
  const cashoutTerms = raw.heldCashout === true && parsed.success ? parsed.data : null;
  return {
    heldMove: raw.heldMove === true,
    heldMoveAnnouncement: raw.heldMoveAnnouncement === true,
    claimAnnouncement: raw.claimAnnouncement === true,
    heldCashout: cashoutTerms !== null,
    heldCashoutWithdraw: raw.heldCashoutWithdraw === true,
    cashoutTerms,
  };
}
