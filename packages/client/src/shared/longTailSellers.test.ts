import { describe, expect, it } from "vitest";
import {
  TRUSTED_LONG_TAIL_SELLERS,
  advertisedLongTailSellersPinned,
  isPinnedLongTailSellerWindow,
  pinnedLongTailSeller,
  trustedLongTailSellerPins,
  type LongTailSellerPinMap,
} from "./longTailSellers.js";

const SELLER = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const PINNED = { seller: SELLER, valid_from: 1_000, valid_until: 2_000 };
const PINS: LongTailSellerPinMap = { 42161: [PINNED] };

describe("TRUSTED_LONG_TAIL_SELLERS", () => {
  // Golden: the shipped allowlist, as literals. Adding a seller is a reviewed
  // change to this test as well (values from the venue's operator, out of band).
  it("ships empty, so firm long-tail stays off", () => {
    expect(TRUSTED_LONG_TAIL_SELLERS).toEqual({ riddler: {} });
    expect(Object.isFrozen(TRUSTED_LONG_TAIL_SELLERS)).toBe(true);
    expect(Object.isFrozen(TRUSTED_LONG_TAIL_SELLERS.riddler)).toBe(true);
  });

  it("trusts nothing by default", () => {
    const window = { seller: SELLER, valid_from: 1_000, valid_until: 2_000 };
    expect(isPinnedLongTailSellerWindow(window, 42161)).toBe(false);
    expect(advertisedLongTailSellersPinned({ 42161: [window] }, 42161)).toBe(false);
    expect(pinnedLongTailSeller(SELLER, 1_500, 42161, undefined, 1_100)).toBeNull();
    expect(trustedLongTailSellerPins({ 42161: [window] })).toEqual({});
  });
});

describe("isPinnedLongTailSellerWindow", () => {
  it("admits an advertised window inside a pinned one for the same seller and chain", () => {
    expect(isPinnedLongTailSellerWindow(PINNED, 42161, PINS)).toBe(true);
    expect(
      isPinnedLongTailSellerWindow(
        { seller: SELLER.toUpperCase().replace("0X", "0x"), valid_from: 1_200, valid_until: 1_900 },
        42161,
        PINS,
      ),
    ).toBe(true);
  });

  it.each([
    ["another seller", { seller: OTHER, valid_from: 1_000, valid_until: 2_000 }, 42161],
    ["another chain", { seller: SELLER, valid_from: 1_000, valid_until: 2_000 }, 8453],
    ["an earlier start", { seller: SELLER, valid_from: 999, valid_until: 2_000 }, 42161],
    ["a later end", { seller: SELLER, valid_from: 1_000, valid_until: 2_001 }, 42161],
    ["an inverted span", { seller: SELLER, valid_from: 1_500, valid_until: 1_400 }, 42161],
    [
      "the zero address",
      { seller: `0x${"0".repeat(40)}`, valid_from: 1_000, valid_until: 2_000 },
      42161,
    ],
    ["a string bound", { seller: SELLER, valid_from: "1000", valid_until: 2_000 }, 42161],
  ])("refuses %s", (_name, window, chainId) => {
    expect(isPinnedLongTailSellerWindow(window, chainId, PINS)).toBe(false);
  });
});

describe("advertisedLongTailSellersPinned", () => {
  const inside = { seller: SELLER, valid_from: 1_100, valid_until: 1_900 };
  it("needs at least one window, every one pinned", () => {
    expect(advertisedLongTailSellersPinned({ 42161: [inside] }, 42161, PINS)).toBe(true);
    expect(advertisedLongTailSellersPinned({ "42161": [inside, PINNED] }, 42161, PINS)).toBe(true);
    expect(advertisedLongTailSellersPinned({ 42161: [] }, 42161, PINS)).toBe(false);
    expect(advertisedLongTailSellersPinned({}, 42161, PINS)).toBe(false);
    expect(advertisedLongTailSellersPinned(undefined, 42161, PINS)).toBe(false);
    expect(
      advertisedLongTailSellersPinned(
        { 42161: [inside, { seller: OTHER, valid_from: 1_100, valid_until: 1_900 }] },
        42161,
        PINS,
      ),
    ).toBe(false);
  });
});

describe("pinnedLongTailSeller", () => {
  it("authorizes a pinned spender from now through the Permit2 deadline", () => {
    expect(pinnedLongTailSeller(SELLER, "1900", 42161, PINS, 1_100)).toEqual(PINNED);
    expect(pinnedLongTailSeller(SELLER, 2_000, 42161, PINS, 1_000)).toEqual(PINNED);
  });

  it.each([
    ["an unpinned spender", OTHER, 1_900, 1_100],
    ["a deadline past the window", SELLER, 2_001, 1_100],
    ["a window not yet open", SELLER, 1_900, 999],
    ["a deadline already passed", SELLER, 1_050, 1_100],
    ["a malformed deadline", SELLER, "19e2", 1_100],
    ["a non-address spender", "seller", 1_900, 1_100],
  ])("refuses %s", (_name, spender, deadline, now) => {
    expect(pinnedLongTailSeller(spender, deadline, 42161, PINS, now)).toBeNull();
  });
});

describe("trustedLongTailSellerPins", () => {
  it("lets a caller narrow the allowlist, never widen it", () => {
    const inside = { seller: SELLER, valid_from: 1_100, valid_until: 1_900 };
    const outside = { seller: OTHER, valid_from: 1_100, valid_until: 1_900 };
    expect(trustedLongTailSellerPins({ 42161: [inside, outside], 8453: [inside] }, PINS)).toEqual({
      42161: [inside],
    });
    expect(trustedLongTailSellerPins(undefined, PINS)).toBe(PINS);
  });
});
