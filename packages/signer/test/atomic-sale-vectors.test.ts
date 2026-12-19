// The `atomic_sale` orderId and the firm long-tail quote checks (SPEC 0.19 §2.3).
//
// Byte anchor: Riddler's Solidity-authored vectors (`test/vectors/riddler-atomic-seller`,
// PROVENANCE), which this repo cannot edit. Refusal cases: `@xochi/spec`
// `conformance/atomic-sale-order-id.json`, graded here through `assertLongTailFirmQuote`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import {
  ATOMIC_SALE_ORDER_TAG,
  assertAtomicSaleOrderId,
  assertLongTailFirmQuote,
  assertProceedsCoverPayout,
  atomicSaleIntentWord,
  computeAtomicSaleOrderId,
  PERMIT2_ADDRESS,
  PERMIT2_TYPES,
  pullNonceKey,
  signedPullRecord,
  signPermit2,
  signPullAuthorization,
  XOCHI_TYPES,
  XochiIntentMismatchError,
  type LongTailQuoteOptions,
  type SignerConfig,
  type TokenRegistry,
} from "../src/index";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));
const RIDDLER = path.join(HERE, "vectors/riddler-atomic-seller");
const solidity = read(path.join(RIDDLER, "order-id-vectors.json"));
const elixir = read(path.join(RIDDLER, "elixir-vectors.json"));
const spec = read(path.join(HERE, "../../spec/conformance/atomic-sale-order-id.json"));

const ZERO = "0x0000000000000000000000000000000000000000";

// The pull checks read the wall clock for the intent deadline; the vectors carry their own.
const atClock = (seconds: number) => vi.spyOn(Date, "now").mockReturnValue(seconds * 1000);
afterEach(() => vi.restoreAllMocks());

describe("Riddler's Solidity-authored orderIds", () => {
  it("pins the tag", () => {
    expect(ATOMIC_SALE_ORDER_TAG).toBe(solidity.tag);
  });

  it.each(Object.entries(solidity.cases))("%s", (_name, c: any) => {
    expect(atomicSaleIntentWord(c.intent_id)).toBe(c.intent_word);
    expect(
      computeAtomicSaleOrderId({
        chainId: c.chain_id,
        seller: c.seller,
        intentId: c.intent_id,
        tokenOut: c.token_out,
        minOut: c.min_out,
        recipient: c.recipient,
        payout: c.payout,
      }),
    ).toBe(c.order_id);
  });

  it.each(Object.entries(elixir.order_ids))("elixir-vectors %s", (_name, c: any) => {
    expect(
      computeAtomicSaleOrderId({
        chainId: elixir.chain_id,
        seller: elixir.seller,
        intentId: c.intent,
        tokenOut: c.token_out,
        minOut: c.min_out,
        recipient: c.recipient,
        payout: c.payout,
      }),
    ).toBe(c.order_id);
  });
});

// A firm quote built around one Solidity case: the client derives every preimage word from
// the signed intent, the pinned seller and min_sale_proceeds, and lands on Riddler's id.
const NOW = 1_900_000_000;
const ARB = "0x912CE59144191C1204E64559FE8253a0e49E6548";
const TAKER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function quoteFor(c: any, opts: { toChainId: number; toToken: string; toAmount: string }) {
  const fromChainId = Number(c.chain_id);
  const sameChainPublic = opts.toChainId === fromChainId;
  return {
    quote_kind: "firm",
    intent_id: c.intent_id,
    payment_method: "permit2",
    execution_order: "atomic_sale",
    expires_at: NOW + 300,
    min_sale_proceeds: {
      chain_id: fromChainId,
      asset_id: c.token_out,
      decimals: 6,
      amount: c.min_out,
    },
    eip712: {
      domain: { name: "Xochi", version: "3", chainId: fromChainId },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        intentId: c.intent_id,
        quoteId: "q_1",
        wallet: TAKER,
        recipient: sameChainPublic ? c.recipient : TAKER,
        fromChainId,
        toChainId: opts.toChainId,
        fromToken: ARB,
        toToken: opts.toToken,
        fromAmount: "5000000000000000000",
        toAmount: opts.toAmount,
        settlementPreference: "public",
        deadline: NOW + 300,
      },
    },
    pull_authorization: {
      domain: { name: "Permit2", chainId: fromChainId, verifyingContract: PERMIT2_ADDRESS },
      types: PERMIT2_TYPES,
      primaryType: "PermitWitnessTransferFrom",
      message: {
        permitted: { token: ARB, amount: "5000000000000000000" },
        spender: c.seller,
        nonce: "42",
        deadline: NOW + 420,
        witness: { orderId: c.order_id },
      },
    },
  } as Record<string, any>;
}

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const BASE_WETH = "0x4200000000000000000000000000000000000006";
// This file sizes every fixture token at 6 decimals (quoteFor's min_sale_proceeds).
const SYMBOLS: Record<string, string> = {
  "42161:0xaf88d065e77c8cc2239327c5edb3a432268e5831": "USDC",
  "42161:0x82af49447d8a07e3bd95bd0d56f35241523fbab1": "WETH",
  [`8453:${BASE_USDC.toLowerCase()}`]: "USDC",
  [`8453:${BASE_WETH.toLowerCase()}`]: "WETH",
};
const registry: TokenRegistry = (chainId, address) => {
  const symbol = SYMBOLS[`${chainId}:${address.toLowerCase()}`];
  return symbol === undefined ? undefined : { symbol, decimals: 6 };
};
/** A spec case's `token_registry` ({ chainId: [{ address, symbol, decimals }] }) as a lookup. */
const registryOf =
  (table: Record<string, { address: string; symbol: string; decimals: number }[]>): TokenRegistry =>
  (chainId, address) => {
    const hit = table[chainId]?.find((t) => t.address.toLowerCase() === address.toLowerCase());
    return hit && { symbol: hit.symbol, decimals: hit.decimals };
  };

const options = (c: any, patch: Partial<LongTailQuoteOptions> = {}): LongTailQuoteOptions => ({
  sellerPins: {
    [Number(c.chain_id)]: [{ seller: c.seller, valid_from: 0, valid_until: NOW + 3600 }],
  },
  proceedsTokens: { [Number(c.chain_id)]: [{ address: c.token_out, decimals: 6 }] },
  tokenRegistry: registry,
  now: NOW,
  ...patch,
});

const SAME = solidity.cases.arbitrum_same_chain_public;
const CROSS = solidity.cases.arbitrum_cross_chain;
const sameQuote = () =>
  quoteFor(SAME, { toChainId: 42161, toToken: SAME.token_out, toAmount: SAME.payout });
const crossQuote = () =>
  quoteFor(CROSS, {
    toChainId: 8453,
    toToken: BASE_USDC,
    toAmount: "41000000",
  });

const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(XochiIntentMismatchError);
    return (err as Error).message.split(":")[0]!;
  }
  throw new Error("expected a refusal");
};

describe("assertLongTailFirmQuote", () => {
  beforeEach(() => atClock(NOW));

  it("accepts a same-chain public sale and returns the verified terms", () => {
    const verified = assertLongTailFirmQuote(sameQuote(), options(SAME));
    expect(verified.atomicSale).toEqual({
      orderId: SAME.order_id,
      seller: SAME.seller,
      tokenOut: SAME.token_out,
      minOut: SAME.min_out,
      recipient: SAME.recipient,
      payout: SAME.payout,
    });
  });

  it("accepts a cross-chain sale with no payout leg", () => {
    const verified = assertLongTailFirmQuote(crossQuote(), options(CROSS));
    expect(verified.atomicSale).toMatchObject({
      orderId: CROSS.order_id,
      recipient: ZERO,
      payout: "0",
    });
  });

  it("a same-chain stealth order has no payout leg", () => {
    const q = sameQuote();
    q.eip712.message.settlementPreference = "stealth";
    // The Solidity case carries a payout leg, so the same witness no longer recovers.
    expect(refusal(() => assertLongTailFirmQuote(q, options(SAME)))).toBe("order_id_mismatch");
    q.pull_authorization.message.witness.orderId = computeAtomicSaleOrderId({
      chainId: SAME.chain_id,
      seller: SAME.seller,
      intentId: SAME.intent_id,
      tokenOut: SAME.token_out,
      minOut: SAME.min_out,
      recipient: ZERO,
      payout: 0,
    });
    expect(assertLongTailFirmQuote(q, options(SAME)).atomicSale?.payout).toBe("0");
  });

  it("solver_fronted skips the orderId but keeps the proceeds allowlist", () => {
    const q = crossQuote();
    q.execution_order = "solver_fronted";
    q.pull_authorization.message.witness.orderId = `0x${"11".repeat(32)}`;
    expect(assertLongTailFirmQuote(q, options(CROSS)).atomicSale).toBeUndefined();
    expect(refusal(() => assertLongTailFirmQuote(q, options(CROSS, { proceedsTokens: {} })))).toBe(
      "proceeds_token_unlisted",
    );
  });

  it("refuses a pull nonce this wallet signed until that pull's deadline passes", () => {
    const key = pullNonceKey(42161, TAKER, "42");
    const at = (deadline: number) =>
      options(CROSS, { signedPullNonces: new Map([[key, deadline]]) });
    expect(refusal(() => assertLongTailFirmQuote(crossQuote(), at(NOW)))).toBe("pull_nonce_reused");
    expect(() => assertLongTailFirmQuote(crossQuote(), at(NOW - 1))).not.toThrow();
    const other = new Map([
      [pullNonceKey(42161, TAKER, "41"), NOW + 60],
      [pullNonceKey(8453, TAKER, "42"), NOW + 60],
    ]);
    expect(() =>
      assertLongTailFirmQuote(crossQuote(), options(CROSS, { signedPullNonces: other })),
    ).not.toThrow();
  });

  it("returns the pull record the check looks up", () => {
    expect(assertLongTailFirmQuote(crossQuote(), options(CROSS)).pull).toEqual({
      key: pullNonceKey(42161, TAKER, "42"),
      deadline: NOW + 420,
    });
    expect(signedPullRecord(crossQuote())).toEqual({
      key: pullNonceKey(42161, TAKER, "42"),
      deadline: NOW + 420,
    });
  });

  it("holds the served decimals to the listed token's", () => {
    const q = crossQuote();
    q.min_sale_proceeds.decimals = 18;
    expect(refusal(() => assertLongTailFirmQuote(q, options(CROSS)))).toBe("min_proceeds_invalid");
  });

  it("returns the proceeds floor against the payout", () => {
    expect(assertLongTailFirmQuote(crossQuote(), options(CROSS)).proceedsFloor).toEqual({
      symbol: "USDC",
      payout: "41000000",
      payoutDecimals: 6,
      minOutInPayoutUnits: CROSS.min_out,
    });
  });

  it("refuses a proceeds token of another symbol than the destination's", () => {
    const q = crossQuote();
    q.eip712.message.toToken = BASE_WETH;
    expect(refusal(() => assertLongTailFirmQuote(q, options(CROSS)))).toBe(
      "proceeds_symbol_mismatch",
    );
  });

  it("refuses without a registry, or when either token is unregistered", () => {
    expect(
      refusal(() =>
        assertLongTailFirmQuote(crossQuote(), options(CROSS, { tokenRegistry: undefined })),
      ),
    ).toBe("proceeds_symbol_mismatch");
    const only =
      (key: string): TokenRegistry =>
      (chainId, address) =>
        `${chainId}:${address.toLowerCase()}` === key ? registry(chainId, address) : undefined;
    for (const key of Object.keys(SYMBOLS).slice(0, 1).concat(`8453:${BASE_USDC.toLowerCase()}`))
      expect(
        refusal(() =>
          assertLongTailFirmQuote(crossQuote(), options(CROSS, { tokenRegistry: only(key) })),
        ),
      ).toBe("proceeds_symbol_mismatch");
  });

  it("refuses a payout above the floor in destination units, rounding the floor down", () => {
    const proceeds = { chain_id: 42161, asset_id: CROSS.token_out, decimals: 18, amount: "" };
    const at =
      (decimals: number): TokenRegistry =>
      (chainId) => ({
        symbol: "USDC",
        decimals: chainId === 42161 ? 18 : decimals,
      });
    const q = crossQuote();
    // 18 -> 6 decimals: 41.2500009... rounds down to 41250000.
    proceeds.amount = "41250000999999999999";
    q.eip712.message.toAmount = "41250000";
    expect(assertProceedsCoverPayout(q, proceeds, at(6)).minOutInPayoutUnits).toBe("41250000");
    q.eip712.message.toAmount = "41250001";
    expect(refusal(() => assertProceedsCoverPayout(q, proceeds, at(6)))).toBe(
      "proceeds_below_payout",
    );
    // 6 -> 18 decimals scales up exactly.
    const six = { ...proceeds, decimals: 6, amount: "41250000" };
    q.eip712.message.toAmount = "41250000000000000000";
    expect(() =>
      assertProceedsCoverPayout(q, six, (chainId) => ({
        symbol: "USDC",
        decimals: chainId === 42161 ? 6 : 18,
      })),
    ).not.toThrow();
  });

  it("refuses an orderId whose seller is not the pin even when the witness matches it", () => {
    const q = crossQuote();
    expect(
      refusal(() => assertAtomicSaleOrderId(q, "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f")),
    ).toBe("order_id_mismatch");
  });
});

const SPEC_CASES: [string, any][] = spec.cases.map((c: any) => [c.name, c]);

// The spec's refusal cases: each mutates the base quote of its shape, then grades the verdict.
describe("@xochi/spec atomic-sale-order-id.json", () => {
  it("is anchored on the same Solidity values", () => {
    for (const [name, c] of Object.entries(spec.anchors) as [string, any][]) {
      expect(c.order_id).toBe(solidity.cases[name].order_id);
    }
  });

  it.each(SPEC_CASES)("%s", (_name, c) => {
    atClock(c.context.now);
    const opts: LongTailQuoteOptions = {
      sellerPins: c.context.seller_pins,
      proceedsTokens: c.context.proceeds_tokens,
      tokenRegistry: registryOf(c.context.token_registry),
      now: c.context.now,
      ...(c.context.pull_deadline_buffer_cap_seconds === undefined
        ? {}
        : { pullDeadlineBufferCapSeconds: c.context.pull_deadline_buffer_cap_seconds }),
      signedPullNonces: new Map(Object.entries(c.context.signed_pulls ?? {})),
    };
    if (c.expected.verdict === "accept") {
      const verified = assertLongTailFirmQuote(c.quote, opts);
      expect(verified.atomicSale?.orderId).toBe(c.expected.order_id);
    } else {
      expect(refusal(() => assertLongTailFirmQuote(c.quote, opts))).toBe(c.expected.reason);
    }
  });
});

// F5: the Permit2 signers fail closed without a pin.
describe("Permit2 signing pins", () => {
  const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
  beforeEach(() => atClock(NOW));

  it("signPullAuthorization refuses a Permit2 pull without longTail or permit2Spenders", async () => {
    const q = crossQuote();
    await expect(signPullAuthorization(q.pull_authorization, KEY)).rejects.toThrow(/without a pin/);
  });

  it("signPullAuthorization signs a Permit2 pull to a pinned spender only", async () => {
    const q = crossQuote();
    await expect(
      signPullAuthorization(q.pull_authorization, KEY, { permit2Spenders: [CROSS.seller] }),
    ).resolves.toMatch(/^0x[0-9a-f]{130}$/);
    await expect(
      signPullAuthorization(q.pull_authorization, KEY, { permit2Spenders: TAKER }),
    ).rejects.toThrow(/not a pinned spender/);
    await expect(
      signPullAuthorization(q.pull_authorization, KEY, { permit2Spenders: [] }),
    ).rejects.toThrow(/one or more addresses/);
  });

  it("signPullAuthorization signs a long-tail pull under its checks", async () => {
    const q = crossQuote();
    await expect(
      signPullAuthorization(q.pull_authorization, KEY, {
        longTail: { quote: q as any, ...options(CROSS) },
      }),
    ).resolves.toMatch(/^0x/);
  });

  const config = (patch: Partial<SignerConfig> = {}): SignerConfig => ({
    CHAINS: { base: { chainId: 8453, usdc: BASE_USDC } as any },
    PERMIT2_ADDRESS,
    TEST_SOLVER_WALLET: null,
    VALIDATE_SOLVER_ADDRESS: false,
    PRIVATE_KEY: KEY,
    ...patch,
  });
  const gasless = {
    request: { inputAmount: "1000000" },
    quoteExpires: NOW + 300,
    gasless: { to: CROSS.seller, nonce: "1", orderId: `0x${"cd".repeat(32)}` },
  } as any;

  it("signPermit2 refuses gasless.orderId without a spender pin", async () => {
    await expect(signPermit2(gasless, "base", config())).rejects.toThrow(/without a spender pin/);
    await expect(
      signPermit2(gasless, "base", config({ TEST_SOLVER_WALLET: CROSS.seller })),
    ).rejects.toThrow(/without a spender pin/);
  });

  it("signPermit2 signs only for the pinned spender", async () => {
    const pinned = config({ VALIDATE_SOLVER_ADDRESS: true, TEST_SOLVER_WALLET: CROSS.seller });
    await expect(signPermit2(gasless, "base", pinned)).resolves.toMatchObject({
      signature: expect.stringMatching(/^0x/),
    });
    await expect(
      signPermit2(gasless, "base", { ...pinned, TEST_SOLVER_WALLET: TAKER }),
    ).rejects.toThrow(/Solver address mismatch/);
  });
});
