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
  signSweep3009,
  signSweepPermit,
  sweep3009RequestBody,
  sweepPermitRequestBody,
  SWEEP3009_TYPE_STRING,
  SWEEP3009_TYPEHASH,
  SWEEP_TERMS_TYPE_STRING,
  SWEEP_TERMS_TYPEHASH,
  type SweepTerms,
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
const expectFor = (terms: SweepTerms) => ({
  recipient: terms.recipient,
  announceHook: terms.hook === ZERO ? undefined : terms.hook,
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
      const { signature } = signSweep3009(v.signer_private_key, params, expectFor(v.terms));
      expect(signature).toBe(v.expected_signature);
      const body = sweep3009RequestBody(params, signature);
      expect(body).toMatchObject({
        kind: "sweep3009",
        chain_id: Number(v.chainId),
        value: v.value,
      });
      expect(body.terms.max_fee).toBe(v.terms.maxFee);
    } else {
      expect(() => signSweep3009(v.signer_private_key, params, expectFor(v.terms))).toThrow(
        /maxFee .* is not below value/,
      );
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
// Pre-sign policy
// ---------------------------------------------------------------------------

describe("assertSweepTerms", () => {
  const terms = base3009.terms as SweepTerms;
  const ok = { recipient: terms.recipient };

  it("accepts the plain vector terms", () => {
    expect(() => assertSweepTerms(base3009.value, terms, ok)).not.toThrow();
  });

  it.each([
    ["zero value", "0", terms, ok, /value must be positive/],
    ["maxFee == value", "25000", { ...terms, maxFee: "25000" }, ok, /not below value/],
    ["another recipient", "100", terms, { recipient: HOOK }, /not the recipient you chose/],
    ["zero recipient", "100", { ...terms, recipient: ZERO }, { recipient: ZERO }, /zero address/],
    ["hookData without a hook", "100", { ...terms, hookData: "0x00" }, ok, /must be empty/],
    ["a hook with no pin", "100", { ...terms, hook: HOOK }, ok, /no AnnounceHook pin/],
    [
      "an unpinned hook",
      "100",
      { ...terms, hook: HOOK },
      { ...ok, announceHook: "0x2222222222222222222222222222222222222222" },
      /not your pinned AnnounceHook/,
    ],
    [
      "recipient is the hook",
      "100",
      { ...terms, hook: HOOK, recipient: HOOK, hookData: vHook.vectors[0].expected_hook_data },
      { recipient: HOOK, announceHook: HOOK },
      /recipient is the hook/,
    ],
    [
      "garbage hookData",
      "100",
      { ...terms, hook: HOOK, hookData: "0x00" },
      { ...ok, announceHook: HOOK },
      /hookData/,
    ],
    ["another relayer", "100", terms, { ...ok, relayer: ZERO }, /not the expected relayer/],
    ["a non-address recipient", "100", { ...terms, recipient: "0x1234" }, ok, /20-byte/],
    ["maxFee past uint256", "100", { ...terms, maxFee: (MAX + 1n).toString() }, ok, /uint256/],
  ] as const)("refuses %s", (_, value, t, e, re) => {
    expect(() => assertSweepTerms(value, t as SweepTerms, e)).toThrow(re);
  });

  it("signSweep3009 refuses a key that is not from's, and an empty window", () => {
    const e = expectFor(terms);
    expect(() => signSweep3009(v3009.vectors[2].signer_private_key, params3009, e)).toThrow(
      /not from's key/,
    );
    expect(() =>
      signSweep3009(
        base3009.signer_private_key,
        { ...params3009, validAfter: "5", validBefore: "5" },
        e,
      ),
    ).toThrow(/validBefore/);
  });
});
