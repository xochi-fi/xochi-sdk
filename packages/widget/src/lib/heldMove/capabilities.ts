/**
 * Riddler's held-move flags in `/capabilities` (false until set, and on any other value):
 * `heldMove` gates held moves, `heldMoveAnnouncement` their one-time address, and
 * `claimAnnouncement` a claimable payout's (P') one-time address. `heldCashout` gates
 * selling a held address's USDC on Peer and `heldCashoutWithdraw` taking it back (item 719),
 * so opening can be switched off while open sales can still be withdrawn. Top-level
 * camelCase booleans, beside the snake_case fields.
 *
 * `heldCashoutTerms` says what a sale may be, and is null while opening is off.
 * `heldCashoutWithdrawTerms` says what a withdraw may cost, also while opening is off.
 * Riddler can change every limit in them at any time, so none is copied here, and they are
 * read again before a sale or a withdraw is quoted. An action whose terms can't be read is
 * off, and so is opening a sale that could not be withdrawn. `heldCashoutMarkets` has the
 * server's addresses: where they are not the ones pinned here, the action is off too.
 */

import { parseUnits } from "viem";
import { z } from "zod";
import { servedMarket } from "../../ramp/peer/cashoutMarket.js";

const units = z
  .string()
  .regex(/^\d{1,78}$/u)
  .transform((value) => BigInt(value));

/** Dollars as USDC base units, one for one. */
const dollars = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,6})?$/u)
  .transform((value) => parseUnits(value, 6));
const share = z.number().int().min(0).max(9_999);
const seconds = z
  .number()
  .int()
  .positive()
  .max(2 ** 32 - 1);

/** A currency sold at the live rate: how far under it the floor goes, and the feed's age. */
const marketSchema = z.object({
  floor: z.object({ defaultBelowBps: share }),
  maxStaleness: z.object({ default: seconds }),
});

/**
 * Each fee limit comes in dollars and in base units at Riddler's own USDC price, which it
 * checks a fee by. The units are null while it has no price: it then takes USDC for a dollar.
 */
const feeUnits = units.nullable();

const termsSchema = z
  .object({
    apps: z.record(z.string(), z.array(z.string())),
    minAmount: units,
    maxAmount: units,
    reserve: units,
    maxParts: z.number().int().positive(),
    maxBelowReferenceBps: share,
    maxAboveReferenceBps: z.number().int().nonnegative(),
    usdFeedMaxStaleness: seconds,
    rateModes: z.record(z.string(), z.array(z.string())),
    market: marketSchema.nullable().catch(null),
    openMaxFeeUsd: dollars,
    openMaxFee: feeUnits,
    maxFeeBps: share,
  })
  .transform(({ apps, rateModes, market, openMaxFeeUsd, openMaxFee, ...limits }) => {
    const sold = (currency: string, mode: string) =>
      Object.keys(apps).filter(
        (app) => apps[app]!.includes(currency) && rateModes[currency]?.includes(mode),
      );
    return {
      ...limits,
      openMaxFee: openMaxFee ?? openMaxFeeUsd,
      apps: sold("USD", "fixed"),
      euro: market && {
        apps: sold("EUR", "market"),
        floorBelowBps: market.floor.defaultBelowBps,
        maxStaleness: market.maxStaleness.default,
      },
    };
  });

const withdrawTermsSchema = z
  .object({
    maxFeeUsd: dollars,
    maxFee: feeUnits,
    feeFloorUsd: dollars,
    feeFloor: feeUnits,
    maxFeeBps: share,
    reserve: units,
  })
  .transform(({ maxFeeUsd, maxFee, feeFloorUsd, feeFloor, ...rest }) => ({
    ...rest,
    maxFee: maxFee ?? maxFeeUsd,
    feeFloor: feeFloor ?? feeFloorUsd,
  }));

export interface CashoutTerms {
  /** The apps it takes sales to in USD at a fixed rate, the one kind offered on screen. */
  apps: readonly string[];
  /** The least a sale, or one buyer's part of it, may be, in USDC base units. */
  minAmount: bigint;
  /** The most one sale may be, in USDC base units. */
  maxAmount: bigint;
  /** What an open leaves at the address beside the fee, in USDC base units. */
  reserve: bigint;
  /** How many buyers may share a sale: the smallest part times this covers the amount. */
  maxParts: number;
  /** How far under and over the reference rate a sale may ask, in basis points. */
  maxBelowReferenceBps: number;
  maxAboveReferenceBps: number;
  /** The oldest answer of the USDC/USD feed, that reference, to go by, in seconds. */
  usdFeedMaxStaleness: number;
  /** Sales in EUR at the live rate; null while there are none. */
  euro: EuroTerms | null;
  /** What opening may cost: this share of the balance, in basis points, at most `openMaxFee`. */
  maxFeeBps: number;
  openMaxFee: bigint;
}

export interface EuroTerms {
  apps: readonly string[];
  /** How far under the live rate the least a buyer pays is set, in basis points. */
  floorBelowBps: number;
  /** Buyers can come while the feed's answer is at most this old, in seconds. */
  maxStaleness: number;
}

/**
 * What a withdraw may cost: a share of what comes back, but no less than `feeFloor` or
 * `reserve`, whichever is more, and never over `maxFee`. Amounts in USDC base units.
 */
export interface WithdrawTerms {
  maxFeeBps: number;
  feeFloor: bigint;
  reserve: bigint;
  maxFee: bigint;
}

export interface HeldMoveFlags {
  heldMove: boolean;
  heldMoveAnnouncement: boolean;
  claimAnnouncement: boolean;
  heldCashout: boolean;
  heldCashoutWithdraw: boolean;
  cashoutTerms: CashoutTerms | null;
  withdrawTerms: WithdrawTerms | null;
}

export const HELD_MOVE_OFF: HeldMoveFlags = {
  heldMove: false,
  heldMoveAnnouncement: false,
  claimAnnouncement: false,
  heldCashout: false,
  heldCashoutWithdraw: false,
  cashoutTerms: null,
  withdrawTerms: null,
};

export function heldMoveFlags(raw: Record<string, unknown> | null | undefined): HeldMoveFlags {
  if (!raw) return HELD_MOVE_OFF;
  const market = servedMarket(raw.heldCashoutMarkets);
  const withdraw = withdrawTermsSchema.safeParse(raw.heldCashoutWithdrawTerms);
  const withdrawTerms =
    market.withdraws && raw.heldCashoutWithdraw === true && withdraw.success ? withdraw.data : null;
  const open = termsSchema.safeParse(raw.heldCashoutTerms);
  const cashoutTerms =
    market.opens && raw.heldCashout === true && withdrawTerms !== null && open.success
      ? open.data
      : null;
  return {
    heldMove: raw.heldMove === true,
    heldMoveAnnouncement: raw.heldMoveAnnouncement === true,
    claimAnnouncement: raw.claimAnnouncement === true,
    heldCashout: cashoutTerms !== null,
    heldCashoutWithdraw: withdrawTerms !== null,
    cashoutTerms,
    withdrawTerms,
  };
}
