/**
 * Stealth cash-out through Peer (`peer_offramp`, Riddler cash-out API v1).
 *
 * The Riddler-generated fixtures (`@xochi/spec` `conformance/peer-offramp-v1.json` and
 * `peer-offramp-permit2-v1.json`, vendored byte-for-byte) are the side this repo cannot edit:
 * digests, signatures and every listed negative case are held to them. The end-to-end cases
 * build a consistent prepare response from public test keys to drive each refusal alone.
 */

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { ethers } from "ethers";
import {
  EIP7702_FACTORY_MARKER,
  ENTRYPOINT_V08_ADDRESS,
  ORIGIN_PULL_V2_SELECTOR,
  ORIGIN_PULL_V2_TYPES,
  PEER_OFFRAMP_TYPES,
  PERMIT2_ADDRESS,
  SIMPLE_ACCOUNT_EXECUTE_SELECTOR,
  computeEip7702AuthorizationHash,
  computePayeeSetupHash,
  MAX_CASHOUT_FEE_BPS,
  computeRefundMetaAddressHash,
  computeUserOpHash,
  encodeOriginPullV2Call,
  encodeRefundMetaAddress,
  prepareCashoutTypedData,
  signCashoutCancel,
  signCashoutDigest,
  signPrepareCashout,
  signVerifiedCashout,
  verifyCashoutApprove,
  verifyCashoutAuthorization,
  verifyCashoutChallenge,
  verifyCashoutQuote,
  verifyOriginPullV2,
  verifyPreparedCashout,
  type CashoutAccount,
  type CashoutExpectation,
  type CashoutQuote,
  type CashoutTypedData,
  type PeerOfframpPin,
  type PreparedCashout,
  type PreparedCashoutApprove,
  type UserOperationV08,
} from "@xochi/signer";

type Signed = { typed_data: CashoutTypedData; digest: string; signature: string; signer: string };
type Negative = {
  name: string;
  input: "quote" | "execute" | "cancel";
  signature_from?: "quote" | "execute" | "cancel";
  replace?: Record<string, unknown>;
  now?: string;
};
const fixture = JSON.parse(
  readFileSync(new URL("../../spec/conformance/peer-offramp-v1.json", import.meta.url), "utf8"),
) as {
  now: string;
  refund_meta_address: string;
  payee_setup: { account: string };
  quote: Signed;
  execute: Signed;
  cancel: Signed;
  negative: Negative[];
};
const permitFixture = JSON.parse(
  readFileSync(
    new URL("../../spec/conformance/peer-offramp-permit2-v1.json", import.meta.url),
    "utf8",
  ),
) as Signed & { selector: string; calldata: string };

// Public test keys 1, 2 and 3 (secp256k1 scalars 1, 2, 3). NEVER fund these.
const KEY_P = "0x" + "00".repeat(31) + "01";
const KEY_QUOTE = "0x" + "00".repeat(31) + "02";
const NOW = Number(fixture.now);
const ORIGIN = 8453;
const q0 = fixture.quote.typed_data.message as Record<string, string>;
const P = new ethers.Wallet(KEY_P).address;
const DELEGATE = "0x" + "77".repeat(20);

const FIXTURE_PIN: PeerOfframpPin = {
  salt: fixture.quote.typed_data.domain.salt as string,
  quoteSigners: [fixture.quote.signer],
  permit2: q0.permit2!,
  makers: [q0.maker!],
  spenders: { [ORIGIN]: [q0.spender!] },
  originRecipients: { [ORIGIN]: [q0.originRecipient!] },
  originTokens: { [ORIGIN]: q0.originToken! },
  destinationToken: q0.destinationToken!,
};

const FIXTURE_EXPECTED: CashoutExpectation = {
  originChainId: ORIGIN,
  stealthAddress: q0.stealthAddress!,
  signerAddress: P,
  originAmount: q0.originAmount!,
  rail: q0.rail!,
  currency: q0.currency!,
  minRate: q0.minRate!,
  refundMetaAddress: fixture.refund_meta_address,
  payeeAccount: fixture.payee_setup.account,
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function withReplace(typed: CashoutTypedData, replace: Record<string, unknown>) {
  const out = clone(typed) as unknown as Record<string, Record<string, unknown>>;
  for (const [path, value] of Object.entries(replace)) {
    const [head, key] = path.split(".") as [string, string];
    out[head]![key] = value;
  }
  return out as unknown as CashoutTypedData;
}

describe("Riddler fixture v1: quote, execute and cancel", () => {
  it("the refund commitment is keccak256 of the 66-byte meta-address", () => {
    expect(computeRefundMetaAddressHash(fixture.refund_meta_address)).toBe(
      q0.refundMetaAddressHash,
    );
  });

  it("the quote rehashes, recovers to the quote signer and holds to the request", () => {
    const result = verifyCashoutQuote({
      quote: fixture.quote.typed_data,
      quoteHash: fixture.quote.digest,
      quoteSignature: fixture.quote.signature,
      pin: FIXTURE_PIN,
      expected: FIXTURE_EXPECTED,
      nowSec: NOW,
    });
    expect(result).toMatchObject({ ok: true, value: { quoteHash: fixture.quote.digest } });
    expect(new ethers.Wallet(KEY_QUOTE).address).toBe(fixture.quote.signer);
  });

  for (const kind of ["execute", "cancel"] as const) {
    const primary = kind === "execute" ? "ExecuteCashout" : "CancelCashout";
    it(`${kind}: digest, deterministic signature and recovery to P'`, () => {
      const artifact = fixture[kind];
      const checked = verifyCashoutChallenge(primary, artifact.typed_data, {
        pin: FIXTURE_PIN,
        originChainId: ORIGIN,
        quote: { orderId: q0.orderId!.toLowerCase(), expiresAt: BigInt(q0.expiresAt!) },
        quoteHash: fixture.quote.digest,
        permitDigest: (fixture.execute.typed_data.message as Record<string, string>).permitDigest,
        nowSec: NOW,
      });
      expect(checked).toMatchObject({ ok: true, value: { digest: artifact.digest } });
      expect(signCashoutDigest(artifact.digest, KEY_P)).toBe(artifact.signature);
      expect(artifact.signer).toBe(P);
      expect(
        verifyCashoutAuthorization(primary, artifact.typed_data, artifact.signature, {
          pin: FIXTURE_PIN,
          originChainId: ORIGIN,
          expectedSigner: P,
          nowSec: NOW,
        }),
      ).toEqual({ ok: true, value: { digest: artifact.digest } });
    });
  }

  it("covers every negative case the fixture lists", () => {
    expect(fixture.negative.length).toBe(15);
  });

  it.each(fixture.negative.map((n) => [n.name, n] as const))("refuses: %s", (_name, n) => {
    const base = fixture[n.input];
    const typed = n.replace ? withReplace(base.typed_data, n.replace) : base.typed_data;
    const signature = fixture[n.signature_from ?? n.input].signature;
    const nowSec = Number(n.now ?? fixture.now);
    if (n.input === "quote") {
      // Rehashed honestly, and with the request matching the changed term, so only the quote
      // signature can refuse it.
      const m = typed.message as Record<string, string>;
      const quoteHash = ethers.TypedDataEncoder.hash(
        typed.domain,
        { CashoutQuote: PEER_OFFRAMP_TYPES.CashoutQuote.map((f) => ({ ...f })) },
        m,
      );
      const result = verifyCashoutQuote({
        quote: typed,
        quoteHash,
        quoteSignature: signature,
        pin: FIXTURE_PIN,
        expected: {
          ...FIXTURE_EXPECTED,
          rail: m.rail!,
          currency: m.currency!,
          minRate: m.minRate!,
        },
        nowSec,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/pinned signer/);
      return;
    }
    const primary = n.input === "execute" ? "ExecuteCashout" : "CancelCashout";
    const result = verifyCashoutAuthorization(primary, typed, signature, {
      pin: FIXTURE_PIN,
      originChainId: ORIGIN,
      expectedSigner: P,
      nowSec,
    });
    expect(result.ok).toBe(false);
  });

  it("refuses a quote whose served hash is not its own", () => {
    const result = verifyCashoutQuote({
      quote: fixture.quote.typed_data,
      quoteHash: fixture.execute.digest,
      quoteSignature: fixture.quote.signature,
      pin: FIXTURE_PIN,
      expected: FIXTURE_EXPECTED,
      nowSec: NOW,
    });
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/quote_hash/) });
  });

  it("hashes under the pinned types, never served ones", () => {
    const typed = clone(fixture.execute.typed_data);
    (typed.types as Record<string, unknown>).ExecuteCashout = [
      ...PEER_OFFRAMP_TYPES.ExecuteCashout,
      { name: "extra", type: "uint256" },
    ];
    expect(
      verifyCashoutAuthorization("ExecuteCashout", typed, fixture.execute.signature, {
        pin: FIXTURE_PIN,
        originChainId: ORIGIN,
        expectedSigner: P,
        nowSec: NOW,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/pinned/) });
  });
});

// The Permit2 fixture's quote: the v1 quote with the canonical Permit2, owned by its signer.
const PERMIT_OWNER = permitFixture.signer;
function permitQuote(): CashoutQuote {
  const m = q0;
  return {
    quoteId: m.quoteId!.toLowerCase(),
    orderId: m.orderId!.toLowerCase(),
    stealthAddress: PERMIT_OWNER.toLowerCase(),
    originToken: m.originToken!.toLowerCase(),
    originAmount: BigInt(m.originAmount!),
    permit2: PERMIT2_ADDRESS.toLowerCase(),
    spender: m.spender!.toLowerCase(),
    originRecipient: m.originRecipient!.toLowerCase(),
    permitNonce: BigInt(m.permitNonce!),
    destinationChainId: 8453n,
    destinationToken: m.destinationToken!.toLowerCase(),
    maker: m.maker!.toLowerCase(),
    baseAmount: BigInt(m.baseAmount!),
    fee: BigInt(m.fee!),
    remainder: BigInt(m.remainder!),
    buckets: (m.buckets as unknown as string[]).map(BigInt),
    payeeHash: m.payeeHash!,
    payeeSetupHash: m.payeeSetupHash!,
    rail: m.rail!,
    currency: m.currency!,
    minRate: BigInt(m.minRate!),
    refundMetaAddressHash: m.refundMetaAddressHash!,
    expiresAt: BigInt(m.expiresAt!),
  };
}

function pullPlan(quote: CashoutQuote, deadline: string) {
  return {
    chain_id: String(ORIGIN),
    owner: quote.stealthAddress,
    permit2: quote.permit2,
    spender: quote.spender,
    token: quote.originToken,
    amount: String(quote.originAmount),
    nonce: String(quote.permitNonce),
    deadline,
    selector: ORIGIN_PULL_V2_SELECTOR,
    witness: { order_id: quote.orderId, recipient: quote.originRecipient },
  };
}

describe("Riddler fixture v1: Permit2 OriginPullWitnessV2 pull", () => {
  const quote = permitQuote();
  const typed = permitFixture.typed_data;
  const deadline = (typed.message as { deadline: string }).deadline;
  const pull = () => ({ typed_data: clone(typed), pull_plan: pullPlan(quote, deadline) });

  it("reproduces the digest, the signature and the pullV2 calldata", () => {
    const result = verifyOriginPullV2(pull(), { quote, originChainId: ORIGIN, nowSec: NOW });
    expect(result).toMatchObject({ ok: true, value: { permitDigest: permitFixture.digest } });
    expect(ethers.recoverAddress(permitFixture.digest, permitFixture.signature)).toBe(
      permitFixture.signer,
    );
    expect(
      encodeOriginPullV2Call(quote, {
        owner: PERMIT_OWNER,
        deadline: BigInt(deadline),
        signature: permitFixture.signature,
      }),
    ).toBe(permitFixture.calldata);
  });

  it("an untrusted caller can neither redirect the pull nor change its amount", () => {
    for (const change of [
      {
        witness: {
          ...(typed.message as { witness: object }).witness,
          recipient: "0x" + "99".repeat(20),
        },
      },
      { permitted: { token: quote.originToken, amount: "76000001" } },
    ]) {
      const p = pull();
      Object.assign(p.typed_data.message, change);
      // Served to this client: refused against the quote.
      expect(verifyOriginPullV2(p, { quote, originChainId: ORIGIN, nowSec: NOW }).ok).toBe(false);
      // Replayed against Permit2: the signature does not authorize the changed message.
      const digest = ethers.TypedDataEncoder.hash(
        { name: "Permit2", chainId: ORIGIN, verifyingContract: PERMIT2_ADDRESS },
        Object.fromEntries(
          Object.entries(ORIGIN_PULL_V2_TYPES).map(([k, v]) => [k, v.map((f) => ({ ...f }))]),
        ),
        p.typed_data.message,
      );
      expect(ethers.recoverAddress(digest, permitFixture.signature)).not.toBe(PERMIT_OWNER);
    }
  });

  it.each([
    [
      "the plan's recipient",
      (p: ReturnType<typeof pull>) => (p.pull_plan.witness.recipient = "0x" + "98".repeat(20)),
    ],
    ["the plan's amount", (p: ReturnType<typeof pull>) => (p.pull_plan.amount = "1")],
    ["the plan's owner", (p: ReturnType<typeof pull>) => (p.pull_plan.owner = P)],
    ["the plan's selector", (p: ReturnType<typeof pull>) => (p.pull_plan.selector = "0x12345678")],
    [
      "the Permit2 contract",
      (p: ReturnType<typeof pull>) =>
        (p.typed_data.domain.verifyingContract = "0x" + "34".repeat(20)),
    ],
    ["the chain", (p: ReturnType<typeof pull>) => (p.typed_data.domain.chainId = "1")],
    [
      "the spender",
      (p: ReturnType<typeof pull>) =>
        ((p.typed_data.message as { spender: string }).spender = "0x" + "36".repeat(20)),
    ],
    [
      "the order",
      (p: ReturnType<typeof pull>) => (p.pull_plan.witness.order_id = "0x" + "23".repeat(32)),
    ],
    [
      "a deadline past the quote",
      (p: ReturnType<typeof pull>) => {
        (p.typed_data.message as { deadline: string }).deadline = "1796054401";
        p.pull_plan.deadline = "1796054401";
      },
    ],
    [
      "the witness type",
      (p: ReturnType<typeof pull>) =>
        ((p.typed_data.types as Record<string, unknown>).OriginPullWitnessV2 = [
          { name: "orderId", type: "bytes32" },
        ]),
    ],
  ])("refuses a change to %s", (_name, mutate) => {
    const p = pull();
    mutate(p);
    expect(verifyOriginPullV2(p, { quote, originChainId: ORIGIN, nowSec: NOW }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// End to end: a consistent prepare response from public test keys
// ---------------------------------------------------------------------------

const PIN: PeerOfframpPin = { ...FIXTURE_PIN, permit2: PERMIT2_ADDRESS };
const EXPECTED: CashoutExpectation = { ...FIXTURE_EXPECTED, stealthAddress: P, signerAddress: P };
const ACCOUNT_7702: CashoutAccount = { kind: "eip7702", trustedDelegates: [DELEGATE] };

const domain = (chainId = ORIGIN) => ({
  name: "Xochi Peer Offramp",
  version: "1",
  chainId: String(chainId),
  salt: PIN.salt,
});
const typesOf = (name: keyof typeof PEER_OFFRAMP_TYPES) => ({
  EIP712Domain: [
    { name: "name", type: "string" },
    { name: "version", type: "string" },
    { name: "chainId", type: "uint256" },
    { name: "salt", type: "bytes32" },
  ],
  [name]: PEER_OFFRAMP_TYPES[name].map((f) => ({ ...f })),
});
const hashOf = (name: keyof typeof PEER_OFFRAMP_TYPES, message: Record<string, unknown>) =>
  ethers.TypedDataEncoder.hash(
    { ...domain(), chainId: ORIGIN },
    { [name]: PEER_OFFRAMP_TYPES[name].map((f) => ({ ...f })) },
    message,
  ).toLowerCase();

function approveCall(token: string, spender: string, amount: bigint): string {
  const inner = ethers.concat([
    "0x095ea7b3",
    ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [spender, amount]),
  ]);
  return ethers.concat([
    SIMPLE_ACCOUNT_EXECUTE_SELECTOR,
    ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256", "bytes"], [token, 0n, inner]),
  ]);
}

function approveOp(overrides: Partial<UserOperationV08> = {}): UserOperationV08 {
  return {
    sender: P,
    nonce: "0x0",
    factory: EIP7702_FACTORY_MARKER,
    factoryData: "0x",
    eip7702Auth: { address: DELEGATE, chainId: "0x2105", nonce: "0x0" },
    callData: approveCall(q0.originToken!, PERMIT2_ADDRESS, BigInt(q0.originAmount!)),
    callGasLimit: "0x10000",
    verificationGasLimit: "0x10000",
    preVerificationGas: "0x10000",
    maxFeePerGas: "0x1",
    maxPriorityFeePerGas: "0x1",
    paymaster: "0x" + "88".repeat(20),
    paymasterVerificationGasLimit: "0x10000",
    paymasterPostOpGasLimit: "0x10000",
    paymasterData: "0x",
    ...overrides,
  };
}

function servedApprove(op: UserOperationV08 = approveOp()): PreparedCashoutApprove {
  const auth = op.eip7702Auth as { address: string; chainId: string; nonce: string } | undefined;
  return {
    kind: "eip7702",
    action: "approve_permit2",
    userOperation: op,
    userOpHash: computeUserOpHash(op, ENTRYPOINT_V08_ADDRESS, ORIGIN),
    entryPoint: ENTRYPOINT_V08_ADDRESS,
    chainId: ORIGIN,
    ...(auth
      ? {
          authorization: {
            chainId: String(ORIGIN),
            address: auth.address,
            nonce: "0",
            digest: computeEip7702AuthorizationHash({
              chainId: ORIGIN,
              address: auth.address,
              nonce: 0,
            }),
          },
        }
      : {}),
  };
}

function prepared(mutateQuote: (m: Record<string, unknown>) => void = () => {}): PreparedCashout {
  const message: Record<string, unknown> = {
    ...clone(q0),
    permit2: PERMIT2_ADDRESS,
    stealthAddress: P,
  };
  mutateQuote(message);
  const quoteHash = hashOf("CashoutQuote", message);
  const quote = {
    domain: domain(),
    types: typesOf("CashoutQuote"),
    primaryType: "CashoutQuote",
    message,
  };
  const permitMessage = {
    permitted: { token: message.originToken, amount: message.originAmount },
    spender: message.spender,
    nonce: message.permitNonce,
    deadline: message.expiresAt,
    witness: { orderId: message.orderId, recipient: message.originRecipient },
  };
  const permitDigest = ethers.TypedDataEncoder.hash(
    { name: "Permit2", chainId: ORIGIN, verifyingContract: PERMIT2_ADDRESS },
    Object.fromEntries(
      Object.entries(ORIGIN_PULL_V2_TYPES).map(([k, v]) => [k, v.map((f) => ({ ...f }))]),
    ),
    permitMessage,
  );
  const executeMessage = {
    orderId: message.orderId,
    quoteHash,
    permitDigest,
    expiresAt: message.expiresAt,
  };
  const cancelMessage = { orderId: message.orderId, quoteHash, expiresAt: message.expiresAt };
  return {
    settlement_type: "peer_offramp",
    quote_id: message.quoteId as string,
    order_id: message.orderId as string,
    quote,
    quote_hash: quoteHash,
    quote_signature: signCashoutDigest(quoteHash, KEY_QUOTE),
    approve: servedApprove(),
    permit2: {
      typed_data: { ...clone(permitFixture.typed_data), message: permitMessage },
      pull_plan: {
        chain_id: String(ORIGIN),
        owner: P,
        permit2: PERMIT2_ADDRESS,
        spender: message.spender as string,
        token: message.originToken as string,
        amount: message.originAmount as string,
        nonce: message.permitNonce as string,
        deadline: message.expiresAt as string,
        selector: ORIGIN_PULL_V2_SELECTOR,
        witness: {
          order_id: message.orderId as string,
          recipient: message.originRecipient as string,
        },
      },
    },
    execute_challenge: {
      domain: domain(),
      types: typesOf("ExecuteCashout"),
      primaryType: "ExecuteCashout",
      message: executeMessage,
    },
    cancel_challenge: {
      domain: domain(),
      types: typesOf("CancelCashout"),
      primaryType: "CancelCashout",
      message: cancelMessage,
    },
  };
}

const verify = (
  p: PreparedCashout,
  expected: Partial<CashoutExpectation> = {},
  account = ACCOUNT_7702,
) =>
  verifyPreparedCashout(p, {
    pin: PIN,
    expected: { ...EXPECTED, ...expected },
    account,
    nowSec: NOW,
  });

describe("verifyPreparedCashout and signVerifiedCashout", () => {
  it("verifies a consistent response and signs it only with P'", () => {
    const result = verify(prepared());
    if (!result.ok) throw new Error(result.reason);
    const v = result.value;
    expect(v.approve?.authorizationDigest).toBe(
      computeEip7702AuthorizationHash({
        chainId: ORIGIN,
        address: DELEGATE,
        nonce: 0,
      }).toLowerCase(),
    );
    const signed = signVerifiedCashout(v, KEY_P, NOW);
    for (const [digest, sig] of [
      [v.executeDigest, signed.executeSignature],
      [v.permitDigest, signed.permit2Signature],
      [v.approve!.userOpHash, signed.approve!.signature],
      [v.approve!.authorizationDigest!, signed.approve!.authorization_signature!],
    ] as const) {
      expect(ethers.recoverAddress(digest, sig)).toBe(P);
    }
    expect(signed.approve!.user_op_hash).toBe(v.approve!.userOpHash);
    expect(() => signVerifiedCashout(v, KEY_QUOTE, NOW)).toThrow(/not the Stealth key/);
    // A review screen left open: nothing is signed after expiry.
    expect(() => signVerifiedCashout(v, KEY_P, NOW + 301)).toThrow(/expired/);
    const cancel = signCashoutCancel(v.cancelDigest, v.signerAddress, KEY_P);
    expect(ethers.recoverAddress(v.cancelDigest, cancel)).toBe(P);
    expect(() => signCashoutCancel(v.cancelDigest, v.signerAddress, KEY_QUOTE)).toThrow();
  });

  it("accepts an already-approved account (approve: null) and signs no op", () => {
    const p = prepared();
    p.approve = null;
    const result = verify(p);
    expect(result.ok && result.value.approve).toBe(null);
    if (result.ok) expect(signVerifiedCashout(result.value, KEY_P, NOW).approve).toBe(null);
  });

  it.each([
    [
      "a refund to another meta-address (never the wallet's)",
      {},
      (m: Record<string, unknown>) =>
        (m.refundMetaAddressHash = computeRefundMetaAddressHash(
          encodeRefundMetaAddress("0x02" + "11".repeat(32), "0x03" + "22".repeat(32)),
        )),
    ],
    ["another rail", { rail: "other-rail" }, () => {}],
    ["another currency", { currency: "EUR" }, () => {}],
    ["another rate floor", { minRate: "98000000" }, () => {}],
    ["another amount", { originAmount: "75000000" }, () => {}],
    [
      "another source account",
      { stealthAddress: "0x" + "12".repeat(20), signerAddress: "0x" + "12".repeat(20) },
      () => {},
    ],
    [
      "buckets that do not sum to the deposit",
      {},
      (m: Record<string, unknown>) => (m.buckets = ["25000000", "51000000"]),
    ],
    [
      "buckets out of order",
      {},
      (m: Record<string, unknown>) => (m.buckets = ["50000000", "25000000"]),
    ],
    [
      "no buckets",
      {},
      (m: Record<string, unknown>) => {
        m.buckets = [];
        m.fee = "750000";
      },
    ],
    ["an unpinned maker", {}, (m: Record<string, unknown>) => (m.maker = "0x" + "44".repeat(20))],
    [
      "an unpinned spender",
      {},
      (m: Record<string, unknown>) => (m.spender = "0x" + "36".repeat(20)),
    ],
    ["a deposit off Base", {}, (m: Record<string, unknown>) => (m.destinationChainId = "1")],
    [
      "a quote living too long",
      {},
      (m: Record<string, unknown>) => (m.expiresAt = String(NOW + 7200)),
    ],
  ])("refuses %s", (_name, expected, mutate) => {
    expect(verify(prepared(mutate), expected).ok).toBe(false);
  });

  describe("quote bounds", () => {
    it("pins the ceiling at 500 bps", () => expect(MAX_CASHOUT_FEE_BPS).toBe(500));
    // originAmount 76_000_000: 5% is 3_800_000.
    const terms =
      (fee: bigint, buckets: bigint[], remainder = 0n) =>
      (m: Record<string, unknown>) => {
        m.fee = String(fee);
        m.remainder = String(remainder);
        m.buckets = buckets.map(String);
        m.baseAmount = String(fee + remainder + buckets.reduce((a, b) => a + b, 0n));
      };

    it("accepts a fee at exactly the 5% ceiling", () => {
      expect(verify(prepared(terms(3_800_000n, [72_200_000n]))).ok).toBe(true);
    });

    it.each([
      ["a fee over 5% of the amount", terms(3_800_001n, [72_199_999n]), /5%/],
      ["a fee taking most of the payout", terms(70_000_000n, [6_000_000n]), /5%/],
      ["a fee above the amount", terms(80_000_000n, [1n]), /more than the amount pulled/],
      ["a base deposit above the amount", terms(750_000n, [76_000_000n]), /baseAmount is more/],
    ])("refuses %s", (_name, mutate, reason) => {
      expect(verify(prepared(mutate))).toMatchObject({
        ok: false,
        reason: expect.stringMatching(reason),
      });
    });
  });

  it("refuses a quote signed by an unpinned key", () => {
    const p = prepared();
    p.quote_signature = signCashoutDigest(p.quote_hash, KEY_P);
    expect(verify(p)).toMatchObject({ ok: false, reason: expect.stringMatching(/pinned signer/) });
  });

  it("refuses another settlement type and mismatched IDs", () => {
    expect(verify({ ...prepared(), settlement_type: "public" }).ok).toBe(false);
    expect(verify({ ...prepared(), order_id: "0x" + "23".repeat(32) }).ok).toBe(false);
  });

  it("refuses an execute challenge for another Permit2 pull", () => {
    const p = prepared();
    p.execute_challenge.message.permitDigest = "0x" + "67".repeat(32);
    expect(verify(p).ok).toBe(false);
  });

  it("refuses an execute challenge outliving the quote", () => {
    const p = prepared();
    p.execute_challenge.message.expiresAt = String(NOW + 1000);
    expect(verify(p)).toMatchObject({ ok: false, reason: expect.stringMatching(/outlives/) });
  });

  it("allows a full 900 s quote from a server whose clock runs ahead (skew)", () => {
    const at = (expiresAt: number) =>
      prepared((m) => {
        m.expiresAt = String(expiresAt);
      });
    const p = at(NOW + 900 + 60);
    // execute/cancel/permit must not outlive the quote; keep them at the old expiry.
    expect(verify(p).ok).toBe(true);
    expect(verify(at(NOW + 900 + 121)).ok).toBe(false);
  });

  it("caps a renewed cancel challenge at one quote lifetime plus skew from now", () => {
    const p = prepared();
    p.cancel_challenge.message.expiresAt = String(NOW + 900 + 121);
    expect(verify(p)).toMatchObject({ ok: false, reason: expect.stringMatching(/longer/) });
  });

  it("keeps the maker and origin recipient pins apart", () => {
    const maker = "0x" + "4e".repeat(20);
    const pin = { ...PIN, makers: [maker] };
    const run = (m: (q: Record<string, unknown>) => void) =>
      verifyPreparedCashout(prepared(m), {
        pin,
        expected: EXPECTED,
        account: ACCOUNT_7702,
        nowSec: NOW,
      });
    // The quote's maker (0x4343..) is now only an origin recipient pin: refused.
    expect(run(() => {}).ok).toBe(false);
  });

  it("accepts a renewed cancel challenge that outlives the quote", () => {
    const p = prepared();
    p.cancel_challenge.message.expiresAt = String(NOW + 1000);
    expect(verify(p).ok).toBe(true);
  });

  it("refuses a quote for another payout account, by its payee setup commitment", () => {
    expect(verify(prepared(), { payeeAccount: "someone-else" })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/another account/),
    });
    expect(computePayeeSetupHash(fixture.payee_setup.account)).toBe(q0.payeeSetupHash);
  });
});

describe("verifyCashoutApprove", () => {
  const quoteOf = () => {
    const r = verify(prepared());
    if (!r.ok) throw new Error(r.reason);
    return r.value.quote;
  };
  const check = (
    approve: PreparedCashoutApprove,
    account: CashoutAccount = ACCOUNT_7702,
    signer = P,
  ) =>
    verifyCashoutApprove(approve, {
      quote: quoteOf(),
      originChainId: ORIGIN,
      account,
      signerAddress: signer,
    });

  it("accepts an already-delegated op with no authorization", () => {
    const op = approveOp({ factory: undefined, factoryData: undefined, eip7702Auth: undefined });
    expect(check(servedApprove(op))).toMatchObject({
      ok: true,
      value: { authorization: null, authorizationDigest: null },
    });
  });

  it.each([
    [
      "approve another spender",
      () =>
        servedApprove(
          approveOp({ callData: approveCall(q0.originToken!, "0x" + "35".repeat(20), 76000000n) }),
        ),
    ],
    [
      "approve another amount",
      () =>
        servedApprove(
          approveOp({ callData: approveCall(q0.originToken!, PERMIT2_ADDRESS, 2n ** 255n) }),
        ),
    ],
    [
      "approve another token",
      () =>
        servedApprove(
          approveOp({ callData: approveCall("0x" + "31".repeat(20), PERMIT2_ADDRESS, 76000000n) }),
        ),
    ],
    ["go unsponsored", () => servedApprove(approveOp({ paymaster: undefined }))],
    [
      "name the zero paymaster",
      () => servedApprove(approveOp({ paymaster: "0x" + "00".repeat(20) })),
    ],
    [
      "delegate to an untrusted contract",
      () =>
        servedApprove(
          approveOp({
            eip7702Auth: { address: "0x" + "66".repeat(20), chainId: "0x2105", nonce: "0x0" },
          }),
        ),
    ],
    [
      "spend from another account",
      () => servedApprove(approveOp({ sender: "0x" + "12".repeat(20) })),
    ],
    [
      "serve a hash that is not the op's",
      () => ({ ...servedApprove(), userOpHash: "0x" + "ab".repeat(32) }),
    ],
    [
      "serve a wrong authorization digest",
      () => {
        const a = servedApprove();
        (a.authorization as { digest: string }).digest = "0x" + "cd".repeat(32);
        return a;
      },
    ],
    [
      "omit the authorization the op needs",
      () => ({ ...servedApprove(), authorization: undefined }),
    ],
    ["name another action", () => ({ ...servedApprove(), action: "transfer" })],
    ["name another account kind", () => ({ ...servedApprove(), kind: "simple_account" })],
    ["use another EntryPoint", () => ({ ...servedApprove(), entryPoint: "0x" + "43".repeat(20) })],
  ])("refuses an op that would %s", (_name, build) => {
    expect(check(build()).ok).toBe(false);
  });

  it("simple_account: holds the deployment to the announced factory, salt and P'", () => {
    const factory = "0x" + "fa".repeat(20);
    const account: CashoutAccount = { kind: "simple_account", factory, salt: 0n };
    const sender = P; // the funded account in the quote; deployment owner is P'
    const factoryData = (owner: string, salt: bigint) =>
      ethers.concat([
        "0x5fbfb9cf",
        ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [owner, salt]),
      ]);
    const build = (over: Partial<UserOperationV08>) => {
      const op = approveOp({
        sender,
        factory,
        factoryData: factoryData(P, 0n),
        eip7702Auth: undefined,
        ...over,
      });
      return { ...servedApprove(op), kind: "simple_account" };
    };
    expect(check(build({}), account).ok).toBe(true);
    expect(check(build({ factoryData: factoryData("0x" + "12".repeat(20), 0n) }), account).ok).toBe(
      false,
    );
    expect(check(build({ factoryData: factoryData(P, 1n) }), account).ok).toBe(false);
    expect(check(build({ factory: "0x" + "fb".repeat(20) }), account).ok).toBe(false);
  });
});

describe("PrepareCashout", () => {
  const request = {
    originChainId: ORIGIN,
    stealthAddress: P,
    originToken: q0.originToken!,
    originAmount: q0.originAmount!,
    rail: q0.rail!,
    currency: q0.currency!,
    minRate: q0.minRate!,
    refundMetaAddress: fixture.refund_meta_address,
    payeeAccount: "@someone",
  };
  const nonce = "0x" + "5e".repeat(32);

  it("binds the payee setup by keccak256 of its UTF-8 and recovers to P'", () => {
    const proof = signPrepareCashout(
      request,
      { pin: PIN, nonce, expiresAt: NOW + 300, nowSec: NOW },
      KEY_P,
    );
    const typed = prepareCashoutTypedData(request, { pin: PIN, nonce, expiresAt: NOW + 300 });
    expect(typed.message.payeeSetupHash).toBe(ethers.keccak256(ethers.toUtf8Bytes("@someone")));
    expect(proof).toMatchObject({ nonce, expires_at: String(NOW + 300) });
    expect(
      verifyCashoutAuthorization("PrepareCashout", typed, proof.signature, {
        pin: PIN,
        originChainId: ORIGIN,
        expectedSigner: P,
        nowSec: NOW,
      }).ok,
    ).toBe(true);
  });

  it("refuses an expiry past 300 s, a past expiry and a bad nonce", () => {
    expect(() =>
      signPrepareCashout(request, { pin: PIN, nonce, expiresAt: NOW + 301, nowSec: NOW }, KEY_P),
    ).toThrow();
    expect(() =>
      signPrepareCashout(request, { pin: PIN, nonce, expiresAt: NOW, nowSec: NOW }, KEY_P),
    ).toThrow();
    expect(() =>
      signPrepareCashout(
        request,
        { pin: PIN, nonce: "0x01", expiresAt: NOW + 60, nowSec: NOW },
        KEY_P,
      ),
    ).toThrow();
  });

  it("payee accounts are 1..256 Unicode scalar values", () => {
    expect(() => computePayeeSetupHash("")).toThrow();
    expect(computePayeeSetupHash("é".repeat(256))).toMatch(/^0x[0-9a-f]{64}$/);
    expect(() => computePayeeSetupHash("a".repeat(257))).toThrow();
    expect(() => computePayeeSetupHash("\uD800")).toThrow();
  });
});
