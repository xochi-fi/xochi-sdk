import { expect, it } from "vitest";
import { HELD_MOVE_OFF, heldMoveFlags } from "./capabilities.js";

it("reads Riddler's held-move flags, off unless exactly true", () => {
  expect(heldMoveFlags(undefined)).toEqual(HELD_MOVE_OFF);
  expect(heldMoveFlags({})).toEqual(HELD_MOVE_OFF);
  expect(heldMoveFlags({ heldMove: "true", heldMoveAnnouncement: 1 })).toEqual(HELD_MOVE_OFF);
  expect(heldMoveFlags({ heldMove: true, claimAnnouncement: true })).toEqual({
    heldMove: true,
    heldMoveAnnouncement: false,
    claimAnnouncement: true,
    heldCashout: false,
    heldCashoutWithdraw: false,
  });
  expect(heldMoveFlags({ held_move: true, held_move_announcement: true })).toEqual(HELD_MOVE_OFF);
});
