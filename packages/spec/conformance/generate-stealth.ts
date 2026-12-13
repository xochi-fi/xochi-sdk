#!/usr/bin/env node
// Generates the stealth payout sets (SPEC §2.4, §2.5; Riddler item 416 stage 0):
//
//   - `stealth.json`: ERC-5564 key derivation (`derive_keys`) and sender-side generation
//     (`generate`). The vectors are the ones `@xochi/signer` has pinned since 6da48e4b
//     (`packages/signer/test/vectors/stealth_vectors.json`), which Riddler vendored verbatim.
//   - `stealth-7702.json`: the `eip7702` payout: 57-byte ERC-5564 scheme-1 metadata,
//     `address(P')` matching, the restealth destination `P''`, and the EIP-7702
//     authorization digest per chain (8453, 42161, 84532, 1), signed by a vector `p'`.
//   - `userop-eip7702.json`: the EntryPoint v0.8 userOpHash for EIP-7702 senders. Re-homed
//     from Riddler's `erc4337_v08_eip7702_multichain.json`: the same key, base op and cases in
//     the same shape, plus Arbitrum One cases.
//
// INDEPENDENT OF @xochi/signer and of Riddler: curve arithmetic is @noble/curves, hashing is
// ethers' keccak256, and every 7702 and userOp value comes from viem (`hashAuthorization`,
// `signAuthorization`, `getUserOperationHash`). Implementations meet only at the committed JSON.
// Every key here is a TEST key and must never hold funds.
//
// Run: npm run generate:stealth -w @xochi/spec   (SPEC_VECTORS_DIR overrides the output dir)

import { secp256k1 } from "@noble/curves/secp256k1";
import { ethers } from "ethers";
import { privateKeyToAccount } from "viem/accounts";
import {
  entryPoint08Address,
  formatUserOperationRequest,
  getUserOperationHash,
} from "viem/account-abstraction";
import { hashAuthorization, recoverAuthorizationAddress } from "viem/utils";

import { ADDR, arr, HEX32, obj, SIG_ECDSA, STR, UINT, writeVectors } from "./_lib.js";

// --- Literals ----------------------------------------------------------------------------

/** eth-infinitism Simple7702Account for EntryPoint v0.8 (`@xochi/client` `SIMPLE_7702_ACCOUNT`). */
const SIMPLE_7702 = "0xe6Cae83BdE06E4c305530e199D7217f42808555B";
const EIP7702_MARKER = "0x7702000000000000000000000000000000000000";
const RESTEALTH_TAG = "xochi-restealth-v1";
const ERC20_TRANSFER = "0xa9059cbb";
const NATIVE_SELECTOR = "0xeeeeeeee";
const NATIVE_TOKEN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const AUTH_CHAINS = [8453, 42161, 84532, 1] as const;
const USDC: Record<number, string> = {
  1: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  8453: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  42161: "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
  84532: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
};

const N = secp256k1.CURVE.n;
const G = secp256k1.ProjectivePoint.BASE;

// --- Primitives (noble + keccak) ---------------------------------------------------------

const strip0x = (h: string) => (h.startsWith("0x") ? h.slice(2) : h);
const hex32 = (x: bigint) => "0x" + x.toString(16).padStart(64, "0");
const scalar = (h: string) => BigInt("0x" + strip0x(h)) % N;
const compressed = (k: bigint) => ethers.hexlify(G.multiply(k).toRawBytes(true));
const point = (h: string) => secp256k1.ProjectivePoint.fromHex(strip0x(h));
const addressOf = (p: InstanceType<typeof secp256k1.ProjectivePoint>) =>
  "0x" + ethers.keccak256(p.toRawBytes(false).slice(1)).slice(-40);
const keccakScalar = (bytes: Uint8Array | string): bigint => {
  const k = scalar(ethers.keccak256(bytes));
  if (k === 0n) throw new Error("scalar reduces to 0");
  return k;
};

function deriveKeys(signature: string) {
  const clean = strip0x(signature);
  const key = (domain: string) => keccakScalar(ethers.toUtf8Bytes(`${domain}:${clean}`));
  const spending = key("stealth:spending");
  const viewing = key("stealth:viewing");
  return {
    spending_priv: hex32(spending),
    spending_pub: compressed(spending),
    viewing_priv: hex32(viewing),
    viewing_pub: compressed(viewing),
  };
}

/** Sender side (ERC-5564 scheme 1): S = r*V, h = keccak(compress(S)), P' = P + h*G. */
function generate(spendingPub: string, viewingPub: string, ephemeral: bigint) {
  const h = ethers.getBytes(
    ethers.keccak256(point(viewingPub).multiply(ephemeral).toRawBytes(true)),
  );
  return {
    stealth_address: addressOf(point(spendingPub).add(G.multiply(scalar(ethers.hexlify(h))))),
    ephemeral_pub: compressed(ephemeral),
    view_tag: h[0]!,
  };
}

/** Receiver side: S = v*R, p' = (s + keccak(compress(S))) mod n (SPEC §2.4). */
function receive(spendingPriv: string, viewingPriv: string, ephemeralPub: string) {
  const sharedHash = ethers.keccak256(
    point(ephemeralPub).multiply(scalar(viewingPriv)).toRawBytes(true),
  );
  const p = (scalar(spendingPriv) + scalar(sharedHash)) % N;
  return {
    view_tag: ethers.getBytes(sharedHash)[0]!,
    stealth_priv: hex32(p),
    stealth_address: addressOf(G.multiply(p)),
  };
}

/** 57-byte ERC-5564 scheme-1 metadata: viewTag(1) || selector(4) || token(20) || amount(32). */
function standardMetadata(viewTag: number, token: string, amount: bigint): string {
  const native = token.toLowerCase() === NATIVE_TOKEN;
  return ethers.hexlify(
    ethers.concat([
      new Uint8Array([viewTag]),
      native ? NATIVE_SELECTOR : ERC20_TRANSFER,
      token.toLowerCase(),
      ethers.toBeHex(amount, 32),
    ]),
  );
}

/** The canonical viewing key: exactly 32 bytes, in [1, n-1] (SPEC §2.4). */
function canonicalViewingKey(viewingPriv: string): Uint8Array {
  const bytes = ethers.getBytes(viewingPriv);
  const k = BigInt(viewingPriv);
  if (bytes.length !== 32 || k === 0n || k >= N) throw new Error("viewing key is not canonical");
  return bytes;
}

/** r = keccak256(viewingPriv(32) || address(P')(20) || utf8("xochi-restealth-v1")) mod n. */
function restealthEphemeral(viewingPriv: string, sourceAddress: string): bigint {
  return keccakScalar(
    ethers.concat([
      canonicalViewingKey(viewingPriv),
      ethers.getAddress(sourceAddress),
      ethers.toUtf8Bytes(RESTEALTH_TAG),
    ]),
  );
}

// --- stealth.json --------------------------------------------------------------------------

const KEY_SIGNATURES = [
  {
    name: "sig-a",
    signature:
      "0x1c8aef3c8b9f5f3d2a1e0b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a1b",
    ephemeral_priv: "0x4c0883a69102937d6231471b5dbb6204fe512961708279c2f6d0f0a4a3b6c1a1",
  },
  {
    name: "sig-b",
    signature:
      "0xa4b6c8d0e2f4a6b8c0d2e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f2a4b6c8d01c",
    ephemeral_priv: "0x1111111111111111111111111111111111111111111111111111111111111111",
  },
  {
    name: "sig-c-no-prefix",
    signature:
      "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f01b",
    ephemeral_priv: "0x7bffab5c9d3e2f10a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5",
  },
];

const keys = Object.fromEntries(KEY_SIGNATURES.map((k) => [k.name, deriveKeys(k.signature)]));
const keyOf = (name: string) => keys[name]!;

const stealthVectors = [
  ...KEY_SIGNATURES.map((k) => ({
    name: k.name,
    type: "derive_keys",
    signature: k.signature,
    ...keyOf(k.name),
  })),
  ...KEY_SIGNATURES.map((k) => {
    const g = generate(
      keyOf(k.name).spending_pub,
      keyOf(k.name).viewing_pub,
      scalar(k.ephemeral_priv),
    );
    return {
      name: `generate-${k.name}`,
      type: "generate",
      spending_pub: keyOf(k.name).spending_pub,
      viewing_pub: keyOf(k.name).viewing_pub,
      ephemeral_priv: k.ephemeral_priv,
      expected_stealth_address: g.stealth_address,
      expected_ephemeral_pub: g.ephemeral_pub,
      expected_view_tag: g.view_tag,
    };
  }),
];

const PUB33 = { type: "string", pattern: "^0x0[23][0-9a-f]{64}$" };
const stealthSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://xochi.fi/spec/conformance/stealth.schema.json",
  title: "@xochi/spec stealth.json (ERC-5564 key derivation and generation)",
  type: "object",
  required: ["description", "vectors"],
  properties: {
    description: STR,
    vectors: arr({
      oneOf: [
        obj({
          name: STR,
          type: { const: "derive_keys" },
          signature: { type: "string", pattern: "^(0x)?[0-9a-f]{130}$" },
          spending_priv: HEX32,
          spending_pub: PUB33,
          viewing_priv: HEX32,
          viewing_pub: PUB33,
        }),
        obj({
          name: STR,
          type: { const: "generate" },
          spending_pub: PUB33,
          viewing_pub: PUB33,
          ephemeral_priv: HEX32,
          expected_stealth_address: ADDR,
          expected_ephemeral_pub: PUB33,
          expected_view_tag: { type: "integer", minimum: 0, maximum: 255 },
        }),
      ],
    }),
  },
  additionalProperties: false,
};

// --- stealth-7702.json ---------------------------------------------------------------------

const RECIPIENT = keyOf("sig-a");
const OTHER = keyOf("sig-b");
const payout = generate(
  RECIPIENT.spending_pub,
  RECIPIENT.viewing_pub,
  scalar(KEY_SIGNATURES[0]!.ephemeral_priv),
);
const pPrime = receive(RECIPIENT.spending_priv, RECIPIENT.viewing_priv, payout.ephemeral_pub);
if (pPrime.stealth_address !== payout.stealth_address) throw new Error("p' does not control P'");

const metadataVectors = [
  { name: "usdc-base-1-dollar", view_tag: payout.view_tag, token: USDC[8453]!, amount: 1_000_000n },
  {
    name: "usdc-arbitrum-1-dollar",
    view_tag: payout.view_tag,
    token: USDC[42161]!,
    amount: 1_000_000n,
  },
  { name: "usdc-mainnet-max-amount", view_tag: 0, token: USDC[1]!, amount: (1n << 256n) - 1n },
  { name: "native-eth", view_tag: 255, token: NATIVE_TOKEN, amount: 10n ** 16n },
].map((v) => {
  const metadata = standardMetadata(v.view_tag, v.token, v.amount);
  if (ethers.dataLength(metadata) !== 57) throw new Error("metadata is not 57 bytes");
  return {
    name: v.name,
    view_tag: v.view_tag,
    selector: v.token === NATIVE_TOKEN ? NATIVE_SELECTOR : ERC20_TRANSFER,
    token: v.token,
    amount: v.amount.toString(),
    expected_metadata: metadata,
  };
});

// An announcement for OTHER whose view tag still passes RECIPIENT's filter: the smallest
// ephemeral scalar from 1 up with that property. Only the address comparison rejects it.
function viewTagCollision() {
  for (let e = 1n; ; e++) {
    const g = generate(OTHER.spending_pub, OTHER.viewing_pub, e);
    const mine = receive(RECIPIENT.spending_priv, RECIPIENT.viewing_priv, g.ephemeral_pub);
    if (mine.view_tag === g.view_tag) return { ephemeral_priv: hex32(e), g };
  }
}
const collision = viewTagCollision();
const otherPayout = generate(
  OTHER.spending_pub,
  OTHER.viewing_pub,
  scalar(KEY_SIGNATURES[1]!.ephemeral_priv),
);
/** Fixture: a legacy counterfactual SimpleAccount address (not computed here; an on-chain read). */
const LEGACY_COUNTERFACTUAL = "0x4cc29c4a0000000000000000000000000000c0de";

const matchCase = (
  name: string,
  note: string,
  announcement: { stealth_address: string; ephemeral_pub: string; view_tag: number },
  expected: { view_tag_match: boolean; address_match: boolean },
) => {
  const r = receive(RECIPIENT.spending_priv, RECIPIENT.viewing_priv, announcement.ephemeral_pub);
  const viewTagMatch = r.view_tag === announcement.view_tag;
  const addressMatch = viewTagMatch && r.stealth_address === announcement.stealth_address;
  if (viewTagMatch !== expected.view_tag_match || addressMatch !== expected.address_match) {
    throw new Error(`match case ${name} does not hold`);
  }
  return {
    name,
    note,
    announcement: {
      stealth_address: announcement.stealth_address,
      ephemeral_pub: announcement.ephemeral_pub,
      metadata: standardMetadata(announcement.view_tag, USDC[8453]!, 1_000_000n),
    },
    expected_view_tag_match: viewTagMatch,
    expected_stealth_address: viewTagMatch ? r.stealth_address : null,
    expected_stealth_priv: addressMatch ? r.stealth_priv : null,
    expected_address_match: addressMatch,
  };
};

const matchVectors = [
  matchCase(
    "eip7702-payout-matches",
    "address(P') equals the announced address: an eip7702 payout, claimable by p'.",
    payout,
    { view_tag_match: true, address_match: true },
  ),
  matchCase(
    "legacy-counterfactual-falls-through",
    "View tag passes but the announced address is not address(P'): try the legacy matcher, counterfactual(owner = address(P')) under the trusted factory (an on-chain read). The announced address is a fixture.",
    { ...payout, stealth_address: LEGACY_COUNTERFACTUAL },
    { view_tag_match: true, address_match: false },
  ),
  matchCase(
    "other-recipient-view-tag-miss",
    "Another recipient's payout: the view tag filter rejects it.",
    otherPayout,
    { view_tag_match: false, address_match: false },
  ),
  matchCase(
    "other-recipient-view-tag-collision",
    `Another recipient's payout (ephemeral ${collision.ephemeral_priv}) whose view tag collides: only the address comparison rejects it, and no legacy factory owner may be derived from it either.`,
    collision.g,
    { view_tag_match: true, address_match: false },
  ),
];

const restealthCase = (name: string, source: string, sourceSpelling: string) => {
  const r = restealthEphemeral(RECIPIENT.viewing_priv, sourceSpelling);
  const dest = generate(RECIPIENT.spending_pub, RECIPIENT.viewing_pub, r);
  const recovered = receive(RECIPIENT.spending_priv, RECIPIENT.viewing_priv, dest.ephemeral_pub);
  if (recovered.stealth_address !== dest.stealth_address) throw new Error("P'' not recoverable");
  return {
    name,
    viewing_priv: RECIPIENT.viewing_priv,
    spending_pub: RECIPIENT.spending_pub,
    viewing_pub: RECIPIENT.viewing_pub,
    spending_priv: RECIPIENT.spending_priv,
    source_stealth_address: sourceSpelling,
    expected_ephemeral_priv: hex32(r),
    expected_ephemeral_pub: dest.ephemeral_pub,
    expected_view_tag: dest.view_tag,
    expected_stealth_address: dest.stealth_address,
    expected_stealth_priv: recovered.stealth_priv,
    _source_lowercase: source,
  };
};
const restealthVectors = [
  restealthCase("restealth-from-payout", payout.stealth_address, payout.stealth_address),
  restealthCase(
    "restealth-checksummed-input",
    payout.stealth_address,
    ethers.getAddress(payout.stealth_address),
  ),
  restealthCase(
    "restealth-from-other-source",
    otherPayout.stealth_address,
    otherPayout.stealth_address,
  ),
].map(({ _source_lowercase, ...v }) => v);
if (
  restealthVectors[0]!.expected_stealth_address !== restealthVectors[1]!.expected_stealth_address
) {
  throw new Error("restealth depends on address spelling");
}

const authAccount = privateKeyToAccount(pPrime.stealth_priv as `0x${string}`);
async function authorizationCase(chainId: number, nonce: number) {
  const tuple = { chainId, address: SIMPLE_7702 as `0x${string}`, nonce };
  const signed = await authAccount.signAuthorization(tuple);
  const recovered = await recoverAuthorizationAddress({ authorization: signed });
  if (recovered.toLowerCase() !== pPrime.stealth_address) throw new Error("auth does not recover");
  return {
    name: `chain-${chainId}-nonce-${nonce}`,
    chain_id: chainId,
    address: SIMPLE_7702.toLowerCase(),
    nonce,
    expected_digest: hashAuthorization(tuple),
    expected_signer: pPrime.stealth_address,
    expected_r: signed.r,
    expected_s: signed.s,
    expected_y_parity: signed.yParity!,
  };
}
const authorizationVectors = [
  ...(await Promise.all(AUTH_CHAINS.map((c) => authorizationCase(c, 0)))),
  await authorizationCase(42161, 1),
];
const authorizationRefusals = [
  {
    name: "chain-id-zero",
    chain_id: 0,
    address: SIMPLE_7702.toLowerCase(),
    nonce: 0,
    reason: "chainId 0 authorizes the delegation on every chain at once; MUST NOT be signed",
  },
];

const stealth7702 = {
  description:
    "Stealth eip7702 payouts (SPEC §2.4, §2.5): 57-byte ERC-5564 scheme-1 metadata, address(P') matching, the restealth destination P'', and the EIP-7702 authorization digest per chain. Generated by conformance/generate-stealth.ts with @noble/curves, ethers keccak256 and viem; never edit by hand. TEST keys only.",
  recipient: "sig-a",
  constants: {
    simple_7702: SIMPLE_7702.toLowerCase(),
    restealth_tag: RESTEALTH_TAG,
    restealth_preimage: "viewing_priv(32) || address(P')(20) || utf8(restealth_tag)",
    metadata_layout: "view_tag(1) || selector(4) || token(20) || amount(32)",
    erc20_transfer_selector: ERC20_TRANSFER,
    native_selector: NATIVE_SELECTOR,
    native_token: NATIVE_TOKEN,
  },
  metadata: { vectors: metadataVectors },
  match: { vectors: matchVectors },
  restealth: { vectors: restealthVectors },
  authorization: {
    stealth_address: pPrime.stealth_address,
    stealth_priv: pPrime.stealth_priv,
    vectors: authorizationVectors,
    refusals: authorizationRefusals,
  },
};

const PUB = { type: "string", pattern: "^0x0[23][0-9a-f]{64}$" };
const stealth7702Schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://xochi.fi/spec/conformance/stealth-7702.schema.json",
  title: "@xochi/spec stealth-7702.json",
  type: "object",
  required: [
    "description",
    "recipient",
    "constants",
    "metadata",
    "match",
    "restealth",
    "authorization",
  ],
  properties: {
    description: STR,
    recipient: STR,
    constants: { type: "object" },
    metadata: obj({
      vectors: arr(
        obj({
          name: STR,
          view_tag: { type: "integer", minimum: 0, maximum: 255 },
          selector: { type: "string", pattern: "^0x[0-9a-f]{8}$" },
          token: ADDR,
          amount: UINT,
          expected_metadata: { type: "string", pattern: "^0x[0-9a-f]{114}$" },
        }),
      ),
    }),
    match: obj({
      vectors: arr(
        obj({
          name: STR,
          note: STR,
          announcement: obj({
            stealth_address: ADDR,
            ephemeral_pub: PUB,
            metadata: { type: "string", pattern: "^0x[0-9a-f]{114}$" },
          }),
          expected_view_tag_match: { type: "boolean" },
          expected_stealth_address: { oneOf: [ADDR, { type: "null" }] },
          expected_stealth_priv: { oneOf: [HEX32, { type: "null" }] },
          expected_address_match: { type: "boolean" },
        }),
      ),
    }),
    restealth: obj({
      vectors: arr(
        obj({
          name: STR,
          viewing_priv: HEX32,
          spending_pub: PUB,
          viewing_pub: PUB,
          spending_priv: HEX32,
          source_stealth_address: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
          expected_ephemeral_priv: HEX32,
          expected_ephemeral_pub: PUB,
          expected_view_tag: { type: "integer", minimum: 0, maximum: 255 },
          expected_stealth_address: ADDR,
          expected_stealth_priv: HEX32,
        }),
      ),
    }),
    authorization: obj({
      stealth_address: ADDR,
      stealth_priv: HEX32,
      vectors: arr(
        obj({
          name: STR,
          chain_id: { type: "integer", minimum: 1 },
          address: ADDR,
          nonce: { type: "integer", minimum: 0 },
          expected_digest: HEX32,
          expected_signer: ADDR,
          expected_r: HEX32,
          expected_s: HEX32,
          expected_y_parity: { enum: [0, 1] },
        }),
      ),
      refusals: arr(
        obj({
          name: STR,
          chain_id: { type: "integer" },
          address: ADDR,
          nonce: { type: "integer" },
          reason: STR,
        }),
      ),
    }),
  },
  additionalProperties: false,
};

// --- userop-eip7702.json (re-homed from Riddler) -------------------------------------------

// Riddler's throwaway owner key (never funded). Its address stands in for P'.
const OWNER_KEY = "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
const owner = privateKeyToAccount(OWNER_KEY);

const BASE_OP = {
  sender: owner.address,
  nonce: 0n,
  // execute(0x1111..., 0, transfer(0x2222..., 1000000)): shape only.
  callData:
    ("0xb61d27f6000000000000000000000000111111111111111111111111111111111111111100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000060" +
      "0000000000000000000000000000000000000000000000000000000000000044" +
      "a9059cbb0000000000000000000000002222222222222222222222222222222222222222" +
      "00000000000000000000000000000000000000000000000000000000000f4240" +
      "00000000000000000000000000000000000000000000000000000000") as `0x${string}`,
  callGasLimit: 0x30000n,
  verificationGasLimit: 0x30000n,
  preVerificationGas: 0x10000n,
  maxFeePerGas: 0x3b9aca00n,
  maxPriorityFeePerGas: 0x5f5e100n,
  paymaster: "0x3333333333333333333333333333333333333333" as `0x${string}`,
  paymasterVerificationGasLimit: 0x8000n,
  paymasterPostOpGasLimit: 0x1n,
  paymasterData: "0xdeadbeef" as `0x${string}`,
  signature: "0x" as `0x${string}`,
};

const q = (n: bigint) => "0x" + n.toString(16);

type CaseOpts = { authorize: boolean; factory?: string; factoryData?: string; nonce?: bigint };
async function userOpCase(name: string, chainId: number, opts: CaseOpts) {
  const op: Record<string, unknown> = { ...BASE_OP, nonce: opts.nonce ?? 0n };
  if (opts.factory) op.factory = opts.factory;
  if (opts.factoryData) op.factoryData = opts.factoryData;

  let authCase: Record<string, unknown> | null = null;
  if (opts.authorize) {
    const tuple = { chainId, address: SIMPLE_7702 as `0x${string}`, nonce: 0 };
    const authorization = await owner.signAuthorization(tuple);
    const recovered = await recoverAuthorizationAddress({ authorization });
    if (recovered.toLowerCase() !== owner.address.toLowerCase())
      throw new Error("auth does not recover");
    authCase = {
      wire: formatUserOperationRequest({ authorization } as never).eip7702Auth,
      chainId,
      address: SIMPLE_7702,
      nonce: 0,
      digest: hashAuthorization(tuple),
      r: authorization.r,
      s: authorization.s,
      yParity: authorization.yParity,
    };
    op.authorization = authorization;
  }

  const userOpHash = getUserOperationHash({
    chainId,
    entryPointAddress: entryPoint08Address,
    entryPointVersion: "0.8",
    userOperation: op as never,
  });
  const signature = await owner.sign({ hash: userOpHash });

  const userOperation: Record<string, unknown> = {
    sender: op.sender,
    nonce: q(op.nonce as bigint),
    factory: op.factory ?? null,
    factoryData: op.factoryData ?? "0x",
    callData: BASE_OP.callData,
    callGasLimit: q(BASE_OP.callGasLimit),
    verificationGasLimit: q(BASE_OP.verificationGasLimit),
    preVerificationGas: q(BASE_OP.preVerificationGas),
    maxFeePerGas: q(BASE_OP.maxFeePerGas),
    maxPriorityFeePerGas: q(BASE_OP.maxPriorityFeePerGas),
    paymaster: BASE_OP.paymaster,
    paymasterVerificationGasLimit: q(BASE_OP.paymasterVerificationGasLimit),
    paymasterPostOpGasLimit: q(BASE_OP.paymasterPostOpGasLimit),
    paymasterData: BASE_OP.paymasterData,
    signature: "0x",
  };
  // Unsigned tuple: the hash reads only its address, so this is what the server holds
  // between prepare and submit.
  if (opts.authorize) {
    userOperation.eip7702Auth = { address: SIMPLE_7702, chainId: q(BigInt(chainId)), nonce: "0x0" };
  }

  return { name, chainId, userOperation, authorization: authCase, userOpHash, signature };
}

const userOpCases = [
  await userOpCase("fresh P' with authorization (marker initCode), Base Sepolia", 84532, {
    authorize: true,
    factory: EIP7702_MARKER,
  }),
  await userOpCase("fresh P' with authorization (short 0x7702 factory), Base Sepolia", 84532, {
    authorize: true,
    factory: "0x7702",
  }),
  await userOpCase("fresh P' with authorization, Ethereum", 1, {
    authorize: true,
    factory: EIP7702_MARKER,
  }),
  await userOpCase("fresh P' with authorization and factoryData, Base", 8453, {
    authorize: true,
    factory: EIP7702_MARKER,
    factoryData: "0xabcdef",
  }),
  await userOpCase("marker with no authorization hashes the bare marker, Base", 8453, {
    authorize: false,
    factory: EIP7702_MARKER,
  }),
  await userOpCase("already-delegated P' (no initCode), Base", 8453, {
    authorize: false,
    nonce: 1n,
  }),
  await userOpCase("fresh P' with authorization, Arbitrum One", 42161, {
    authorize: true,
    factory: EIP7702_MARKER,
  }),
  await userOpCase("already-delegated P' (no initCode), Arbitrum One", 42161, {
    authorize: false,
    nonce: 1n,
  }),
];

const userOpSet = {
  description:
    "EntryPoint v0.8 userOpHash for EIP-7702 senders, generated by viem getUserOperationHash (SPEC §2.5). Re-homed from Riddler test/support/vectors/erc4337_v08_eip7702_multichain.json: the first six cases are byte-identical to it. Regenerate with conformance/generate-stealth.ts; never edit by hand. TEST key only.",
  generator:
    "viem getUserOperationHash (entryPointVersion 0.8), hashAuthorization, signAuthorization",
  entryPoint: entryPoint08Address,
  delegate: SIMPLE_7702,
  owner: owner.address,
  ownerPrivateKey: OWNER_KEY,
  cases: userOpCases,
};

const HEXQ = { type: "string", pattern: "^0x(0|[1-9a-f][0-9a-f]*)$" };
const ANYADDR = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" };
const HEXB = { type: "string", pattern: "^0x([0-9a-f]{2})*$" };
const userOpSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://xochi.fi/spec/conformance/userop-eip7702.schema.json",
  title: "@xochi/spec userop-eip7702.json",
  type: "object",
  required: [
    "description",
    "generator",
    "entryPoint",
    "delegate",
    "owner",
    "ownerPrivateKey",
    "cases",
  ],
  properties: {
    description: STR,
    generator: STR,
    entryPoint: ANYADDR,
    delegate: ANYADDR,
    owner: ANYADDR,
    ownerPrivateKey: HEX32,
    cases: arr(
      obj({
        name: STR,
        chainId: { type: "integer", minimum: 1 },
        userOperation: obj(
          {
            sender: ANYADDR,
            nonce: HEXQ,
            factory: { oneOf: [{ type: "string", pattern: "^0x[0-9a-f]+$" }, { type: "null" }] },
            factoryData: HEXB,
            callData: HEXB,
            callGasLimit: HEXQ,
            verificationGasLimit: HEXQ,
            preVerificationGas: HEXQ,
            maxFeePerGas: HEXQ,
            maxPriorityFeePerGas: HEXQ,
            paymaster: { oneOf: [ANYADDR, { type: "null" }] },
            paymasterVerificationGasLimit: HEXQ,
            paymasterPostOpGasLimit: HEXQ,
            paymasterData: HEXB,
            signature: HEXB,
            eip7702Auth: obj({ address: ANYADDR, chainId: HEXQ, nonce: HEXQ }),
          },
          ["eip7702Auth"],
        ),
        authorization: {
          oneOf: [
            { type: "null" },
            obj({
              wire: { type: "object" },
              chainId: { type: "integer", minimum: 1 },
              address: ANYADDR,
              nonce: { type: "integer", minimum: 0 },
              digest: HEX32,
              r: HEX32,
              s: HEX32,
              yParity: { enum: [0, 1] },
            }),
          ],
        },
        userOpHash: HEX32,
        signature: SIG_ECDSA,
      }),
    ),
  },
  additionalProperties: false,
};

writeVectors(
  "stealth.json",
  {
    description:
      "ERC-5564 stealth key derivation (derive_keys) and generation (generate), SPEC §2.4. The vectors are @xochi/signer's stealth_vectors.json since 6da48e4b, recomputed by conformance/generate-stealth.ts with @noble/curves and ethers keccak256; never edit by hand. TEST signatures only.",
    vectors: stealthVectors,
  },
  { schema: stealthSchema },
);
writeVectors("stealth-7702.json", stealth7702, {
  schema: stealth7702Schema,
  summary: `wrote stealth-7702 (${metadataVectors.length} metadata, ${matchVectors.length} match, ${restealthVectors.length} restealth, ${authorizationVectors.length} authorization)`,
});
writeVectors("userop-eip7702.json", userOpSet, {
  schema: userOpSchema,
  summary: `wrote ${userOpCases.length} userop-eip7702 cases`,
});
