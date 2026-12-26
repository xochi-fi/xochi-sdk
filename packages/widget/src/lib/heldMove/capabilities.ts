/**
 * Riddler's held-move flags in `/capabilities` (false until set, and on any other value):
 * `heldMove` gates held moves, `heldMoveAnnouncement` their one-time address, and
 * `claimAnnouncement` a claimable payout's (P') one-time address. `heldCashout` gates
 * selling a held address's USDC on Peer and `heldCashoutWithdraw` taking it back (item 719),
 * so opening can be switched off while open sales can still be withdrawn. Top-level
 * camelCase booleans, beside the snake_case fields.
 */

export interface HeldMoveFlags {
  heldMove: boolean;
  heldMoveAnnouncement: boolean;
  claimAnnouncement: boolean;
  heldCashout: boolean;
  heldCashoutWithdraw: boolean;
}

export const HELD_MOVE_OFF: HeldMoveFlags = {
  heldMove: false,
  heldMoveAnnouncement: false,
  claimAnnouncement: false,
  heldCashout: false,
  heldCashoutWithdraw: false,
};

export function heldMoveFlags(raw: Record<string, unknown> | null | undefined): HeldMoveFlags {
  if (!raw) return HELD_MOVE_OFF;
  return {
    heldMove: raw.heldMove === true,
    heldMoveAnnouncement: raw.heldMoveAnnouncement === true,
    claimAnnouncement: raw.claimAnnouncement === true,
    heldCashout: raw.heldCashout === true,
    heldCashoutWithdraw: raw.heldCashoutWithdraw === true,
  };
}
