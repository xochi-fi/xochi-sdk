#!/usr/bin/env node
// Generates `conformance/atomic-sale-order-id.json` (+ `.schema.json`): SPEC 0.19 §2.3, the
// `atomic_sale` Permit2 witness `orderId` a client recomputes before signing a firm long-tail
// quote, and the client checks around it.
//
// - `anchors` are Riddler's Solidity-authored vectors (AtomicSeller `orderIdOf`,
//   `contracts/atomic-seller/snapshots/order-id-vectors.json` @ e5bdba1ff), copied as DATA
//   below. This generator recomputes each with ethers and stops on any difference, so the
//   file can never disagree with the contract's bytes. `@xochi/signer` holds its own
//   computation to the same Riddler file (its `test/vectors/riddler-atomic-seller`).
// - `cases` are whole firm quotes with the caller's context (seller pins, proceeds-token
//   allowlist, token registry, clock, deadline cap, signed pull keys) and a verdict: `accept` with the
//   recomputed `order_id`, or `reject` with a reason from `reasons`. Verdicts are written as
//   data from SPEC §2.3; only the witness orderIds are computed, with ethers' generic ABI
//   coder (a wrong-encoding case hashes the wrong encoding on purpose).
//
// Imports nothing from `@xochi/signer`. Token addresses are public mainnet deployments; the
// seller addresses are Riddler's fixtures; the taker is public Hardhat/Anvil account #1's
// address (no signature is made).
//
// Run: npm run generate:atomic-sale -w @xochi/spec   (SPEC_VECTORS_DIR overrides the output dir)

import { ethers } from "ethers";

import { HEX32, STR, UINT, obj, writeVectors } from "./_lib.js";

const SPEC_VERSION = "0.19.0";
const NAME = "atomic-sale-order-id";
const TAG_PREIMAGE = "riddler.atomic-seller.order.v1";
const TAG = ethers.keccak256(ethers.toUtf8Bytes(TAG_PREIMAGE));
const ZERO = "0x0000000000000000000000000000000000000000";
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const NOW = 1900000000;

const ARB = "0x912CE59144191C1204E64559FE8253a0e49E6548";
const ARB_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const ARB_WETH = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const BASE_WETH = "0x4200000000000000000000000000000000000006";
const OP_USDC = "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85";
/** BNB Smart Chain's Binance-Peg USDC: the same symbol at 18 decimals. */
const BSC_USDC = "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d";
/** Not a token anyone lists: the junk proceeds token of a hostile quote. */
const JUNK = "0x00000000000000000000000000000000DeaDBeef";
const TAKER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER_RECIPIENT = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

// Riddler contracts/atomic-seller/snapshots/order-id-vectors.json @ e5bdba1ff (verbatim values).
const ANCHORS = {
  arbitrum_cross_chain: {
    chain_id: "42161",
    intent_id: "xochi-intent-0001",
    intent_word: "0x988a1ef984a35a03c7107260048c36703d46c58a4b551ee9d4a727e24ace8159",
    min_out: "41250000",
    order_id: "0x685faa36640c3edfe4b3cd149f1a005dbb82929f3410ac709633a8cdc14f38b9",
    payout: "0",
    recipient: "0x0000000000000000000000000000000000000000",
    seller: "0x2e234DAe75C793f67A35089C9d99245E1C58470b",
    token_out: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
  },
  arbitrum_same_chain_public: {
    chain_id: "42161",
    intent_id: "8b0c3a1e-5f2d-4c7a-9e61-0d2f3b4a5c6d",
    intent_word: "0xc475083e8bbe128c959f8e036bed174cc3d6ddbcde6b9fdafb95bf696e83a241",
    min_out: "2100000000000000",
    order_id: "0x3696068074657ef4390e0b96fcb53b317f919a86619368a77a9a8fd22540ab08",
    payout: "2000000000000000",
    recipient: "0x00000000000000000000000000000000BEeFbEef",
    seller: "0x2e234DAe75C793f67A35089C9d99245E1C58470b",
    token_out: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
  },
  base_cross_chain: {
    chain_id: "8453",
    intent_id: "xi_4cde2e563a83960ceb3dd07806e97fbe",
    intent_word: "0xedec0eea9f8fd06409dc02818553c14f84aee99df129036299cfd8a65758806c",
    min_out: "73605133",
    order_id: "0x94c9413e68126dcbbfd057316f5b9fa5a2727ca5a64a707290db13a12cb144cb",
    payout: "0",
    recipient: "0x0000000000000000000000000000000000000000",
    seller: "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f",
    token_out: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  },
} as const;
const RIDDLER_TAG = "0xf333ade2d010c81c8ee11124011ef564f0c1267d1cff7fc0e69e0e02416ec001";

type Order = {
  chain_id: string | number;
  seller: string;
  intent_id: string;
  token_out: string;
  min_out: string;
  recipient: string;
  payout: string;
};
const WORDS = [
  "bytes32",
  "uint256",
  "address",
  "bytes32",
  "address",
  "uint256",
  "address",
  "uint256",
];
const words = (o: Order) => [
  TAG,
  BigInt(o.chain_id),
  o.seller,
  ethers.keccak256(ethers.toUtf8Bytes(o.intent_id)),
  o.token_out,
  BigInt(o.min_out),
  o.recipient,
  BigInt(o.payout),
];
const orderId = (o: Order): string =>
  ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(WORDS, words(o)));

if (TAG !== RIDDLER_TAG) throw new Error(`tag ${TAG} is not Riddler's ${RIDDLER_TAG}`);
for (const [name, a] of Object.entries(ANCHORS)) {
  if (ethers.keccak256(ethers.toUtf8Bytes(a.intent_id)) !== a.intent_word)
    throw new Error(`${name}: intent word differs from Riddler's`);
  if (orderId(a) !== a.order_id) throw new Error(`${name}: orderId differs from Riddler's`);
}

// --- Quotes ----------------------------------------------------------------------------------

type Json = Record<string, any>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const XOCHI_TYPES = {
  XochiIntent: [
    { name: "intentId", type: "string" },
    { name: "quoteId", type: "string" },
    { name: "wallet", type: "address" },
    { name: "recipient", type: "string" },
    { name: "fromChainId", type: "uint256" },
    { name: "toChainId", type: "uint256" },
    { name: "fromToken", type: "string" },
    { name: "toToken", type: "string" },
    { name: "fromAmount", type: "uint256" },
    { name: "toAmount", type: "uint256" },
    { name: "settlementPreference", type: "string" },
    { name: "deadline", type: "uint256" },
  ],
};
const PERMIT2_TYPES = {
  PermitWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "OriginPullWitness" },
  ],
  TokenPermissions: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ],
  OriginPullWitness: [{ name: "orderId", type: "bytes32" }],
};

const FROM_AMOUNT = "5000000000000000000";
type Shape = {
  anchor: Order;
  toChainId: number;
  toToken: string;
  toAmount: string;
  recipient: string;
  settlementPreference: string;
};

const quote = (s: Shape): Json => {
  const chainId = Number(s.anchor.chain_id);
  return {
    quote_kind: "firm",
    intent_id: s.anchor.intent_id,
    quote_id: "q_atomic_1",
    payment_method: "permit2",
    execution_order: "atomic_sale",
    expires_at: NOW + 300,
    guaranteed_to_amount: s.toAmount,
    expected_to_amount: s.toAmount,
    delivery: "exact",
    min_sale_proceeds: {
      chain_id: chainId,
      asset_id: s.anchor.token_out,
      decimals: s.anchor.token_out === ARB_WETH ? 18 : 6,
      amount: s.anchor.min_out,
    },
    eip712: {
      domain: {
        name: "Xochi",
        version: "3",
        chainId,
        salt: ethers.keccak256(ethers.toUtf8Bytes("3")),
      },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        intentId: s.anchor.intent_id,
        quoteId: "q_atomic_1",
        wallet: TAKER,
        recipient: s.recipient,
        fromChainId: chainId,
        toChainId: s.toChainId,
        fromToken: ARB,
        toToken: s.toToken,
        fromAmount: FROM_AMOUNT,
        toAmount: s.toAmount,
        settlementPreference: s.settlementPreference,
        deadline: NOW + 300,
      },
    },
    pull_authorization: {
      domain: { name: "Permit2", chainId, verifyingContract: PERMIT2 },
      types: PERMIT2_TYPES,
      primaryType: "PermitWitnessTransferFrom",
      message: {
        permitted: { token: ARB, amount: FROM_AMOUNT },
        spender: s.anchor.seller,
        nonce: "42",
        deadline: NOW + 420,
        witness: { orderId: orderId(s.anchor) },
      },
    },
  };
};

const SAME = ANCHORS.arbitrum_same_chain_public;
const CROSS = ANCHORS.arbitrum_cross_chain;
const BASE = ANCHORS.base_cross_chain;
const SAME_SHAPE: Shape = {
  anchor: SAME,
  toChainId: 42161,
  toToken: SAME.token_out,
  toAmount: SAME.payout,
  recipient: SAME.recipient,
  settlementPreference: "public",
};
const CROSS_SHAPE: Shape = {
  anchor: CROSS,
  toChainId: 8453,
  toToken: BASE_USDC,
  toAmount: "41000000",
  recipient: TAKER,
  settlementPreference: "public",
};
const BASE_SHAPE: Shape = {
  anchor: BASE,
  toChainId: 10,
  toToken: OP_USDC,
  toAmount: "73000000",
  recipient: TAKER,
  settlementPreference: "stealth",
};

const token = (address: string, decimals: number) => ({ address, decimals });
const reg = (address: string, symbol: string, decimals: number) => ({ address, symbol, decimals });
const REGISTRY = {
  10: [reg(OP_USDC, "USDC", 6)],
  42161: [reg(ARB_USDC, "USDC", 6), reg(ARB_WETH, "WETH", 18)],
  8453: [reg(BASE_USDC, "USDC", 6), reg(BASE_WETH, "WETH", 18)],
};
const pullKey = (chainId: number, nonce: string) => `${chainId}:${TAKER.toLowerCase()}:${nonce}`;
const context = (patch: Json = {}): Json => ({
  now: NOW,
  seller_pins: {
    42161: [{ seller: SAME.seller, valid_from: 0, valid_until: NOW + 3600 }],
    8453: [{ seller: BASE.seller, valid_from: 0, valid_until: NOW + 3600 }],
  },
  proceeds_tokens: {
    42161: [token(ARB_USDC, 6), token(ARB_WETH, 18)],
    8453: [token(BASE_USDC, 6), token(BASE_WETH, 18)],
  },
  token_registry: REGISTRY,
  ...patch,
});

type Case = { name: string; clause: string; context: Json; quote: Json; expected: Json };
const cases: Case[] = [];
const accept = (name: string, clause: string, q: Json, ctx: Json = context()) => {
  const witness = q.pull_authorization.message.witness.orderId;
  cases.push({
    name,
    clause,
    context: ctx,
    quote: q,
    expected:
      q.execution_order === "atomic_sale"
        ? { verdict: "accept", order_id: witness.toLowerCase() }
        : { verdict: "accept" },
  });
};
const reject = (name: string, clause: string, q: Json, reason: string, ctx: Json = context()) =>
  cases.push({ name, clause, context: ctx, quote: q, expected: { verdict: "reject", reason } });
const mutate = (s: Shape, fn: (q: Json) => void): Json => {
  const q = clone(quote(s));
  fn(q);
  return q;
};
const witness = (q: Json, o: Order) => {
  q.pull_authorization.message.witness.orderId = orderId(o);
};

// Accepted shapes.
accept(
  "same-chain-public-valid",
  "a same-chain public order commits the signed recipient and G as its payout leg",
  quote(SAME_SHAPE),
);
accept(
  "cross-chain-valid",
  "a cross-chain order has no payout leg (address(0), 0)",
  quote(CROSS_SHAPE),
);
accept("cross-chain-base-stealth-valid", "another chain and seller", quote(BASE_SHAPE));
accept(
  "same-chain-stealth-zero-leg-valid",
  "a same-chain order that is not public has no payout leg",
  mutate(SAME_SHAPE, (q) => {
    q.eip712.message.settlementPreference = "stealth";
    witness(q, { ...SAME, recipient: ZERO, payout: "0" });
  }),
);
accept(
  "same-chain-shielded-zero-leg-valid",
  "a same-chain shielded order has no payout leg",
  mutate(SAME_SHAPE, (q) => {
    q.eip712.message.settlementPreference = "shielded";
    witness(q, { ...SAME, recipient: ZERO, payout: "0" });
  }),
);
accept(
  "same-chain-empty-recipient-is-wallet",
  "an intent that signs no recipient pays the wallet",
  mutate(SAME_SHAPE, (q) => {
    q.eip712.message.recipient = "";
    witness(q, { ...SAME, recipient: TAKER });
  }),
);
accept(
  "witness-uppercase-hex",
  "the witness compares case-insensitively",
  mutate(CROSS_SHAPE, (q) => {
    q.pull_authorization.message.witness.orderId = "0x" + orderId(CROSS).slice(2).toUpperCase();
  }),
);
accept(
  "solver-fronted-no-order-id",
  "solver_fronted: no atomic sale, so no orderId check; the proceeds allowlist still holds",
  mutate(CROSS_SHAPE, (q) => {
    q.execution_order = "solver_fronted";
    q.pull_authorization.message.witness.orderId = "0x" + "11".repeat(32);
  }),
);

// order_id_mismatch: sane terms that are not what the witness hashes.
reject(
  "wrong-token-out",
  "tokenOut is min_sale_proceeds.asset_id",
  mutate(CROSS_SHAPE, (q) => {
    q.min_sale_proceeds.asset_id = ARB_WETH;
    q.min_sale_proceeds.decimals = 18;
  }),
  "order_id_mismatch",
);
reject(
  "wrong-min-out",
  "minOut is min_sale_proceeds.amount",
  mutate(CROSS_SHAPE, (q) => {
    q.min_sale_proceeds.amount = "41250001";
  }),
  "order_id_mismatch",
);
reject(
  "wrong-recipient",
  "a same-chain public recipient is the signed recipient",
  mutate(SAME_SHAPE, (q) => {
    q.eip712.message.recipient = OTHER_RECIPIENT;
  }),
  "order_id_mismatch",
);
reject(
  "wrong-payout",
  "a same-chain public payout is the signed toAmount",
  mutate(SAME_SHAPE, (q) => {
    q.eip712.message.toAmount = "1999999999999999";
    q.guaranteed_to_amount = q.expected_to_amount = "1999999999999999";
  }),
  "order_id_mismatch",
);
reject(
  "payout-on-cross-chain",
  "a cross-chain order has no payout leg",
  mutate(CROSS_SHAPE, (q) => witness(q, { ...CROSS, recipient: TAKER, payout: "41000000" })),
  "order_id_mismatch",
);
reject(
  "payout-on-same-chain-stealth",
  "a same-chain stealth order has no payout leg",
  mutate(SAME_SHAPE, (q) => {
    q.eip712.message.settlementPreference = "stealth";
  }),
  "order_id_mismatch",
);
reject(
  "payout-on-same-chain-shielded",
  "a same-chain shielded order has no payout leg",
  mutate(SAME_SHAPE, (q) => {
    q.eip712.message.settlementPreference = "shielded";
  }),
  "order_id_mismatch",
);
reject(
  "wrong-seller-word",
  "seller is the client's pin, which the Permit2 spender equals",
  mutate(CROSS_SHAPE, (q) => witness(q, { ...CROSS, seller: BASE.seller })),
  "order_id_mismatch",
);
reject(
  "wrong-chain-id",
  "chainId is the signed fromChainId",
  mutate(CROSS_SHAPE, (q) => witness(q, { ...CROSS, chain_id: "8453" })),
  "order_id_mismatch",
);
reject(
  "wrong-intent-id",
  "intentId is keccak256 of the signed intentId's UTF-8 bytes",
  mutate(CROSS_SHAPE, (q) => witness(q, { ...CROSS, intent_id: "xochi-intent-0002" })),
  "order_id_mismatch",
);
reject(
  "intent-word-not-hashed",
  "the intentId word is the hash, never the string's bytes",
  mutate(CROSS_SHAPE, (q) => {
    const w = words(CROSS);
    w[3] = ethers.zeroPadBytes(ethers.toUtf8Bytes(CROSS.intent_id), 32);
    q.pull_authorization.message.witness.orderId = ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(WORDS, w),
    );
  }),
  "order_id_mismatch",
);
reject(
  "encode-packed",
  "abi.encode (eight 32-byte words), not abi.encodePacked",
  mutate(CROSS_SHAPE, (q) => {
    q.pull_authorization.message.witness.orderId = ethers.solidityPackedKeccak256(
      WORDS,
      words(CROSS),
    );
  }),
  "order_id_mismatch",
);
reject(
  "missing-tag",
  "the first word is the order tag",
  mutate(CROSS_SHAPE, (q) => {
    q.pull_authorization.message.witness.orderId = ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(WORDS.slice(1), words(CROSS).slice(1)),
    );
  }),
  "order_id_mismatch",
);
reject(
  "witness-not-bytes32",
  "the witness orderId is a bytes32",
  mutate(CROSS_SHAPE, (q) => {
    q.pull_authorization.message.witness.orderId = orderId(CROSS).slice(0, 64);
  }),
  "order_id_mismatch",
);

// atomic_sale_terms_invalid: terms the contract refuses or that contradict the signed intent.
reject(
  "payout-above-min-out",
  "the payout never exceeds minOut (AtomicSeller BadPayout)",
  mutate(SAME_SHAPE, (q) => {
    q.eip712.message.toAmount = "2100000000000001";
    q.guaranteed_to_amount = q.expected_to_amount = "2100000000000001";
    witness(q, { ...SAME, payout: "2100000000000001" });
  }),
  "atomic_sale_terms_invalid",
);
reject(
  "same-chain-token-out-not-to-token",
  "a same-chain sale's proceeds token is the destination token itself",
  mutate(SAME_SHAPE, (q) => {
    q.min_sale_proceeds.asset_id = ARB_USDC;
    q.min_sale_proceeds.decimals = 6;
    witness(q, { ...SAME, token_out: ARB_USDC });
  }),
  "atomic_sale_terms_invalid",
);
reject(
  "token-out-is-token-in",
  "tokenOut differs from the token sold",
  mutate(CROSS_SHAPE, (q) => {
    q.min_sale_proceeds.asset_id = ARB;
    q.min_sale_proceeds.decimals = 18;
    witness(q, { ...CROSS, token_out: ARB });
  }),
  "atomic_sale_terms_invalid",
  context({
    proceeds_tokens: { 42161: [token(ARB_USDC, 6), token(ARB_WETH, 18), token(ARB, 18)] },
  }),
);
reject(
  "served-intent-id-differs",
  "the quote's intent_id is the signed intentId",
  mutate(CROSS_SHAPE, (q) => {
    q.intent_id = "xochi-intent-0002";
  }),
  "atomic_sale_terms_invalid",
);

// proceeds_token_unlisted: a self-consistent quote whose proceeds token the client does not list.
reject(
  "junk-proceeds-token",
  "a junk tokenOut with a huge minOut is refused even though its orderId recomputes",
  mutate(CROSS_SHAPE, (q) => {
    q.min_sale_proceeds.asset_id = JUNK;
    q.min_sale_proceeds.amount = "1000000000000000000000000";
    witness(q, { ...CROSS, token_out: JUNK, min_out: "1000000000000000000000000" });
  }),
  "proceeds_token_unlisted",
);
reject(
  "no-proceeds-list-for-chain",
  "a chain with no allowlist entry refuses",
  quote(CROSS_SHAPE),
  "proceeds_token_unlisted",
  context({ proceeds_tokens: { 8453: [token(BASE_USDC, 6)] } }),
);
reject(
  "solver-fronted-junk-refund-token",
  "the allowlist holds under solver_fronted too: min_sale_proceeds is the refund floor",
  mutate(CROSS_SHAPE, (q) => {
    q.execution_order = "solver_fronted";
    q.min_sale_proceeds.asset_id = JUNK;
  }),
  "proceeds_token_unlisted",
);

// The proceeds floor (SHOULD, 0.19): the venue sells for the destination's own symbol and
// sizes G from the sale's guaranteed output less fees, rounding down.
accept(
  "proceeds-floor-equals-payout",
  "minOut in destination decimals may equal G",
  mutate(CROSS_SHAPE, (q) => {
    q.eip712.message.toAmount = q.guaranteed_to_amount = q.expected_to_amount = CROSS.min_out;
  }),
);
reject(
  "proceeds-floor-below-payout",
  "minOut in destination decimals is at least G",
  mutate(CROSS_SHAPE, (q) => {
    q.eip712.message.toAmount = q.guaranteed_to_amount = q.expected_to_amount = "41250001";
  }),
  "proceeds_below_payout",
);
const BSC_CONTEXT = context({ token_registry: { ...REGISTRY, 56: [reg(BSC_USDC, "USDC", 18)] } });
accept(
  "proceeds-floor-scaled-to-destination-decimals",
  "minOut is rescaled from the proceeds token's decimals to the destination token's",
  mutate(CROSS_SHAPE, (q) => {
    q.eip712.message.toChainId = 56;
    q.eip712.message.toToken = BSC_USDC;
    q.eip712.message.toAmount =
      q.guaranteed_to_amount =
      q.expected_to_amount =
        CROSS.min_out + "000000000000";
  }),
  BSC_CONTEXT,
);
reject(
  "proceeds-floor-scaled-below-payout",
  "the rescaled floor is compared in destination units",
  mutate(CROSS_SHAPE, (q) => {
    q.eip712.message.toChainId = 56;
    q.eip712.message.toToken = BSC_USDC;
    q.eip712.message.toAmount =
      q.guaranteed_to_amount =
      q.expected_to_amount =
        CROSS.min_out + "000000000001";
  }),
  "proceeds_below_payout",
  BSC_CONTEXT,
);
reject(
  "proceeds-symbol-not-destination",
  "the proceeds token's registry symbol is the destination token's",
  mutate(CROSS_SHAPE, (q) => {
    q.eip712.message.toToken = BASE_WETH;
    q.eip712.message.toAmount = q.guaranteed_to_amount = q.expected_to_amount = "1";
  }),
  "proceeds_symbol_mismatch",
);
reject(
  "proceeds-destination-unregistered",
  "a destination token the registry does not list refuses",
  quote(CROSS_SHAPE),
  "proceeds_symbol_mismatch",
  context({ token_registry: { ...REGISTRY, 8453: [reg(BASE_WETH, "WETH", 18)] } }),
);
reject(
  "proceeds-token-unregistered",
  "a proceeds token the registry does not list refuses, even when allowlisted",
  quote(CROSS_SHAPE),
  "proceeds_symbol_mismatch",
  context({ token_registry: { ...REGISTRY, 42161: [reg(ARB_WETH, "WETH", 18)] } }),
);
reject(
  "solver-fronted-floor-below-payout",
  "the floor holds under solver_fronted too",
  mutate(CROSS_SHAPE, (q) => {
    q.execution_order = "solver_fronted";
    q.eip712.message.toAmount = q.guaranteed_to_amount = q.expected_to_amount = "41250001";
  }),
  "proceeds_below_payout",
);

// The SPEC 0.18 terms, in shipped clients.
reject(
  "execution-order-unknown",
  "execution_order is atomic_sale or solver_fronted",
  mutate(CROSS_SHAPE, (q) => {
    q.execution_order = "pull_then_sell";
  }),
  "execution_order_unknown",
);
reject(
  "execution-order-missing",
  "execution_order is required",
  mutate(CROSS_SHAPE, (q) => {
    delete q.execution_order;
  }),
  "execution_order_unknown",
);
reject(
  "payment-method-not-permit2",
  "a long-tail quote declares permit2",
  mutate(CROSS_SHAPE, (q) => {
    q.payment_method = "pimlico";
  }),
  "payment_method_mismatch",
);
reject(
  "min-proceeds-missing",
  "min_sale_proceeds is required",
  mutate(CROSS_SHAPE, (q) => {
    delete q.min_sale_proceeds;
  }),
  "min_proceeds_invalid",
);
reject(
  "min-proceeds-zero",
  "min_sale_proceeds.amount is positive",
  mutate(CROSS_SHAPE, (q) => {
    q.min_sale_proceeds.amount = "0";
  }),
  "min_proceeds_invalid",
);
reject(
  "min-proceeds-other-chain",
  "min_sale_proceeds is on the origin chain",
  mutate(CROSS_SHAPE, (q) => {
    q.min_sale_proceeds.chain_id = 8453;
  }),
  "min_proceeds_invalid",
);
reject(
  "min-proceeds-json-number",
  "min_sale_proceeds.amount is a decimal string",
  mutate(CROSS_SHAPE, (q) => {
    q.min_sale_proceeds.amount = 41250000;
  }),
  "min_proceeds_invalid",
);
reject(
  "min-proceeds-decimals-not-the-tokens",
  "min_sale_proceeds.decimals are the listed proceeds token's (a served scale never reaches a display)",
  mutate(CROSS_SHAPE, (q) => {
    q.min_sale_proceeds.decimals = 0;
  }),
  "min_proceeds_invalid",
);
reject(
  "partial-pull",
  "the Permit2 amount is the whole signed fromAmount",
  mutate(CROSS_SHAPE, (q) => {
    q.pull_authorization.message.permitted.amount = "4999999999999999999";
  }),
  "pull_amount_mismatch",
);
reject(
  "pull-deadline-before-expiry",
  "the Permit2 deadline is not before expires_at",
  mutate(CROSS_SHAPE, (q) => {
    q.pull_authorization.message.deadline = NOW + 299;
  }),
  "pull_deadline_before_expiry",
);
reject(
  "pull-deadline-beyond-default-cap",
  "deadline - expires_at is at most 600 s when the venue's configuration names no cap",
  mutate(CROSS_SHAPE, (q) => {
    q.pull_authorization.message.deadline = NOW + 300 + 601;
  }),
  "pull_deadline_too_far",
);
reject(
  "pull-deadline-beyond-venue-cap",
  "the venue's configured cap applies when given",
  quote(CROSS_SHAPE),
  "pull_deadline_too_far",
  context({ pull_deadline_buffer_cap_seconds: 119 }),
);
accept(
  "pull-deadline-at-venue-cap",
  "the cap is inclusive",
  quote(CROSS_SHAPE),
  context({ pull_deadline_buffer_cap_seconds: 120 }),
);
reject(
  "pull-nonce-reused",
  "a pull nonce this wallet signed whose Permit2 deadline has not passed",
  quote(CROSS_SHAPE),
  "pull_nonce_reused",
  context({ signed_pulls: { [pullKey(42161, "42")]: NOW + 60 } }),
);
reject(
  "pull-nonce-reused-at-deadline",
  "the earlier pull is spendable at its deadline itself",
  quote(CROSS_SHAPE),
  "pull_nonce_reused",
  context({ signed_pulls: { [pullKey(42161, "42")]: NOW } }),
);
accept(
  "pull-nonce-lapsed",
  "a signed pull past its Permit2 deadline can never be spent; the venue reissues its nonce",
  quote(CROSS_SHAPE),
  context({ signed_pulls: { [pullKey(42161, "42")]: NOW - 1 } }),
);
accept(
  "pull-nonce-other-chain",
  "the nonce key is per chain and owner",
  quote(CROSS_SHAPE),
  context({
    signed_pulls: { [pullKey(8453, "42")]: NOW + 60, [pullKey(42161, "41")]: NOW + 60 },
  }),
);
reject(
  "seller-unlisted",
  "the Permit2 spender is the pinned seller",
  mutate(CROSS_SHAPE, (q) => {
    q.pull_authorization.message.spender = BASE.seller;
  }),
  "seller_unlisted",
);

const REASONS = [
  "order_id_mismatch",
  "atomic_sale_terms_invalid",
  "proceeds_token_unlisted",
  "proceeds_symbol_mismatch",
  "proceeds_below_payout",
  "execution_order_unknown",
  "payment_method_mismatch",
  "min_proceeds_invalid",
  "pull_amount_mismatch",
  "pull_deadline_before_expiry",
  "pull_deadline_too_far",
  "pull_nonce_reused",
  "seller_unlisted",
];
for (const c of cases) {
  if (c.expected.verdict === "reject" && !REASONS.includes(c.expected.reason))
    throw new Error(`${c.name}: reason ${c.expected.reason} is not listed`);
}

const out = {
  $schema: `./${NAME}.schema.json`,
  version: 1,
  spec_version: SPEC_VERSION,
  description:
    "SPEC §2.3 atomic_sale: the Permit2 witness orderId a client recomputes from signed and pinned values before signing, and the firm long-tail checks around it. Anchors are Riddler's Solidity-authored values.",
  tag_preimage: TAG_PREIMAGE,
  tag: TAG,
  derivation:
    "keccak256(abi.encode(tag, fromChainId, seller, keccak256(utf8(intentId)), min_sale_proceeds.asset_id, min_sale_proceeds.amount, recipient, payout)); seller is the client's pin; recipient and payout are the signed recipient (the wallet when empty) and toAmount on a same-chain public order, else address(0) and 0",
  anchor_source:
    "axol-io/Riddler contracts/atomic-seller/snapshots/order-id-vectors.json @ e5bdba1ffff243e82397335e09d90b2f95836870",
  reasons: REASONS,
  anchors: ANCHORS,
  cases,
};

const anchorSchema = obj({
  chain_id: UINT,
  intent_id: STR,
  intent_word: HEX32,
  min_out: UINT,
  order_id: HEX32,
  payout: UINT,
  recipient: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
  seller: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
  token_out: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
});
const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: `https://spec.xochi.fi/conformance/${NAME}.schema.json`,
  title: "SPEC §2.3 atomic_sale orderId and firm long-tail client checks",
  ...obj({
    $schema: { const: `./${NAME}.schema.json` },
    version: { const: 1 },
    spec_version: { const: SPEC_VERSION },
    description: STR,
    tag_preimage: { const: TAG_PREIMAGE },
    tag: HEX32,
    derivation: STR,
    anchor_source: STR,
    reasons: { type: "array", items: STR },
    anchors: {
      type: "object",
      additionalProperties: false,
      required: Object.keys(ANCHORS),
      properties: Object.fromEntries(Object.keys(ANCHORS).map((k) => [k, anchorSchema])),
    },
    cases: {
      type: "array",
      minItems: 1,
      items: obj({
        name: STR,
        clause: STR,
        context: {
          type: "object",
          required: ["now", "seller_pins", "proceeds_tokens", "token_registry"],
          properties: {
            now: { type: "integer" },
            seller_pins: { type: "object" },
            proceeds_tokens: { type: "object" },
            token_registry: { type: "object" },
            pull_deadline_buffer_cap_seconds: { type: "integer", minimum: 0 },
            signed_pulls: { type: "object", additionalProperties: { type: "integer" } },
          },
          additionalProperties: false,
        },
        quote: { type: "object" },
        expected: {
          oneOf: [
            obj({ verdict: { const: "accept" }, order_id: HEX32 }, ["order_id"]),
            obj({ verdict: { const: "reject" }, reason: { enum: REASONS } }),
          ],
        },
      }),
    },
  }),
};

writeVectors(`${NAME}.json`, out, {
  schema,
  summary: `wrote ${cases.length} cases, ${Object.keys(ANCHORS).length} anchors -> ${NAME}.json`,
});
