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
    withdrawTerms: null,
  });
  expect(heldMoveFlags({ held_move: true, held_move_announcement: true })).toEqual(HELD_MOVE_OFF);
});

const withdrawTerms = {
  maxFeeUsd: "0.5",
  maxFee: "500150",
  feeFloorUsd: "0.075",
  feeFloor: "75022",
  maxFeeBps: 300,
  reserve: "90000",
};

it("takes withdraws only on terms it can read, also while opening is off", () => {
  const flags = (heldCashoutWithdrawTerms: unknown, heldCashoutWithdraw = true) =>
    heldMoveFlags({ heldCashoutWithdraw, heldCashoutWithdrawTerms, heldCashoutTerms: null });
  expect(flags(withdrawTerms)).toMatchObject({
    heldCashout: false,
    heldCashoutWithdraw: true,
    withdrawTerms: { maxFee: 500_150n, feeFloor: 75_022n, maxFeeBps: 300, reserve: 90_000n },
  });
  // No price at Riddler: a USDC counts as a dollar.
  expect(flags({ ...withdrawTerms, maxFee: null, feeFloor: null })).toMatchObject({
    withdrawTerms: { maxFee: 500_000n, feeFloor: 75_000n },
  });
  const off = { heldCashoutWithdraw: false, withdrawTerms: null };
  expect(flags(null)).toMatchObject(off);
  expect(flags(withdrawTerms, false)).toMatchObject(off);
  for (const bad of ["-0.5", "5e-1", "", "0.0000001", 0.5])
    expect(flags({ ...withdrawTerms, maxFeeUsd: bad }), String(bad)).toMatchObject(off);
  for (const limit of Object.keys(withdrawTerms))
    expect(flags({ ...withdrawTerms, [limit]: undefined }), limit).toMatchObject(off);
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
    usdFeedMaxStaleness: 80_000,
    rateModes: { USD: ["fixed"], EUR: ["market"] },
    market: {
      floor: { defaultBelowBps: 450, minBelowBps: 400, maxBelowBps: 600 },
      spreadBps: { default: 0, max: 2000 },
      maxStaleness: { default: 9_000, min: 4500, max: 86_400 },
    },
    openMaxFeeUsd: "0.4",
    openMaxFee: "400120",
    maxFeeBps: 700,
  };
  const flags = (heldCashoutTerms: unknown, heldCashout = true, back: unknown = withdrawTerms) =>
    heldMoveFlags({
      heldCashout,
      heldCashoutWithdraw: true,
      heldCashoutTerms,
      heldCashoutWithdrawTerms: back,
    });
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
      usdFeedMaxStaleness: 80_000,
      euro: { apps: ["revolut", "n26"], floorBelowBps: 450, maxStaleness: 9_000 },
      openMaxFee: 400_120n,
      maxFeeBps: 700,
    },
  });
  expect(flags({ ...terms, openMaxFee: null }).cashoutTerms?.openMaxFee).toBe(400_000n);
  // A rate mode not listed is off, and EUR that can't be read leaves USD on.
  expect(flags({ ...terms, rateModes: { EUR: ["market"] } }).cashoutTerms?.apps).toEqual([]);
  expect(flags({ ...terms, rateModes: { USD: ["fixed"] } }).cashoutTerms?.euro?.apps).toEqual([]);
  for (const market of [null, undefined, { ...terms.market, floor: {} }])
    expect(flags({ ...terms, market }).cashoutTerms).toMatchObject({
      apps: ["venmo", "revolut"],
      euro: null,
    });
  const off = { heldCashout: false, heldCashoutWithdraw: true, cashoutTerms: null };
  expect(flags(null)).toMatchObject(off);
  expect(flags(terms, false)).toMatchObject(off);
  expect(flags({ ...terms, maxAmount: 5 })).toMatchObject(off);
  expect(flags({ ...terms, maxParts: 0 })).toMatchObject(off);
  // A sale that could not be withdrawn is not opened.
  expect(flags(terms, true, null)).toMatchObject({ heldCashout: false, cashoutTerms: null });
  for (const limit of Object.keys(terms).filter((name) => name !== "market"))
    expect(flags({ ...terms, [limit]: undefined }), limit).toMatchObject(off);
});
