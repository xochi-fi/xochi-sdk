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
    cashoutTerms: null,
  });
  expect(heldMoveFlags({ held_move: true, held_move_announcement: true })).toEqual(HELD_MOVE_OFF);
});

it("takes cash-outs only on terms it can read", () => {
  const terms = {
    apps: { venmo: ["USD"], revolut: ["USD", "EUR"], n26: ["EUR"] },
    minAmount: "2000000",
    maxAmount: "1500000000",
    reserve: "400000",
    maxParts: 7,
    maxBelowReferenceBps: 0,
    maxAboveReferenceBps: 2500,
  };
  const flags = (heldCashoutTerms: unknown, heldCashout = true) =>
    heldMoveFlags({ heldCashout, heldCashoutWithdraw: true, heldCashoutTerms });
  expect(flags(terms)).toMatchObject({
    heldCashout: true,
    cashoutTerms: {
      apps: ["venmo", "revolut"],
      minAmount: 2_000_000n,
      maxAmount: 1_500_000_000n,
      reserve: 400_000n,
      maxParts: 7,
      maxBelowReferenceBps: 0,
      maxAboveReferenceBps: 2500,
    },
  });
  const off = { heldCashout: false, heldCashoutWithdraw: true, cashoutTerms: null };
  expect(flags(null)).toMatchObject(off);
  expect(flags(terms, false)).toMatchObject(off);
  expect(flags({ ...terms, maxAmount: 5 })).toMatchObject(off);
  expect(flags({ ...terms, maxParts: 0 })).toMatchObject(off);
  for (const limit of Object.keys(terms))
    expect(flags({ ...terms, [limit]: undefined }), limit).toMatchObject(off);
});
