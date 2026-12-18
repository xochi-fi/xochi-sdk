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
  atomicSaleIntentWord,
  computeAtomicSaleOrderId,
  PERMIT2_ADDRESS,
  PERMIT2_TYPES,
  pullNonceKey,
  signedPullRecord,
  XOCHI_TYPES,
  XochiIntentMismatchError,
  type LongTailQuoteOptions,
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

const options = (c: any, patch: Partial<LongTailQuoteOptions> = {}): LongTailQuoteOptions => ({
  sellerPins: {
    [Number(c.chain_id)]: [{ seller: c.seller, valid_from: 0, valid_until: NOW + 3600 }],
  },
  proceedsTokens: { [Number(c.chain_id)]: [{ address: c.token_out, decimals: 6 }] },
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
    toToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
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
