/**
 * Stealth SimpleAccountFactory trust anchor: pins the allowlist that bounds
 * which advertised factory may be followed (see `TRUSTED_STEALTH_FACTORIES`).
 */

import { describe, it, expect } from "vitest";
import {
  advertisedConversionPairs,
  SIMPLE_ACCOUNT_FACTORY,
  SIMPLE_7702_ACCOUNT,
  STEALTH_ACCOUNT_SALT,
  TRUSTED_7702_DELEGATES,
  TRUSTED_STEALTH_FACTORIES,
  effectiveStealthChains,
  isTrustedStealthFactory,
  isTrusted7702Delegate,
  parseCapabilities,
  stealthFactoryFor,
  trustedStealthChains,
} from "../index.js";

const ATTACKER_FACTORY = "0xAbC0000000000000000000000000000000000123";

/** Chains whose shipped allowlist trusts the same factory. */
const MAINNET = 1;
const BASE = 8453;
const ARBITRUM = 42161;
const POLYGON = 137;
const ROBINHOOD = 4663;
/** A supported chain that lists no stealth factory. */
const UNTRUSTED_CHAIN = 10;

describe("isTrustedStealthFactory", () => {
  it("accepts the shipped factory on Ethereum, Base, Arbitrum One, Polygon and Robinhood", () => {
    expect(isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY, MAINNET)).toBe(true);
    expect(isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY, BASE)).toBe(true);
    expect(isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY, ARBITRUM)).toBe(true);
    expect(isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY, POLYGON)).toBe(true);
    expect(isTrustedStealthFactory(ATTACKER_FACTORY, POLYGON)).toBe(false);
    expect(isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY, ROBINHOOD)).toBe(true);
    expect(isTrustedStealthFactory(ATTACKER_FACTORY, ROBINHOOD)).toBe(false);
  });

  // EVM addresses compare case-insensitively, and the capability matrix
  // preserves whatever casing the solver sent, so a checksum difference must not
  // read as a different factory.
  it("compares case-insensitively", () => {
    expect(isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY.toLowerCase(), MAINNET)).toBe(true);
    expect(
      isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY.toUpperCase().replace("0X", "0x"), MAINNET),
    ).toBe(true);
  });

  it("refuses a factory this build does not ship", () => {
    expect(isTrustedStealthFactory(ATTACKER_FACTORY, MAINNET)).toBe(false);
  });

  // Absent must never read as trusted: an unset field is the case an attacker
  // gets for free by omitting one.
  it("refuses absent or empty input", () => {
    expect(isTrustedStealthFactory(undefined, MAINNET)).toBe(false);
    expect(isTrustedStealthFactory(null, MAINNET)).toBe(false);
    expect(isTrustedStealthFactory("", MAINNET)).toBe(false);
  });

  it("keeps the shipped factory in the allowlist for Ethereum, Base, Arbitrum One, Polygon and Robinhood", () => {
    expect(TRUSTED_STEALTH_FACTORIES[MAINNET]).toContain(SIMPLE_ACCOUNT_FACTORY);
    expect(TRUSTED_STEALTH_FACTORIES[BASE]).toContain(SIMPLE_ACCOUNT_FACTORY);
    expect(TRUSTED_STEALTH_FACTORIES[ARBITRUM]).toContain(SIMPLE_ACCOUNT_FACTORY);
    expect(TRUSTED_STEALTH_FACTORIES[POLYGON]).toContain(SIMPLE_ACCOUNT_FACTORY);
    expect(TRUSTED_STEALTH_FACTORIES[ROBINHOOD]).toContain(SIMPLE_ACCOUNT_FACTORY);
  });

  // The golden: adding a chain to the trust anchor is a reviewed change that
  // lands with its on-chain evidence beside the entry, never a side effect.
  it("lists exactly the reviewed chains and factories", () => {
    expect(TRUSTED_STEALTH_FACTORIES).toEqual({
      [MAINNET]: [SIMPLE_ACCOUNT_FACTORY],
      [BASE]: [SIMPLE_ACCOUNT_FACTORY],
      [ARBITRUM]: [SIMPLE_ACCOUNT_FACTORY],
      [POLYGON]: [SIMPLE_ACCOUNT_FACTORY],
      [ROBINHOOD]: [SIMPLE_ACCOUNT_FACTORY],
    });
  });

  // A factory is authorization for ONE chain. A flat list would let a factory
  // legitimate on Ethereum or Base stand in as approval on any other chain.
  it("rejects cross-chain factory reuse on a chain that lists none", () => {
    expect(isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY, UNTRUSTED_CHAIN)).toBe(false);
    expect(TRUSTED_STEALTH_FACTORIES[UNTRUSTED_CHAIN]).toBeUndefined();
  });

  it("refuses an absent chain id", () => {
    expect(isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY, undefined)).toBe(false);
    expect(isTrustedStealthFactory(SIMPLE_ACCOUNT_FACTORY, null)).toBe(false);
  });

  // Rotation is staged by shipping both factories, letting the solver flip, then
  // dropping the old one. Every entry must still be a well-formed address.
  it("holds only well-formed addresses", () => {
    for (const list of Object.values(TRUSTED_STEALTH_FACTORIES)) {
      for (const f of list) expect(f).toMatch(/^0x[0-9a-fA-F]{40}$/);
    }
  });
});
describe("effectiveStealthChains", () => {
  const shippedFactory = (chainId: number): string | null =>
    chainId === MAINNET || chainId === BASE ? SIMPLE_ACCOUNT_FACTORY : null;

  it("fails closed when the solver does not advertise a list", () => {
    expect(effectiveStealthChains(undefined, shippedFactory)).toEqual([]);
    expect(effectiveStealthChains(null, shippedFactory)).toEqual([]);
  });

  it("composes the parsed advertised factory through the client root", () => {
    const capabilities = parseCapabilities({
      stealth_chains: [MAINNET],
      chains: [
        {
          chain_id: MAINNET,
          chain_name: "Ethereum",
          vm_type: "evm",
          stealth_factory_address: SIMPLE_ACCOUNT_FACTORY,
        },
      ],
    });
    if (!capabilities) throw new Error("capabilities fixture did not parse");

    expect(
      effectiveStealthChains(capabilities.stealthChains, (chainId) =>
        stealthFactoryFor(capabilities, chainId),
      ),
    ).toEqual([MAINNET]);
  });

  it("exposes normalized legacy conversion pairs through the client root", () => {
    const capabilities = parseCapabilities({
      conversion_pairs: [{ from: "USDC", to: "DAI", same_chain: true }],
    });
    if (!capabilities) throw new Error("capabilities fixture did not parse");

    expect(advertisedConversionPairs(capabilities)).toEqual([
      { from: "USDC", to: "DAI", sameChain: true },
    ]);
  });

  it("preserves solver order while removing duplicates and untrusted chains", () => {
    expect(effectiveStealthChains([BASE, UNTRUSTED_CHAIN, MAINNET, BASE], shippedFactory)).toEqual([
      BASE,
      MAINNET,
    ]);
  });

  it("refuses missing, attacker-controlled, and wrong-chain factories", () => {
    expect(effectiveStealthChains([MAINNET], () => null)).toEqual([]);
    expect(effectiveStealthChains([MAINNET], () => ATTACKER_FACTORY)).toEqual([]);
    expect(
      effectiveStealthChains([MAINNET], () => SIMPLE_ACCOUNT_FACTORY, {
        [BASE]: [SIMPLE_ACCOUNT_FACTORY],
      }),
    ).toEqual([]);
  });

  it("does not trust a chain with an empty factory allowlist", () => {
    expect(
      effectiveStealthChains([BASE, MAINNET], shippedFactory, {
        [BASE]: [],
        [MAINNET]: [SIMPLE_ACCOUNT_FACTORY],
      }),
    ).toEqual([MAINNET]);
  });
});

describe("trustedStealthChains", () => {
  it("keeps scan and claim coverage independent of current solver routes", () => {
    expect(trustedStealthChains()).toEqual([MAINNET, POLYGON, ROBINHOOD, BASE, ARBITRUM]);
    expect(
      trustedStealthChains({
        [BASE]: [],
        [MAINNET]: [SIMPLE_ACCOUNT_FACTORY],
      }),
    ).toEqual([MAINNET]);
  });
});

describe("STEALTH_ACCOUNT_SALT", () => {
  it("is 0: one account per stealth EOA", () => {
    expect(STEALTH_ACCOUNT_SALT).toBe(0);
  });
});

describe("TRUSTED_7702_DELEGATES", () => {
  const BASE_SEPOLIA = 84532;

  // The golden: a delegate entry hands every stealth EOA on that chain to the
  // contract, so adding a chain is a reviewed change with its on-chain evidence
  // beside the entry (codehash and entryPoint() checked 2026-12-13), never a side
  // effect of another list.
  it("lists exactly the reviewed chains: 1, 8453, 42161 and 84532", () => {
    expect(TRUSTED_7702_DELEGATES).toEqual({
      [MAINNET]: [SIMPLE_7702_ACCOUNT],
      [BASE]: [SIMPLE_7702_ACCOUNT],
      [ARBITRUM]: [SIMPLE_7702_ACCOUNT],
      [BASE_SEPOLIA]: [SIMPLE_7702_ACCOUNT],
    });
  });

  it("pins Simple7702Account by its exact address", () => {
    expect(SIMPLE_7702_ACCOUNT).toBe("0xe6Cae83BdE06E4c305530e199D7217f42808555B");
  });

  it("refuses another delegate, and the pinned one on an unlisted chain", () => {
    expect(isTrusted7702Delegate(ATTACKER_FACTORY, BASE)).toBe(false);
    expect(isTrusted7702Delegate(SIMPLE_7702_ACCOUNT, UNTRUSTED_CHAIN)).toBe(false);
    // Polygon and Robinhood trust the factory only: no sponsored `address(P')` claim there.
    expect(isTrusted7702Delegate(SIMPLE_7702_ACCOUNT, POLYGON)).toBe(false);
    expect(isTrusted7702Delegate(SIMPLE_7702_ACCOUNT, ROBINHOOD)).toBe(false);
    expect(isTrusted7702Delegate(SIMPLE_7702_ACCOUNT, 0)).toBe(false);
    expect(isTrusted7702Delegate(undefined, BASE)).toBe(false);
    expect(isTrusted7702Delegate(SIMPLE_7702_ACCOUNT.toLowerCase(), ARBITRUM)).toBe(true);
  });

  // The testnet delegate must not make 84532 a legacy stealth chain.
  it("does not widen the trusted factory list", () => {
    expect(TRUSTED_STEALTH_FACTORIES[BASE_SEPOLIA]).toBeUndefined();
    expect(trustedStealthChains()).not.toContain(BASE_SEPOLIA);
  });
});
