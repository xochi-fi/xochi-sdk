/**
 * Frontend swap-param validation.
 *
 * Focus: the destination leg can be non-EVM (Tron), so `validateToChain` and
 * `validateToToken` must accept a Tron chain id and a base58 TRC-20 token, while
 * the origin leg stays EVM.
 */

import { describe, it, expect } from "vitest";
import { validateSwapParams } from "./validateRequest.js";
import {
  BITCOIN_MAINNET_CHAIN_ID,
  SOLANA_MAINNET_CHAIN_ID,
  TRON_CHAIN_ID,
} from "../shared/index.js";
import type { QuoteRequest } from "./wire.js";
import { USDC_BASE } from "./test/session.js";

const soon = (): number => Math.floor(Date.now() / 1000) + 600;

const EVM_WALLET = "0x1111111111111111111111111111111111111111";
const TRON_USDC = "TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8";

describe("validateSwapParams", () => {
  it("accepts an all-EVM cross-chain route", () => {
    const req: Partial<QuoteRequest> = {
      wallet: EVM_WALLET,
      fromChainId: 8453,
      toChainId: 42161,
      fromToken: USDC_BASE,
      toToken: USDC_BASE,
      fromAmount: "1000000",
      deadline: soon(),
      slippageBps: 50,
      settlementPreference: "public",
    };
    expect(validateSwapParams(req, Date.now()).isValid).toBe(true);
  });

  it("accepts any code up to the Worker's 64 characters and refuses a longer one", () => {
    const req: Partial<QuoteRequest> = {
      wallet: EVM_WALLET,
      fromChainId: 8453,
      toChainId: 42161,
      fromToken: USDC_BASE,
      toToken: USDC_BASE,
      fromAmount: "1000000",
      deadline: soon(),
      slippageBps: 50,
      settlementPreference: "public",
    };
    const now = Date.now();
    expect(
      validateSwapParams({ ...req, ref: "has space", promo: "X".repeat(64) }, now).isValid,
    ).toBe(true);
    expect(validateSwapParams({ ...req, ref: "X".repeat(65) }, now).errors).toEqual([
      "Invalid referral code: at most 64 characters",
    ]);
    expect(validateSwapParams({ ...req, promo: "X".repeat(65) }, now).errors).toEqual([
      "Invalid promo code: at most 64 characters",
    ]);
  });

  it("accepts a normalised recipient tag, refuses a malformed one or one beside an address", () => {
    const req: Partial<QuoteRequest> = {
      wallet: EVM_WALLET,
      fromChainId: 8453,
      toChainId: 1,
      fromToken: USDC_BASE,
      toToken: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
      fromAmount: "1000000",
      deadline: soon(),
      slippageBps: 50,
      settlementPreference: "public",
    };
    const now = Date.now();
    expect(validateSwapParams({ ...req, recipientTag: "foo-bar9" }, now).isValid).toBe(true);
    expect(validateSwapParams({ ...req, recipientTag: "a".repeat(63) }, now).isValid).toBe(true);
    for (const bad of ["@foo", "Foo", "foo.bar", "foo bar", "", "a".repeat(64)]) {
      expect(validateSwapParams({ ...req, recipientTag: bad }, now).errors).toEqual([
        "Invalid recipient tag: use 1-63 letters, digits or hyphens",
      ]);
    }
    expect(
      validateSwapParams({ ...req, recipientTag: "foo", recipientAddress: EVM_WALLET }, now).errors,
    ).toEqual(["Choose a recipient address or a recipient tag, not both"]);
  });

  it("accepts an EVM origin -> Tron destination (base58 token)", () => {
    const req: Partial<QuoteRequest> = {
      wallet: EVM_WALLET,
      fromChainId: 8453,
      toChainId: TRON_CHAIN_ID,
      fromToken: USDC_BASE,
      toToken: TRON_USDC,
      fromAmount: "1000000",
      deadline: soon(),
      slippageBps: 50,
      settlementPreference: "public",
    };
    expect(validateSwapParams(req, Date.now()).isValid).toBe(true);
  });

  it("rejects an unsupported destination chain", () => {
    const req: Partial<QuoteRequest> = {
      wallet: EVM_WALLET,
      fromChainId: 8453,
      toChainId: 56 as unknown as QuoteRequest["toChainId"],
      fromToken: USDC_BASE,
      toToken: USDC_BASE,
      fromAmount: "1000000",
      deadline: soon(),
      slippageBps: 50,
      settlementPreference: "public",
    };
    const result = validateSwapParams(req, Date.now());
    expect(result.isValid).toBe(false);
    expect(result.errors).toContain("Invalid destination chain");
  });
});

describe("validateSwapParams: BTC and SOL payouts", () => {
  const payout = (over: Partial<QuoteRequest>): Partial<QuoteRequest> => ({
    wallet: EVM_WALLET,
    fromChainId: 8453,
    toChainId: BITCOIN_MAINNET_CHAIN_ID,
    fromToken: USDC_BASE,
    toToken: "native",
    fromAmount: "1000000",
    deadline: soon(),
    slippageBps: 50,
    settlementPreference: "public",
    recipientAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
    ...over,
  });
  const errors = (req: Partial<QuoteRequest>) => validateSwapParams(req, Date.now()).errors;

  it("accepts a public native payout to a valid recipient on each chain", () => {
    expect(errors(payout({}))).toEqual([]);
    expect(
      errors(
        payout({
          toChainId: SOLANA_MAINNET_CHAIN_ID,
          recipientAddress: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
        }),
      ),
    ).toEqual([]);
  });

  it("refuses a non-native payout asset and an invalid or cross-chain recipient", () => {
    expect(errors(payout({ toToken: USDC_BASE }))).toContain("Invalid payout asset");
    for (const recipientAddress of [
      undefined,
      EVM_WALLET,
      "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
      "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
    ]) {
      expect(errors(payout({ recipientAddress }))).toContain(
        "Enter a valid recipient for a public payout",
      );
    }
    expect(errors(payout({ toChainId: SOLANA_MAINNET_CHAIN_ID }))).toContain(
      "Enter a valid recipient for a public payout",
    );
  });

  it.each([
    ["stealth", "Stealth is unavailable for this route."],
    ["shielded", "Shielded is unavailable for this route."],
  ] as const)("refuses %s without pointing at a public send", (settlementPreference, message) => {
    for (const toChainId of [BITCOIN_MAINNET_CHAIN_ID, SOLANA_MAINNET_CHAIN_ID] as const) {
      const result = errors(payout({ toChainId, settlementPreference }));
      expect(result).toContain(message);
      expect(result.join(" ")).not.toMatch(/public/i);
    }
  });
});

describe("an expanded quote is asked only for tokens this client holds", () => {
  const OTHER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const USDC_ARBITRUM = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
  const request: Partial<QuoteRequest> = {
    wallet: EVM_WALLET,
    fromChainId: 8453,
    toChainId: 42161,
    fromToken: USDC_BASE,
    toToken: USDC_ARBITRUM,
    fromAmount: "1000000",
    deadline: soon(),
    slippageBps: 50,
    settlementPreference: "public",
  };
  const errors = (change: Partial<QuoteRequest>) =>
    validateSwapParams({ ...request, ...change }, Date.now()).errors;

  it("accepts held tokens in either address case, bridged USDC and native ETH included", () => {
    for (const toToken of [
      USDC_ARBITRUM,
      USDC_ARBITRUM.toLowerCase(),
      "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8",
      "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
    ])
      expect(errors({ expandedQuote: true, toToken })).toEqual([]);
  });

  // A request states no symbol and no decimals, so chain and address are all it can get wrong.
  it.each<[string, Partial<QuoteRequest>]>([
    ["the origin address", { fromToken: OTHER }],
    ["the origin chain", { fromChainId: 10 }],
    ["the destination address", { toToken: OTHER }],
    ["the destination chain", { toChainId: 10 }],
  ])("refuses %s when it is not the token's, and leaves an ordinary request alone", (_, change) => {
    for (const preview of [false, true])
      expect(errors({ ...change, expandedQuote: true, preview })).toEqual([
        "This route is not available right now.",
      ]);
    expect(errors(change)).toEqual([]);
  });

  it("names a missing token before it names the route", () => {
    expect(errors({ expandedQuote: true, fromToken: "" })[0]).toBe("Source token is required");
  });
});
