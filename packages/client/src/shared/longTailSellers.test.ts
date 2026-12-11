import { describe, expect, it } from "vitest";
import {
  TRUSTED_LONG_TAIL_SELLERS,
  advertisedLongTailSellersPinned,
  isPinnedLongTailSellerWindow,
  longTailDeploymentKey,
  longTailSellerPinsFor,
  pinnedLongTailSeller,
  trustedLongTailSellerPins,
  type LongTailSellerPinMap,
} from "./longTailSellers.js";

const SELLER = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const PINNED = { seller: SELLER, valid_from: 1_000, valid_until: 2_000 };
const PINS: LongTailSellerPinMap = { 42161: [PINNED] };

const PROD = "https://riddler.axol.io";
const STAGING = "https://riddler-staging.axol.io";
const STAGING_SELLER = { seller: OTHER, valid_from: 1_000, valid_until: 2_000 };
// Both deployments sell on the same origin chain with their own wallets.
const BY_DEPLOYMENT = {
  riddler: { [PROD]: { 42161: [PINNED] }, [STAGING]: { 42161: [STAGING_SELLER] } },
};

describe("TRUSTED_LONG_TAIL_SELLERS", () => {
  // Golden: the shipped allowlist, as literals. Adding a seller is a reviewed
  // change to this test as well (values from the venue's operator, out of band).
  it("ships empty for every deployment, so firm long-tail stays off", () => {
    expect(TRUSTED_LONG_TAIL_SELLERS).toEqual({ riddler: {} });
    expect(Object.isFrozen(TRUSTED_LONG_TAIL_SELLERS)).toBe(true);
    expect(Object.isFrozen(TRUSTED_LONG_TAIL_SELLERS.riddler)).toBe(true);
  });

  it("trusts nothing on any deployment by default", () => {
    for (const deployment of [PROD, STAGING, undefined]) {
      const pins = longTailSellerPinsFor(deployment);
      expect(pins).toEqual({});
      expect(advertisedLongTailSellersPinned({ 42161: [PINNED] }, 42161, pins)).toBe(false);
      expect(pinnedLongTailSeller(SELLER, 1_500, 42161, pins, 1_100)).toBeNull();
      expect(trustedLongTailSellerPins({ 42161: [PINNED] }, pins)).toEqual({});
    }
  });
});

describe("per-deployment pins", () => {
  it("keys a deployment by its https origin", () => {
    expect(longTailDeploymentKey(PROD)).toBe(PROD);
    expect(longTailDeploymentKey("https://Riddler.AXOL.io/")).toBe(PROD);
    expect(longTailDeploymentKey("https://riddler.axol.io/xochi/quote")).toBe(PROD);
    for (const bad of [
      "http://riddler.axol.io",
      "https://user:pw@riddler.axol.io",
      "riddler.axol.io",
      "",
      null,
      undefined,
    ]) {
      expect(longTailDeploymentKey(bad)).toBeNull();
    }
  });

  it("a staging pin never admits on prod, and a prod pin never admits on staging", () => {
    const prod = longTailSellerPinsFor(PROD, "riddler", BY_DEPLOYMENT);
    const staging = longTailSellerPinsFor(STAGING, "riddler", BY_DEPLOYMENT);

    // Discovery: each deployment's advertisement is checked against its own pins.
    expect(advertisedLongTailSellersPinned({ 42161: [PINNED] }, 42161, prod)).toBe(true);
    expect(advertisedLongTailSellersPinned({ 42161: [STAGING_SELLER] }, 42161, prod)).toBe(false);
    expect(advertisedLongTailSellersPinned({ 42161: [STAGING_SELLER] }, 42161, staging)).toBe(true);
    expect(advertisedLongTailSellersPinned({ 42161: [PINNED] }, 42161, staging)).toBe(false);

    // Quote: the Permit2 spender is checked against the same deployment's pins.
    expect(pinnedLongTailSeller(SELLER, 1_900, 42161, prod, 1_100)).toEqual(PINNED);
    expect(pinnedLongTailSeller(OTHER, 1_900, 42161, prod, 1_100)).toBeNull();
    expect(pinnedLongTailSeller(OTHER, 1_900, 42161, staging, 1_100)).toEqual(STAGING_SELLER);
    expect(pinnedLongTailSeller(SELLER, 1_900, 42161, staging, 1_100)).toBeNull();
  });

  it("an unlisted or malformed deployment trusts nobody", () => {
    for (const deployment of [
      "https://riddler-testnet.axol.io",
      "http://riddler.axol.io",
      "https://riddler.axol.io.evil.example",
      "__proto__",
      "https://constructor",
    ]) {
      expect(longTailSellerPinsFor(deployment, "riddler", BY_DEPLOYMENT)).toEqual({});
    }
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

  // Riddler's Permit2 deadline is the quote expiry plus pull_deadline_buffer_seconds
  // (default 300); a window must reach that far.
  it("refuses a pull deadline the default 300s buffer pushes past the window", () => {
    const expiry = 1_800;
    expect(pinnedLongTailSeller(SELLER, expiry + 300, 42161, PINS, 1_100)).toBeNull();
    expect(pinnedLongTailSeller(SELLER, expiry - 100 + 300, 42161, PINS, 1_100)).toEqual(PINNED);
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
