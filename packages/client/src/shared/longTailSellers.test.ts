import {
  assertLongTailSellerWindow as signerSellerWindow,
  type LongTailSellerPins,
} from "@xochi/signer";
import { getAddress } from "viem";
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

const ARB_SELLER = "0x8Cb3C058Ba992e0A0E1e3Ea2AeE821aE1979206D";
const ARB_FROM = 1797751773;
const ARB_PIN = { seller: ARB_SELLER, valid_from: ARB_FROM, valid_until: Number.MAX_SAFE_INTEGER };

describe("TRUSTED_LONG_TAIL_SELLERS", () => {
  // Golden: the shipped allowlist, as literals. Adding a seller is a reviewed
  // change to this test as well (values from the venue's operator, out of band).
  it("pins only Riddler production's Arbitrum AtomicSeller", () => {
    expect(TRUSTED_LONG_TAIL_SELLERS).toEqual({ riddler: { [PROD]: { 42161: [ARB_PIN] } } });
    expect(Object.isFrozen(TRUSTED_LONG_TAIL_SELLERS)).toBe(true);
    expect(Object.isFrozen(TRUSTED_LONG_TAIL_SELLERS.riddler)).toBe(true);
    const prod = TRUSTED_LONG_TAIL_SELLERS.riddler[PROD]!;
    expect(Object.isFrozen(prod)).toBe(true);
    expect(Object.isFrozen(prod[42161])).toBe(true);
    expect(Object.isFrozen(prod[42161]![0])).toBe(true);
  });

  it("pins the seller in its EIP-55 checksum form", () => {
    const [pin] = TRUSTED_LONG_TAIL_SELLERS.riddler[PROD]![42161]!;
    expect(pin!.seller).toBe(getAddress(pin!.seller.toLowerCase()));
    expect(pin!.seller).toBe(ARB_SELLER);
  });

  it("admits a pull from that origin, chain and seller inside the window", () => {
    const pins = longTailSellerPinsFor(PROD);
    const now = ARB_FROM + 3_600;
    // expires_at + pull_deadline_buffer_seconds (Riddler default 300).
    const deadline = now + 60 + 300;
    expect(pinnedLongTailSeller(ARB_SELLER, deadline, 42161, pins, now)).toEqual(ARB_PIN);
    expect(
      pinnedLongTailSeller(ARB_SELLER.toLowerCase(), String(deadline), 42161, pins, now),
    ).toEqual(ARB_PIN);
    // The window opens at the deploy block, inclusive.
    expect(pinnedLongTailSeller(ARB_SELLER, ARB_FROM + 360, 42161, pins, ARB_FROM)).toEqual(
      ARB_PIN,
    );
    // A far-future quote is still covered: the window has no practical end.
    const later = ARB_FROM + 100 * 365 * 86_400;
    expect(pinnedLongTailSeller(ARB_SELLER, later + 360, 42161, pins, later)).toEqual(ARB_PIN);
    expect(advertisedLongTailSellersPinned({ 42161: [ARB_PIN] }, 42161, pins)).toBe(true);
    expect(
      signerSellerWindow(42161, ARB_SELLER, String(deadline), pins as LongTailSellerPins, now),
    ).toBe(ARB_SELLER);
  });

  it("refuses another seller, chain or origin, or a time before valid_from", () => {
    const prod = longTailSellerPinsFor(PROD);
    const now = ARB_FROM + 3_600;
    const deadline = now + 360;
    expect(pinnedLongTailSeller(OTHER, deadline, 42161, prod, now)).toBeNull();
    for (const chainId of [1, 10, 8453, 42170, 421614]) {
      expect(pinnedLongTailSeller(ARB_SELLER, deadline, chainId, prod, now)).toBeNull();
    }
    for (const origin of [
      STAGING,
      "https://riddler-testnet.axol.io",
      "http://riddler.axol.io",
      undefined,
    ]) {
      const pins = longTailSellerPinsFor(origin);
      expect(pins).toEqual({});
      expect(pinnedLongTailSeller(ARB_SELLER, deadline, 42161, pins, now)).toBeNull();
    }
    expect(pinnedLongTailSeller(ARB_SELLER, ARB_FROM + 359, 42161, prod, ARB_FROM - 1)).toBeNull();
    // An advertised window starting before the deploy block is not inside the pin.
    expect(
      advertisedLongTailSellersPinned(
        { 42161: [{ ...ARB_PIN, valid_from: ARB_FROM - 1 }] },
        42161,
        prod,
      ),
    ).toBe(false);
    // A host can narrow to the pin, never add a seller beside it.
    expect(
      trustedLongTailSellerPins({ 42161: [ARB_PIN, { ...ARB_PIN, seller: OTHER }] }, prod),
    ).toEqual({ 42161: [ARB_PIN] });
  });

  it("trusts nothing on any other deployment", () => {
    for (const deployment of [STAGING, undefined]) {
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
    expect(trustedLongTailSellerPins(null as unknown as undefined, PINS)).toEqual({});
  });
});
