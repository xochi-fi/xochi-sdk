// StealthSweeper claim signing against `@xochi/spec` `sweep/stealth_sweep_*.json` (SPEC §2.7):
// the files Riddler vendors byte for byte. The spec generator computes them with ethers'
// TypedDataEncoder; this package hashes by hand from abi.encode, so a match is agreement
// between two implementations, not a copy checked against itself.

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { ethers } from "ethers";

import {
  assertSweepTerms,
  buildSweep3009TypedData,
  buildSweepPermitTypedData,
  buildSweepTermsTypedData,
  computeSweepNonce,
  computeSweeperDomainSeparator,
  computeSweepTermsHash,
  decodeAnnounceHookData,
  encodeAnnounceHookData,
  encodeStandardAnnouncementMetadata,
  isTrustedStealthSweeper,
  MAX_SWEEP_FEE_BPS,
  MAX_SWEEP_VALIDITY_SECONDS,
  signSweep3009,
  signSweepPermit,
  sweep3009RequestBody,
  sweepPermitRequestBody,
  SWEEP3009_TYPE_STRING,
  SWEEP3009_TYPEHASH,
  SWEEP_TERMS_TYPE_STRING,
  SWEEP_TERMS_TYPEHASH,
  TRUSTED_STEALTH_SWEEPERS,
  type SweepTerms,
  type SweepTermsExpectations,
} from "@xochi/signer";

const SWEEP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../spec/sweep");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Vector = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (f: string): any => JSON.parse(fs.readFileSync(path.join(SWEEP, f), "utf8"));

const v3009 = load("stealth_sweep_3009.json");
const vTerms = load("stealth_sweep_terms.json");
const vHook = load("stealth_sweep_announce_hook.json");

const MAX = 2n ** 256n - 1n;
const ZERO = "0x0000000000000000000000000000000000000000";
const HOOK = "0x6666666666666666666666666666666666666666";

// The vectors' maxFee = value = 2^256-1 case is an encoding edge the policy refuses.
const signable = (v: { value: string; terms: SweepTerms }) =>
  BigInt(v.terms.maxFee) < BigInt(v.value);
// What a UI showed for these terms, with the cap set to exactly their fee.
const expectFor = (terms: SweepTerms): SweepTermsExpectations => ({
  recipient: terms.recipient,
  maxFee: terms.maxFee,
  hook: terms.hook,
  maxFeeCap: terms.maxFee,
  announceHook: terms.hook === ZERO ? undefined : terms.hook,
});
// The vectors' sweepers are fixtures, trusted here only through the test override; the
// clock sits ten minutes before the signed expiry.
const optsFor = (chainId: string, sweeper: string, expiry: string) => ({
  trustedSweepers: { [Number(chainId)]: [sweeper] },
  nowSeconds: (BigInt(expiry) - 600n).toString(),
});

describe("sweep3009 (stealth_sweep_3009.json)", () => {
  it("pins the nonce tag", () => {
    expect(SWEEP3009_TYPE_STRING).toBe(v3009.sweep3009_type);
    expect(SWEEP3009_TYPEHASH).toBe(v3009.sweep3009_typehash);
  });

  it.each(v3009.vectors as Vector[])("$name", (v) => {
    expect(computeSweepNonce(v.chainId, v.sweeper, v.terms)).toBe(v.expected_sweep_nonce);
    const params = {
      tokenDomain: v.token_domain,
      sweeper: v.sweeper,
      from: v.from,
      value: v.value,
      validAfter: v.validAfter,
      validBefore: v.validBefore,
      terms: v.terms,
    };
    const td = buildSweep3009TypedData(params);
    expect(td.sweepNonce).toBe(v.expected_sweep_nonce);
    expect(td.digest).toBe(v.expected_digest);
    expect(td.message.to).toBe(ethers.getAddress(v.sweeper));
    expect(ethers.TypedDataEncoder.hashDomain(td.domain)).toBe(v.expected_token_domain_separator);
    expect(ethers.TypedDataEncoder.from(td.types).hash(td.message)).toBe(v.expected_struct_hash);
    expect(ethers.verifyTypedData(td.domain, td.types, td.message, v.expected_signature)).toBe(
      v.from,
    );

    if (signable(v)) {
      const opts = optsFor(v.chainId, v.sweeper, v.validBefore);
      // The shipped pin list is empty: the real signer refuses every vector.
      expect(() => signSweep3009(v.signer_private_key, params, expectFor(v.terms))).toThrow(
        /not a trusted StealthSweeper/,
      );
      const { signature } = signSweep3009(v.signer_private_key, params, expectFor(v.terms), opts);
      expect(signature).toBe(v.expected_signature);
      const body = sweep3009RequestBody(params, signature);
      expect(body).toMatchObject({
        kind: "sweep3009",
        chain_id: Number(v.chainId),
        value: v.value,
      });
      expect(body.terms.max_fee).toBe(v.terms.maxFee);
    } else {
      expect(() =>
        signSweep3009(
          v.signer_private_key,
          params,
          expectFor(v.terms),
          optsFor(v.chainId, v.sweeper, "1900000000"),
        ),
      ).toThrow(/maxFee .* is not below value/);
    }
  });
});

describe("sweepPermit SweepTerms (stealth_sweep_terms.json)", () => {
  it("pins the struct", () => {
    expect(SWEEP_TERMS_TYPE_STRING).toBe(vTerms.sweep_terms_type);
    expect(SWEEP_TERMS_TYPEHASH).toBe(vTerms.sweep_terms_typehash);
    expect(vTerms.domain).toEqual({ name: "StealthSweeper", version: "1" });
  });

  it.each(vTerms.vectors as Vector[])("$name", (v) => {
    expect(computeSweeperDomainSeparator(v.chainId, v.sweeper)).toBe(v.expected_domain_separator);
    expect(computeSweepTermsHash(v)).toBe(v.expected_struct_hash);
    const td = buildSweepTermsTypedData(v);
    expect(td.digest).toBe(v.expected_digest);
    expect(td.domain).toMatchObject({ chainId: v.chainId, verifyingContract: v.sweeper });
    expect(ethers.TypedDataEncoder.hash(td.domain, td.types, td.message)).toBe(v.expected_digest);
    expect(ethers.verifyTypedData(td.domain, td.types, td.message, v.expected_signature)).toBe(
      v.from,
    );

    // The full sweepPermit: the terms signature is the vector's; the permit is EIP-2612.
    const tokenDomain = {
      name: "T",
      version: "2",
      chainId: v.chainId,
      verifyingContract: v.terms.token,
    };
    const signed = signSweepPermit(
      v.signer_private_key,
      {
        tokenDomain,
        sweeper: v.sweeper,
        from: v.from,
        value: v.value,
        deadline: v.deadline,
        permitNonce: 3,
        termsNonce: v.nonce,
        terms: v.terms,
      },
      expectFor(v.terms),
      optsFor(v.chainId, v.sweeper, v.deadline),
    );
    expect(signed.termsSignature).toBe(v.expected_signature);
    expect(signed.permit.message).toMatchObject({ owner: v.from, spender: v.sweeper, nonce: "3" });
    expect(
      ethers.verifyTypedData(
        signed.permit.domain,
        signed.permit.types,
        signed.permit.message,
        signed.permitSignature,
      ),
    ).toBe(v.from);
    const body = sweepPermitRequestBody(
      {
        tokenDomain,
        sweeper: v.sweeper,
        from: v.from,
        value: v.value,
        deadline: v.deadline,
        permitNonce: 3,
        terms: v.terms,
      },
      signed.permitSignature,
      signed.termsSignature,
    );
    expect(body).toMatchObject({
      kind: "sweep_permit",
      permit_nonce: "3",
      terms_signature: v.expected_signature,
    });
  });
});

describe("AnnounceHook (stealth_sweep_announce_hook.json)", () => {
  it.each(vHook.vectors as Vector[])("$name", (v) => {
    const hookData = encodeAnnounceHookData(v);
    expect(hookData).toBe(v.expected_hook_data);
    expect(decodeAnnounceHookData(hookData)).toEqual({
      schemeId: BigInt(v.schemeId),
      ephemeralPubKey: v.ephemeralPubKey,
      viewTag: v.viewTag,
    });
    // The hook announces the existing 57-byte ERC-5564 scheme-1 layout for the NET amount.
    expect(
      encodeStandardAnnouncementMetadata({
        viewTag: v.viewTag,
        token: v.token,
        amount: BigInt(v.net),
      }),
    ).toBe(v.expected_metadata.toLowerCase());
  });

  it("refuses a non-canonical hookData", () => {
    const good = vHook.vectors[0].expected_hook_data as string;
    expect(() => decodeAnnounceHookData(good + "00".repeat(32))).toThrow(/canonical/);
  });
});

// ---------------------------------------------------------------------------
// Binding: every term, the chain and the contract move the signed digest
// ---------------------------------------------------------------------------

const base3009 = v3009.vectors[0];
const params3009 = {
  tokenDomain: base3009.token_domain,
  sweeper: base3009.sweeper,
  from: base3009.from,
  value: base3009.value,
  validAfter: base3009.validAfter,
  validBefore: base3009.validBefore,
  terms: base3009.terms as SweepTerms,
};
const baseTerms = vTerms.vectors[0];

describe("binding", () => {
  const other = "0x2222222222222222222222222222222222222222";
  const mutations: [string, Partial<SweepTerms>][] = [
    ["recipient", { recipient: other }],
    ["maxFee", { maxFee: "1" }],
    ["hook", { hook: HOOK }],
    ["hookData", { hookData: "0x00" }],
    ["relayer", { relayer: other }],
  ];

  it.each(mutations)("sweep3009 nonce and digest bind %s", (_, patch) => {
    const moved = buildSweep3009TypedData({
      ...params3009,
      terms: { ...params3009.terms, ...patch },
    });
    expect(moved.sweepNonce).not.toBe(base3009.expected_sweep_nonce);
    expect(moved.digest).not.toBe(base3009.expected_digest);
  });

  it.each(mutations)("SweepTerms digest binds %s", (_, patch) => {
    const moved = buildSweepTermsTypedData({
      ...baseTerms,
      terms: { ...baseTerms.terms, ...patch },
    });
    expect(moved.digest).not.toBe(baseTerms.expected_digest);
  });

  it.each([
    ["value", { value: "100000001" }],
    ["from", { from: other }],
    ["validAfter", { validAfter: "1" }],
    ["validBefore", { validBefore: "1900000001" }],
  ])("the 3009 digest binds %s (the token's own fields)", (_, patch) => {
    const moved = buildSweep3009TypedData({ ...params3009, ...patch });
    expect(moved.sweepNonce).toBe(base3009.expected_sweep_nonce);
    expect(moved.digest).not.toBe(base3009.expected_digest);
  });

  it("sweep3009 binds the chain twice (token domain and nonce)", () => {
    const moved = buildSweep3009TypedData({
      ...params3009,
      tokenDomain: { ...params3009.tokenDomain, chainId: "84532" },
    });
    expect(moved.domain.chainId).toBe("84532");
    expect(moved.sweepNonce).toBe(computeSweepNonce(84532, base3009.sweeper, base3009.terms));
    expect(moved.sweepNonce).not.toBe(base3009.expected_sweep_nonce);
  });

  it("sweep3009 binds the sweeper as `to` and in the nonce", () => {
    const moved = buildSweep3009TypedData({ ...params3009, sweeper: other });
    expect(moved.message.to).toBe(other);
    expect(moved.sweepNonce).not.toBe(base3009.expected_sweep_nonce);
  });

  it("sweep3009 refuses a token domain that is not terms.token", () => {
    expect(() =>
      buildSweep3009TypedData({
        ...params3009,
        tokenDomain: { ...params3009.tokenDomain, verifyingContract: other },
      }),
    ).toThrow(/is not terms.token/);
  });

  it("SweepTerms binds chain and sweeper in its domain", () => {
    const a = buildSweepTermsTypedData({ ...baseTerms, chainId: "1" });
    const b = buildSweepTermsTypedData({ ...baseTerms, sweeper: other });
    expect(a.digest).not.toBe(baseTerms.expected_digest);
    expect(b.digest).not.toBe(baseTerms.expected_digest);
  });

  it("the permit binds the sweeper as spender and the token domain", () => {
    const p = {
      tokenDomain: {
        name: "USD Coin",
        version: "2",
        chainId: 8453,
        verifyingContract: baseTerms.terms.token,
      },
      sweeper: baseTerms.sweeper,
      from: baseTerms.from,
      value: baseTerms.value,
      deadline: baseTerms.deadline,
      permitNonce: 0,
    };
    const td = buildSweepPermitTypedData(p);
    expect(td.digest).toBe(ethers.TypedDataEncoder.hash(td.domain, td.types, td.message));
    expect(td.domain).toMatchObject({ chainId: "8453", verifyingContract: baseTerms.terms.token });
    expect(buildSweepPermitTypedData({ ...p, sweeper: other }).digest).not.toBe(td.digest);
  });
});

// ---------------------------------------------------------------------------
// Wallet display: every signed message is named-field typed data a wallet can render
// ---------------------------------------------------------------------------

describe("wallet display", () => {
  it("each message is eth_signTypedData_v4-encodable with its full domain", () => {
    const tds = [
      buildSweep3009TypedData(params3009),
      buildSweepTermsTypedData(baseTerms),
      buildSweepPermitTypedData({
        tokenDomain: base3009.token_domain,
        sweeper: base3009.sweeper,
        from: base3009.from,
        value: "1",
        deadline: "1",
        permitNonce: "0",
      }),
    ];
    for (const td of tds) {
      expect(Object.keys(td.domain).sort()).toEqual([
        "chainId",
        "name",
        "verifyingContract",
        "version",
      ]);
      const payload = ethers.TypedDataEncoder.getPayload(td.domain, td.types, td.message);
      expect(payload.primaryType).toBe(td.primaryType);
      const lower = (m: object) => JSON.parse(JSON.stringify(m).toLowerCase());
      expect(lower(payload.message)).toEqual(lower(td.message));
    }
  });

  it("SweepTerms shows the recipient, fee cap, hook and relayer as fields", () => {
    const td = buildSweepTermsTypedData(baseTerms);
    expect(td.message).toMatchObject({
      recipient: baseTerms.terms.recipient,
      maxFee: baseTerms.terms.maxFee,
      relayer: baseTerms.terms.relayer,
      hook: baseTerms.terms.hook,
    });
  });

  it("ReceiveWithAuthorization hides the terms in the nonce (the client must show them)", () => {
    const td = buildSweep3009TypedData(params3009);
    expect(Object.keys(td.message)).toEqual([
      "from",
      "to",
      "value",
      "validAfter",
      "validBefore",
      "nonce",
    ]);
    expect(JSON.stringify(td.message)).not.toContain(base3009.terms.recipient.slice(2));
  });
});

// ---------------------------------------------------------------------------
// The sweeper pin
// ---------------------------------------------------------------------------

describe("TRUSTED_STEALTH_SWEEPERS", () => {
  // The golden: StealthSweeper is not deployed anywhere, so the list is empty and every
  // signing call refuses. An entry is a reviewed change with its on-chain evidence beside it
  // (address, codehash, DOMAIN_SEPARATOR, sweepNonce against the spec vectors).
  it("is empty: nothing is deployed", () => {
    expect(TRUSTED_STEALTH_SWEEPERS).toEqual({});
    expect(Object.isFrozen(TRUSTED_STEALTH_SWEEPERS)).toBe(true);
  });

  it("isTrustedStealthSweeper fails closed", () => {
    const pins = { 8453: [base3009.sweeper] };
    expect(isTrustedStealthSweeper(base3009.sweeper, 8453)).toBe(false);
    expect(isTrustedStealthSweeper(base3009.sweeper, 8453, pins)).toBe(true);
    expect(
      isTrustedStealthSweeper(base3009.sweeper.toUpperCase().replace("0X", "0x"), "8453", pins),
    ).toBe(true);
    expect(isTrustedStealthSweeper(base3009.sweeper, 1, pins)).toBe(false);
    expect(isTrustedStealthSweeper(base3009.sweeper, 0, pins)).toBe(false);
    expect(isTrustedStealthSweeper(base3009.sweeper, null, pins)).toBe(false);
    expect(isTrustedStealthSweeper(undefined, 8453, pins)).toBe(false);
    expect(isTrustedStealthSweeper("0x1234", 8453, pins)).toBe(false);
    expect(isTrustedStealthSweeper(base3009.sweeper, "constructor", pins)).toBe(false);
  });

  const e = expectFor(params3009.terms);
  const now = { nowSeconds: "1899999400" };
  const attacker = "0x2222222222222222222222222222222222222222";

  it("a quote naming another sweeper is refused on both paths", () => {
    const pins = { 8453: [base3009.sweeper] };
    expect(() =>
      signSweep3009(base3009.signer_private_key, { ...params3009, sweeper: attacker }, e, {
        ...now,
        trustedSweepers: pins,
      }),
    ).toThrow(/not a trusted StealthSweeper on chain 8453/);
    expect(() =>
      signSweepPermit(
        base3009.signer_private_key,
        {
          ...params3009,
          sweeper: attacker,
          deadline: "1900000000",
          permitNonce: 0,
          termsNonce: 0,
        },
        e,
        { ...now, trustedSweepers: pins },
      ),
    ).toThrow(/not a trusted StealthSweeper/);
  });

  it("a pin on one chain does not trust the sweeper on another", () => {
    expect(() =>
      signSweep3009(base3009.signer_private_key, params3009, e, {
        ...now,
        trustedSweepers: { 1: [base3009.sweeper] },
      }),
    ).toThrow(/not a trusted StealthSweeper on chain 8453/);
  });
});

// ---------------------------------------------------------------------------
// Pre-sign policy
// ---------------------------------------------------------------------------

describe("assertSweepTerms", () => {
  const terms = v3009.vectors[1].terms as SweepTerms; // maxFee 25000, relayer 0
  const value = v3009.vectors[1].value as string; // 100000000
  const ok = expectFor(terms);
  const hookTerms = v3009.vectors[2].terms as SweepTerms;
  const hookValue = v3009.vectors[2].value as string;

  it("accepts the vector terms", () => {
    expect(() => assertSweepTerms(value, terms, ok)).not.toThrow();
    expect(() => assertSweepTerms(hookValue, hookTerms, expectFor(hookTerms))).not.toThrow();
  });

  const onCurve = (vHook.vectors[0].ephemeralPubKey as string).slice(4);
  const hookData = (schemeId: number, key: string) =>
    encodeAnnounceHookData({ schemeId, ephemeralPubKey: key, viewTag: 1 });
  // x = 5 has no y on secp256k1 (5^3 + 7 = 132 is a non-residue mod p).
  const offCurve = "0x02" + "5".padStart(64, "0");

  it.each([
    ["zero value", "0", terms, ok, /value must be positive/],
    ["maxFee == value", "25000", terms, ok, /not below value/],
    [
      "maxFee above the caller's cap",
      value,
      terms,
      { ...ok, maxFeeCap: "24999" },
      /exceeds your cap/,
    ],
    [
      "maxFee above MAX_SWEEP_FEE_BPS",
      "100000",
      { ...terms, maxFee: "10001" },
      { ...ok, maxFee: "10001", maxFeeCap: "10001" },
      /MAX_SWEEP_FEE_BPS/,
    ],
    [
      "a zero fee anyone may submit",
      value,
      { ...terms, maxFee: "0" },
      { ...ok, maxFee: "0" },
      /must name its relayer/,
    ],
    [
      "a recipient other than shown",
      value,
      terms,
      { ...ok, recipient: HOOK },
      /recipient you showed/,
    ],
    ["a fee other than shown", value, terms, { ...ok, maxFee: "1" }, /fee cap you showed/],
    ["a hook other than shown", value, terms, { ...ok, hook: HOOK }, /hook you showed/],
    [
      "zero recipient",
      value,
      { ...terms, recipient: ZERO },
      { ...ok, recipient: ZERO },
      /zero address/,
    ],
    [
      "recipient is the token",
      value,
      { ...terms, recipient: terms.token },
      { ...ok, recipient: terms.token },
      /token contract/,
    ],
    ["hookData without a hook", value, { ...terms, hookData: "0x00" }, ok, /must be empty/],
    [
      "a hook with no pin",
      hookValue,
      hookTerms,
      { ...expectFor(hookTerms), announceHook: undefined },
      /no AnnounceHook pin/,
    ],
    [
      "an unpinned hook",
      hookValue,
      hookTerms,
      { ...expectFor(hookTerms), announceHook: "0x2222222222222222222222222222222222222222" },
      /not your pinned AnnounceHook/,
    ],
    [
      "recipient is the hook",
      hookValue,
      { ...hookTerms, recipient: HOOK },
      { ...expectFor(hookTerms), recipient: HOOK },
      /recipient is the hook/,
    ],
    [
      "garbage hookData",
      hookValue,
      { ...hookTerms, hookData: "0x00" },
      expectFor(hookTerms),
      /hookData/,
    ],
    [
      "a scheme other than 1",
      hookValue,
      { ...hookTerms, hookData: hookData(2, "0x02" + onCurve) },
      expectFor(hookTerms),
      /schemeId 2 is not 1/,
    ],
    [
      "an off-curve ephemeral key",
      hookValue,
      { ...hookTerms, hookData: hookData(1, offCurve) },
      expectFor(hookTerms),
      /not on secp256k1/,
    ],
    ["another relayer", value, terms, { ...ok, relayer: HOOK }, /not the expected relayer/],
    ["a non-address recipient", value, { ...terms, recipient: "0x1234" }, ok, /20-byte/],
    ["maxFee past uint256", value, { ...terms, maxFee: (MAX + 1n).toString() }, ok, /uint256/],
  ] as const)("refuses %s", (_, v, t, e, re) => {
    expect(() => assertSweepTerms(v, t as SweepTerms, e as SweepTermsExpectations)).toThrow(re);
  });

  it("MAX_SWEEP_FEE_BPS admits exactly 10% and the bound is inclusive", () => {
    expect(MAX_SWEEP_FEE_BPS).toBe(1000n);
    const t = { ...terms, maxFee: "10000" };
    expect(() =>
      assertSweepTerms("100000", t, { ...ok, maxFee: "10000", maxFeeCap: "10000" }),
    ).not.toThrow();
  });
});

describe("signing bounds", () => {
  const v = v3009.vectors[1];
  const params = { ...params3009, terms: v.terms as SweepTerms };
  const e = expectFor(v.terms);
  const pins = { trustedSweepers: { 8453: [v.sweeper] } };
  const sign = (p: object, nowSeconds: string) =>
    signSweep3009(v.signer_private_key, { ...params, ...p }, e, { ...pins, nowSeconds });

  it("MAX_SWEEP_VALIDITY_SECONDS is minutes", () => {
    expect(MAX_SWEEP_VALIDITY_SECONDS).toBe(1800n);
  });

  it("validBefore must lie within MAX_SWEEP_VALIDITY_SECONDS of now, and not have passed", () => {
    expect(() => sign({}, "1899998200")).not.toThrow();
    expect(() => sign({}, "1899998199")).toThrow(/MAX_SWEEP_VALIDITY_SECONDS/);
    expect(() => sign({}, "1900000000")).toThrow(/has passed/);
    expect(() => sign({ validBefore: MAX.toString() }, "1899999400")).toThrow(
      /MAX_SWEEP_VALIDITY_SECONDS/,
    );
  });

  it("the permit deadline is held to the same window", () => {
    expect(() =>
      signSweepPermit(
        v.signer_private_key,
        { ...params, deadline: "1900000000", permitNonce: 0, termsNonce: 0 },
        e,
        { ...pins, nowSeconds: "1800000000" },
      ),
    ).toThrow(/deadline .* MAX_SWEEP_VALIDITY_SECONDS/);
  });

  it("refuses a recipient that is the sweeper", () => {
    const t = { ...v.terms, recipient: v.sweeper };
    expect(() =>
      signSweep3009(
        v.signer_private_key,
        { ...params, terms: t },
        { ...e, recipient: v.sweeper },
        {
          ...pins,
          nowSeconds: "1899999400",
        },
      ),
    ).toThrow(/recipient is the sweeper/);
  });

  it("refuses a key that is not from's, and an empty window", () => {
    expect(() => sign({}, "1899999400")).not.toThrow();
    expect(() =>
      signSweep3009(v3009.vectors[2].signer_private_key, params, e, {
        ...pins,
        nowSeconds: "1899999400",
      }),
    ).toThrow(/not from's key/);
    expect(() => sign({ validAfter: "1900000000" }, "1899999400")).toThrow(/validBefore/);
  });
});
