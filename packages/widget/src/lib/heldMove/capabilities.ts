/**
 * Riddler's held-move flags in `/capabilities` (false until set, and on any other value):
 * `heldMove` gates held moves, `heldMoveAnnouncement` their one-time address, and
 * `claimAnnouncement` a claimable payout's (P') one-time address. Top-level camelCase
 * booleans, beside the snake_case fields.
 */

export interface HeldMoveFlags {
  heldMove: boolean;
  heldMoveAnnouncement: boolean;
  claimAnnouncement: boolean;
}

export const HELD_MOVE_OFF: HeldMoveFlags = {
  heldMove: false,
  heldMoveAnnouncement: false,
  claimAnnouncement: false,
};

export function heldMoveFlags(raw: Record<string, unknown> | null | undefined): HeldMoveFlags {
  if (!raw) return HELD_MOVE_OFF;
  return {
    heldMove: raw.heldMove === true,
    heldMoveAnnouncement: raw.heldMoveAnnouncement === true,
    claimAnnouncement: raw.claimAnnouncement === true,
  };
}
