// StealthSweeper claim signing (SPEC §2.7; Riddler item 417): what a stealth key `P'`
// signs so a relayer can sweep its USDC/EURC to a recipient without the stealth address
// holding gas.
//
// Two paths, one `SweepTerms` shape (`token, recipient, hook, hookData, maxFee, relayer`):
//
//   - `sweep3009`: ONE signature, the token's own ERC-3009 `ReceiveWithAuthorization` with
//     `to = sweeper` and `nonce = sweepNonce(chainId, sweeper, terms)`. The terms reach the
//     signature only through that hashed nonce.
//   - `sweepPermit`: TWO signatures, the token's EIP-2612 `Permit` (spender = sweeper) and
//     an EIP-712 `SweepTerms` under the sweeper's own domain (`StealthSweeper`, `1`).
//
// Hashes are computed by hand from `abi.encode` (never a generic typed-data encoder), and
// graded against `@xochi/spec` `sweep/stealth_sweep_*.json`, which the spec generates with
// ethers' TypedDataEncoder. The `build*TypedData` helpers only encode; `signSweep3009` and
// `signSweepPermit` refuse an untrusted sweeper and run `assertSweepTerms` first, so they
// refuse terms the venue would refuse or that would lose funds.
//
// What a wallet shows. `SweepTerms` and `Permit` are named-field typed data, readable
// field by field (only `hookData` is opaque bytes). `ReceiveWithAuthorization` is NOT: a
// wallet shows `to` = the sweeper and an opaque `nonce`, never the recipient, fee cap, hook
// or relayer. A client that offers `sweep3009` must show those terms in its own UI and must
// not rely on the wallet prompt to expose a substituted recipient.
//
// Chain and contract binding. `sweep3009`: the token domain binds chainId and token; the
// nonce binds chainId and sweeper again (and the token domain must name `terms.token`).
// `SweepTerms`: the sweeper's domain binds chainId and sweeper; `terms.token` is a field.
// `Permit`: the token domain binds chainId and token; `spender` is the sweeper.
//
// The sweeper is PINNED in this module (`TRUSTED_STEALTH_SWEEPERS`, empty until a deployment
// is reviewed), and the AnnounceHook by the caller: never from `/xochi/claim/sweep/quote`
// (README "Safety rules"). The signers also take the recipient, fee and hook the UI showed,
// cap the fee (`maxFeeCap`, `MAX_SWEEP_FEE_BPS`) and the validity window
// (`MAX_SWEEP_VALIDITY_SECONDS`).

import { secp256k1 } from "@noble/curves/secp256k1";
import { ethers } from "ethers";
import { EIP712_DOMAIN_TYPEHASH, EVM_ADDRESS, coder, keccak, typedDigest } from "./primitives";
import { assertValidPrivateKey } from "./private-key.js";
import type { Eip712TypeField, Hex } from "./types";
import { UINT256_MAX, parseUint, type UintLike } from "./uint";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const STEALTH_SWEEPER_DOMAIN_NAME = "StealthSweeper";
export const STEALTH_SWEEPER_DOMAIN_VERSION = "1";

/** The ERC-3009 nonce tag. Not an EIP-712 struct: a versioned tag hashed into the nonce. */
export const SWEEP3009_TYPE_STRING =
  "StealthSweeper/v1/Sweep3009(uint256 chainId,address sweeper,address token,address recipient,address hook,bytes hookData,uint256 maxFee,address relayer)";
export const SWEEP3009_TYPEHASH = ethers.id(SWEEP3009_TYPE_STRING) as Hex;

export const SWEEP_TERMS_TYPE_STRING =
  "SweepTerms(address from,address token,uint256 value,uint256 deadline,address recipient,address hook,bytes hookData,uint256 maxFee,address relayer,uint256 nonce)";
export const SWEEP_TERMS_TYPEHASH = ethers.id(SWEEP_TERMS_TYPE_STRING) as Hex;

export const SWEEP_TERMS_TYPES: Record<string, Eip712TypeField[]> = {
  SweepTerms: [
    { name: "from", type: "address" },
    { name: "token", type: "address" },
    { name: "value", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "recipient", type: "address" },
    { name: "hook", type: "address" },
    { name: "hookData", type: "bytes" },
    { name: "maxFee", type: "uint256" },
    { name: "relayer", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
};

/** The token's EIP-2612 `Permit`, as `sweepPermit` presents it (spender = the sweeper). */
export const EIP2612_PERMIT_TYPES: Record<string, Eip712TypeField[]> = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

const RECEIVE_WITH_AUTHORIZATION_TYPES: Record<string, Eip712TypeField[]> = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

const RECEIVE_WITH_AUTHORIZATION_TYPEHASH = ethers.id(
  "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)",
) as Hex;
const PERMIT_TYPEHASH = ethers.id(
  "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)",
) as Hex;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** `IStealthSweeper.Terms`: everything `P'` binds besides `from`, `value` and the window. */
export interface SweepTerms {
  /** FiatToken v2.2 (USDC/EURC) for `sweep3009`; an EIP-2612 token for `sweepPermit`. */
  token: string;
  /** The final destination, or the hook's beneficiary. Never zero. */
  recipient: string;
  /** Zero for a plain transfer; otherwise the pinned AnnounceHook. */
  hook: string;
  /** `0x`-hex bytes, signed, interpreted by the hook. `0x` with no hook. */
  hookData: string;
  /** The most the submitter may take, in token units. */
  maxFee: UintLike;
  /** Zero: anyone may submit. Otherwise only this address may. */
  relayer: string;
}

/** A token's EIP-712 domain (FiatToken v2.2: its `name()` and version `"2"`). */
export interface SweepTokenDomain {
  name: string;
  version: string;
  chainId: UintLike;
  verifyingContract: string;
}

/** Typed data ready for `eth_signTypedData_v4` / viem `signTypedData` (uints as decimal strings). */
export interface SweepTypedData {
  domain: { name: string; version: string; chainId: string; verifyingContract: string };
  primaryType: string;
  types: Record<string, Eip712TypeField[]>;
  message: Record<string, string>;
  /** `keccak256(0x1901 || domainSeparator || hashStruct(message))`: what the key signs. */
  digest: Hex;
}

export interface Sweep3009Params {
  /** The token's domain; its `chainId` is the chain the sweep runs on. */
  tokenDomain: SweepTokenDomain;
  /** Your pinned StealthSweeper on that chain. */
  sweeper: string;
  /** The stealth address `P'`. */
  from: string;
  value: UintLike;
  validAfter: UintLike;
  validBefore: UintLike;
  terms: SweepTerms;
}

export interface SweepTermsParams {
  chainId: UintLike;
  /** Your pinned StealthSweeper on that chain. */
  sweeper: string;
  from: string;
  value: UintLike;
  deadline: UintLike;
  /** The sweeper's `permitNonces(from)`, read from chain. */
  nonce: UintLike;
  terms: SweepTerms;
}

export interface SweepPermitParams {
  tokenDomain: SweepTokenDomain;
  sweeper: string;
  from: string;
  value: UintLike;
  deadline: UintLike;
  /** The token's `nonces(from)` (EIP-2612), read from chain. */
  permitNonce: UintLike;
}

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

function address(value: string, field: string): string {
  if (typeof value !== "string" || !EVM_ADDRESS.test(value)) {
    throw new Error(`${field} must be a 20-byte 0x address, got ${JSON.stringify(value)}`);
  }
  return ethers.getAddress(value.toLowerCase());
}

function uint256(value: UintLike, field: string): bigint {
  const v = parseUint(value, field);
  if (v > UINT256_MAX) throw new Error(`${field} exceeds uint256`);
  return v;
}

function bytes(value: string, field: string): string {
  if (typeof value !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(value)) {
    throw new Error(`${field} must be 0x-hex bytes, got ${JSON.stringify(value)}`);
  }
  return value.toLowerCase();
}

interface NormalTerms {
  token: string;
  recipient: string;
  hook: string;
  hookData: string;
  maxFee: bigint;
  relayer: string;
}

function normalTerms(terms: SweepTerms): NormalTerms {
  if (terms === null || typeof terms !== "object") throw new Error("terms must be an object");
  return {
    token: address(terms.token, "terms.token"),
    recipient: address(terms.recipient, "terms.recipient"),
    hook: address(terms.hook, "terms.hook"),
    hookData: bytes(terms.hookData, "terms.hookData"),
    maxFee: uint256(terms.maxFee, "terms.maxFee"),
    relayer: address(terms.relayer, "terms.relayer"),
  };
}

function domainSeparator(
  name: string,
  version: string,
  chainId: bigint,
  verifyingContract: string,
): Hex {
  return keccak(
    coder.encode(
      ["bytes32", "bytes32", "bytes32", "uint256", "address"],
      [EIP712_DOMAIN_TYPEHASH, ethers.id(name), ethers.id(version), chainId, verifyingContract],
    ),
  );
}

function chainIdOf(value: UintLike, field: string): bigint {
  const v = uint256(value, field);
  if (v === 0n) throw new Error(`${field} must be a positive chain id`);
  return v;
}

function tokenDomainOf(d: SweepTokenDomain) {
  if (d === null || typeof d !== "object") throw new Error("tokenDomain must be an object");
  if (typeof d.name !== "string" || d.name === "") throw new Error("tokenDomain.name is empty");
  if (typeof d.version !== "string" || d.version === "") {
    throw new Error("tokenDomain.version is empty");
  }
  return {
    name: d.name,
    version: d.version,
    chainId: chainIdOf(d.chainId, "tokenDomain.chainId"),
    verifyingContract: address(d.verifyingContract, "tokenDomain.verifyingContract"),
  };
}

function signDigest(privateKey: string, digest: Hex): Hex {
  const key = assertValidPrivateKey(privateKey, "privateKey");
  return new ethers.SigningKey(key).sign(digest).serialized as Hex;
}

// ---------------------------------------------------------------------------
// Hashes
// ---------------------------------------------------------------------------

/**
 * `SweepHashes.sweepNonce`: the ERC-3009 `nonce` for `sweep3009`. Binds the chain, the
 * sweeper and every `terms` field (`hookData` by its keccak), so a relayer that changes the
 * recipient, fee cap, hook or relayer presents an authorization the token rejects.
 */
export function computeSweepNonce(chainId: UintLike, sweeper: string, terms: SweepTerms): Hex {
  const t = normalTerms(terms);
  return keccak(
    coder.encode(
      [
        "bytes32",
        "uint256",
        "address",
        "address",
        "address",
        "address",
        "bytes32",
        "uint256",
        "address",
      ],
      [
        SWEEP3009_TYPEHASH,
        chainIdOf(chainId, "chainId"),
        address(sweeper, "sweeper"),
        t.token,
        t.recipient,
        t.hook,
        keccak(t.hookData),
        t.maxFee,
        t.relayer,
      ],
    ),
  );
}

/** `SweepHashes.sweepTermsHash`: EIP-712 `hashStruct(SweepTerms)`. */
export function computeSweepTermsHash(p: Omit<SweepTermsParams, "chainId" | "sweeper">): Hex {
  const t = normalTerms(p.terms);
  return keccak(
    coder.encode(
      [
        "bytes32",
        "address",
        "address",
        "uint256",
        "uint256",
        "address",
        "address",
        "bytes32",
        "uint256",
        "address",
        "uint256",
      ],
      [
        SWEEP_TERMS_TYPEHASH,
        address(p.from, "from"),
        t.token,
        uint256(p.value, "value"),
        uint256(p.deadline, "deadline"),
        t.recipient,
        t.hook,
        keccak(t.hookData),
        t.maxFee,
        t.relayer,
        uint256(p.nonce, "nonce"),
      ],
    ),
  );
}

/** The StealthSweeper EIP-712 domain separator (`DOMAIN_SEPARATOR()` on chain). */
export function computeSweeperDomainSeparator(chainId: UintLike, sweeper: string): Hex {
  return domainSeparator(
    STEALTH_SWEEPER_DOMAIN_NAME,
    STEALTH_SWEEPER_DOMAIN_VERSION,
    chainIdOf(chainId, "chainId"),
    address(sweeper, "sweeper"),
  );
}

// ---------------------------------------------------------------------------
// Typed data (encode only)
// ---------------------------------------------------------------------------

/**
 * The token-domain `ReceiveWithAuthorization` `P'` signs for `sweep3009`: `to` is the
 * sweeper and `nonce` is `computeSweepNonce` over the token domain's chain. Refuses a token
 * domain that does not name `terms.token`. Encodes only; `signSweep3009` adds the policy.
 */
export function buildSweep3009TypedData(p: Sweep3009Params): SweepTypedData & { sweepNonce: Hex } {
  const domain = tokenDomainOf(p.tokenDomain);
  const terms = normalTerms(p.terms);
  if (domain.verifyingContract !== terms.token) {
    throw new Error(
      `tokenDomain.verifyingContract ${domain.verifyingContract} is not terms.token ${terms.token}`,
    );
  }
  const sweeper = address(p.sweeper, "sweeper");
  const from = address(p.from, "from");
  const value = uint256(p.value, "value");
  const validAfter = uint256(p.validAfter, "validAfter");
  const validBefore = uint256(p.validBefore, "validBefore");
  const sweepNonce = computeSweepNonce(domain.chainId, sweeper, p.terms);
  const structHash = keccak(
    coder.encode(
      ["bytes32", "address", "address", "uint256", "uint256", "uint256", "bytes32"],
      [
        RECEIVE_WITH_AUTHORIZATION_TYPEHASH,
        from,
        sweeper,
        value,
        validAfter,
        validBefore,
        sweepNonce,
      ],
    ),
  );
  const separator = domainSeparator(
    domain.name,
    domain.version,
    domain.chainId,
    domain.verifyingContract,
  );
  return {
    domain: {
      name: domain.name,
      version: domain.version,
      chainId: domain.chainId.toString(),
      verifyingContract: domain.verifyingContract,
    },
    primaryType: "ReceiveWithAuthorization",
    types: RECEIVE_WITH_AUTHORIZATION_TYPES,
    message: {
      from,
      to: sweeper,
      value: value.toString(),
      validAfter: validAfter.toString(),
      validBefore: validBefore.toString(),
      nonce: sweepNonce,
    },
    digest: typedDigest(separator, structHash),
    sweepNonce,
  };
}

/** The `SweepTerms` `P'` signs for `sweepPermit`, under the sweeper's own domain. */
export function buildSweepTermsTypedData(p: SweepTermsParams): SweepTypedData {
  const chainId = chainIdOf(p.chainId, "chainId");
  const sweeper = address(p.sweeper, "sweeper");
  const t = normalTerms(p.terms);
  const message = {
    from: address(p.from, "from"),
    token: t.token,
    value: uint256(p.value, "value").toString(),
    deadline: uint256(p.deadline, "deadline").toString(),
    recipient: t.recipient,
    hook: t.hook,
    hookData: t.hookData,
    maxFee: t.maxFee.toString(),
    relayer: t.relayer,
    nonce: uint256(p.nonce, "nonce").toString(),
  };
  return {
    domain: {
      name: STEALTH_SWEEPER_DOMAIN_NAME,
      version: STEALTH_SWEEPER_DOMAIN_VERSION,
      chainId: chainId.toString(),
      verifyingContract: sweeper,
    },
    primaryType: "SweepTerms",
    types: SWEEP_TERMS_TYPES,
    message,
    digest: typedDigest(computeSweeperDomainSeparator(chainId, sweeper), computeSweepTermsHash(p)),
  };
}

/** The token's EIP-2612 `Permit` for `sweepPermit`: `spender` is the sweeper. */
export function buildSweepPermitTypedData(p: SweepPermitParams): SweepTypedData {
  const domain = tokenDomainOf(p.tokenDomain);
  const owner = address(p.from, "from");
  const spender = address(p.sweeper, "sweeper");
  const value = uint256(p.value, "value");
  const nonce = uint256(p.permitNonce, "permitNonce");
  const deadline = uint256(p.deadline, "deadline");
  const structHash = keccak(
    coder.encode(
      ["bytes32", "address", "address", "uint256", "uint256", "uint256"],
      [PERMIT_TYPEHASH, owner, spender, value, nonce, deadline],
    ),
  );
  return {
    domain: {
      name: domain.name,
      version: domain.version,
      chainId: domain.chainId.toString(),
      verifyingContract: domain.verifyingContract,
    },
    primaryType: "Permit",
    types: EIP2612_PERMIT_TYPES,
    message: {
      owner,
      spender,
      value: value.toString(),
      nonce: nonce.toString(),
      deadline: deadline.toString(),
    },
    digest: typedDigest(
      domainSeparator(domain.name, domain.version, domain.chainId, domain.verifyingContract),
      structHash,
    ),
  };
}

// ---------------------------------------------------------------------------
// AnnounceHook
// ---------------------------------------------------------------------------

/** AnnounceHook `hookData`: `abi.encode(uint256 schemeId, bytes ephemeralPubKey, uint8 viewTag)`. */
export function encodeAnnounceHookData(p: {
  schemeId: UintLike;
  ephemeralPubKey: string;
  viewTag: number;
}): Hex {
  if (!Number.isInteger(p.viewTag) || p.viewTag < 0 || p.viewTag > 255) {
    throw new Error(`viewTag ${p.viewTag} is not a byte`);
  }
  if (
    typeof p.ephemeralPubKey !== "string" ||
    !/^0x0[23][0-9a-fA-F]{64}$/.test(p.ephemeralPubKey)
  ) {
    throw new Error("ephemeralPubKey must be a 33-byte compressed secp256k1 point");
  }
  return coder.encode(
    ["uint256", "bytes", "uint8"],
    [uint256(p.schemeId, "schemeId"), p.ephemeralPubKey.toLowerCase(), p.viewTag],
  ) as Hex;
}

/** Inverse of `encodeAnnounceHookData`; refuses anything that does not re-encode to itself. */
export function decodeAnnounceHookData(hookData: string): {
  schemeId: bigint;
  ephemeralPubKey: Hex;
  viewTag: number;
} {
  const data = bytes(hookData, "hookData");
  let decoded: ethers.Result;
  try {
    decoded = coder.decode(["uint256", "bytes", "uint8"], data);
  } catch {
    throw new Error("hookData is not abi.encode(uint256, bytes, uint8)");
  }
  const out = {
    schemeId: decoded[0] as bigint,
    ephemeralPubKey: (decoded[1] as string).toLowerCase() as Hex,
    viewTag: Number(decoded[2]),
  };
  if (encodeAnnounceHookData(out) !== data) {
    throw new Error("hookData is not the canonical AnnounceHook encoding");
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pins and bounds
// ---------------------------------------------------------------------------

/**
 * StealthSweeper contracts a stealth key may sign for, PER CHAIN. The sweeper is the
 * `to` of a `sweep3009` authorization and the `spender` of a `sweepPermit` permit: a key
 * that signs for another contract hands it the whole payout, whatever the terms say. So,
 * like `@xochi/client` `TRUSTED_7702_DELEGATES`, this is a build-time trust anchor and is
 * never read from `/xochi/claim/sweep/quote` or any other server answer.
 *
 * EMPTY: StealthSweeper (Riddler #1602) is not deployed on any chain, so every signing
 * call refuses. An entry lands only in a reviewed PR that records the deployment's on-chain
 * evidence beside it (address, runtime codehash against the audited build, `DOMAIN_SEPARATOR()`
 * and `sweepNonce` checked against `@xochi/spec` `sweep/*.json`). The golden test in
 * `test/stealth-sweep-vectors.test.ts` holds the list to exactly what was reviewed.
 */
export const TRUSTED_STEALTH_SWEEPERS: Readonly<Record<number, readonly string[]>> = Object.freeze(
  {},
);

/** Whether `sweeper` is a trusted StealthSweeper on `chainId`. Case-insensitive; fails closed. */
export function isTrustedStealthSweeper(
  sweeper: string | undefined | null,
  chainId: UintLike | undefined | null,
  trusted: Readonly<Record<number, readonly string[]>> = TRUSTED_STEALTH_SWEEPERS,
): boolean {
  if (typeof sweeper !== "string" || !EVM_ADDRESS.test(sweeper) || chainId == null) return false;
  const id = uintSpellingOrUndefined(chainId);
  if (id === undefined || id === 0n || id > BigInt(Number.MAX_SAFE_INTEGER)) return false;
  const list = Object.prototype.hasOwnProperty.call(trusted, Number(id))
    ? trusted[Number(id)]
    : undefined;
  return (list ?? []).some(
    (a) => typeof a === "string" && a.toLowerCase() === sweeper.toLowerCase(),
  );
}

function uintSpellingOrUndefined(value: UintLike): bigint | undefined {
  try {
    return parseUint(value, "chainId");
  } catch {
    return undefined;
  }
}

/**
 * Hard ceiling on `maxFee`, in basis points of `value`, whatever cap the caller passes.
 * 500 = 5%: above that the claim costs more than a twentieth of the payout, which is a quote to
 * refuse rather than sign (a `relayer = 0` authorization lets anyone take the whole cap).
 */
export const MAX_SWEEP_FEE_BPS = 500n;

/**
 * The longest a signed sweep may stay valid: `validBefore` (3009) or `deadline` (permit) at
 * most this many seconds after now. A refused or abandoned authorization is still live on
 * chain until then (cancelling it needs gas the stealth address does not have), so the
 * window is minutes, not the quote's suggestion.
 */
export const MAX_SWEEP_VALIDITY_SECONDS = 1800n;

// ---------------------------------------------------------------------------
// Pre-sign policy
// ---------------------------------------------------------------------------

/**
 * What the caller showed the user and decided, never values read from the quote. The
 * signers recompute the signed bytes from `recipient`, `maxFee` and `hook` and refuse on
 * any difference from `terms`.
 */
export interface SweepTermsExpectations {
  /** The recipient the UI showed: the user's choice, or a `restealthDestination`. */
  recipient: string;
  /** The fee cap the UI showed, in token units. `terms.maxFee` must equal it. */
  maxFee: UintLike;
  /** The hook the UI showed: zero for a plain transfer, or the AnnounceHook. */
  hook: string;
  /**
   * The most the caller accepts as a fee, in token units. `maxFee` must not exceed it, nor
   * `MAX_SWEEP_FEE_BPS` of `value`.
   */
  maxFeeCap: UintLike;
  /** Your pinned AnnounceHook on this chain. Required when `hook` is not zero. */
  announceHook?: string;
  /** When set, `terms.relayer` must equal it (zero for permissionless). */
  relayer?: string;
}

/** Options for the signers. Both default to the production values. */
export interface SweepSignOptions {
  /** Unix seconds; defaults to the clock. */
  nowSeconds?: UintLike;
  /** Tests and reviewed config only: replaces `TRUSTED_STEALTH_SWEEPERS`. Never a server value. */
  trustedSweepers?: Readonly<Record<number, readonly string[]>>;
}

/**
 * Refuses terms that would misdirect or strand funds, overpay, or that the venue refuses:
 * `value` > 0; `maxFee` < `value`, at most `maxFeeCap` and at most `MAX_SWEEP_FEE_BPS` of
 * `value`; a zero fee only with a named relayer (no one else would submit it); `recipient`,
 * `maxFee` and `hook` exactly as shown; a non-zero `recipient` that is not the token; with no
 * hook, empty `hookData`; with a hook, the caller's pinned AnnounceHook, never also the
 * recipient, and canonical scheme-1 `hookData` over an on-curve ephemeral key; and, when
 * given, the expected relayer.
 */
export function assertSweepTerms(
  value: UintLike,
  terms: SweepTerms,
  expect: SweepTermsExpectations,
): void {
  const v = uint256(value, "value");
  const t = normalTerms(terms);
  if (v === 0n) throw new Error("value must be positive");
  if (t.maxFee >= v) {
    throw new Error(`terms.maxFee ${t.maxFee} is not below value ${v}: the fee could take it all`);
  }
  const cap = uint256(expect.maxFeeCap, "maxFeeCap");
  if (t.maxFee > cap) throw new Error(`terms.maxFee ${t.maxFee} exceeds your cap ${cap}`);
  if (t.maxFee * 10_000n > v * MAX_SWEEP_FEE_BPS) {
    throw new Error(
      `terms.maxFee ${t.maxFee} exceeds MAX_SWEEP_FEE_BPS (${MAX_SWEEP_FEE_BPS} bps) of value ${v}`,
    );
  }
  if (t.maxFee === 0n && t.relayer === ZERO_ADDRESS) {
    throw new Error("a zero-fee sweep must name its relayer (relayer_mismatch otherwise)");
  }
  if (t.recipient === ZERO_ADDRESS) throw new Error("terms.recipient is the zero address");
  if (t.recipient !== address(expect.recipient, "shown recipient")) {
    throw new Error(`terms.recipient ${t.recipient} is not the recipient you showed`);
  }
  if (t.maxFee !== uint256(expect.maxFee, "shown maxFee")) {
    throw new Error(`terms.maxFee ${t.maxFee} is not the fee cap you showed`);
  }
  if (t.hook !== address(expect.hook, "shown hook")) {
    throw new Error(`terms.hook ${t.hook} is not the hook you showed`);
  }
  if (t.recipient === t.token) throw new Error("terms.recipient is the token contract");
  if (t.hook === ZERO_ADDRESS) {
    if (t.hookData !== "0x") throw new Error("terms.hookData must be empty without a hook");
  } else {
    if (expect.announceHook === undefined) {
      throw new Error("terms.hook is set but no AnnounceHook pin was given");
    }
    if (t.hook !== address(expect.announceHook, "announceHook pin")) {
      throw new Error(`terms.hook ${t.hook} is not your pinned AnnounceHook`);
    }
    if (t.recipient === t.hook) throw new Error("terms.recipient is the hook");
    const decoded = decodeAnnounceHookData(t.hookData);
    if (decoded.schemeId !== 1n) {
      throw new Error(`hookData schemeId ${decoded.schemeId} is not 1 (secp256k1 with view tags)`);
    }
    try {
      secp256k1.ProjectivePoint.fromHex(decoded.ephemeralPubKey.slice(2));
    } catch {
      throw new Error("hookData ephemeralPubKey is not on secp256k1");
    }
  }
  if (expect.relayer !== undefined && t.relayer !== address(expect.relayer, "expected relayer")) {
    throw new Error(`terms.relayer ${t.relayer} is not the expected relayer`);
  }
}

/** The terms rebuilt from what the UI showed, over the signed token, hookData and relayer. */
function shownTerms(terms: SweepTerms, expect: SweepTermsExpectations): SweepTerms {
  return { ...terms, recipient: expect.recipient, maxFee: expect.maxFee, hook: expect.hook };
}

function nowOf(opts: SweepSignOptions): bigint {
  return opts.nowSeconds === undefined
    ? BigInt(Math.floor(Date.now() / 1000))
    : parseUint(opts.nowSeconds, "nowSeconds");
}

function assertExpiry(expiry: UintLike, field: string, now: bigint): void {
  const e = uint256(expiry, field);
  if (e <= now) throw new Error(`${field} ${e} has passed`);
  if (e - now > MAX_SWEEP_VALIDITY_SECONDS) {
    throw new Error(
      `${field} ${e} is more than MAX_SWEEP_VALIDITY_SECONDS (${MAX_SWEEP_VALIDITY_SECONDS}) from now`,
    );
  }
}

function assertSweeper(
  chainId: bigint,
  sweeper: string,
  terms: SweepTerms,
  opts: SweepSignOptions,
): void {
  if (
    !isTrustedStealthSweeper(sweeper, chainId, opts.trustedSweepers ?? TRUSTED_STEALTH_SWEEPERS)
  ) {
    throw new Error(`sweeper ${sweeper} is not a trusted StealthSweeper on chain ${chainId}`);
  }
  if (address(terms.recipient, "terms.recipient") === address(sweeper, "sweeper")) {
    throw new Error("terms.recipient is the sweeper");
  }
}

// ---------------------------------------------------------------------------
// Signing
// ---------------------------------------------------------------------------

/**
 * Signs the `sweep3009` authorization with the stealth key. Refuses unless the sweeper is
 * in `TRUSTED_STEALTH_SWEEPERS` for the token domain's chain, `assertSweepTerms` passes,
 * the nonce recomputed from the shown recipient, fee and hook equals the one signed,
 * `validAfter < validBefore`, `validBefore` lies within `MAX_SWEEP_VALIDITY_SECONDS` of
 * now, and the key is `from`'s.
 */
export function signSweep3009(
  privateKey: string,
  params: Sweep3009Params,
  expect: SweepTermsExpectations,
  opts: SweepSignOptions = {},
): { typedData: SweepTypedData & { sweepNonce: Hex }; signature: Hex } {
  const domain = tokenDomainOf(params.tokenDomain);
  assertSweeper(domain.chainId, params.sweeper, params.terms, opts);
  assertSweepTerms(params.value, params.terms, expect);
  if (uint256(params.validBefore, "validBefore") <= uint256(params.validAfter, "validAfter")) {
    throw new Error("validBefore must be after validAfter");
  }
  assertExpiry(params.validBefore, "validBefore", nowOf(opts));
  assertKeyIsFrom(privateKey, params.from);
  const typedData = buildSweep3009TypedData(params);
  const shown = computeSweepNonce(domain.chainId, params.sweeper, shownTerms(params.terms, expect));
  if (shown !== typedData.sweepNonce) {
    throw new Error("the signed nonce does not match the terms you showed");
  }
  return { typedData, signature: signDigest(privateKey, typedData.digest) };
}

/**
 * Signs both `sweepPermit` messages with the stealth key: the token `Permit` (spender =
 * sweeper) and `SweepTerms`, over one `value` and `deadline`. The same refusals as
 * `signSweep3009`, with the `SweepTerms` digest recomputed from the shown terms and
 * `deadline` held to `MAX_SWEEP_VALIDITY_SECONDS`.
 */
export function signSweepPermit(
  privateKey: string,
  params: SweepPermitParams & { termsNonce: UintLike; terms: SweepTerms },
  expect: SweepTermsExpectations,
  opts: SweepSignOptions = {},
): {
  permit: SweepTypedData;
  permitSignature: Hex;
  sweepTerms: SweepTypedData;
  termsSignature: Hex;
} {
  const domain = tokenDomainOf(params.tokenDomain);
  assertSweeper(domain.chainId, params.sweeper, params.terms, opts);
  assertSweepTerms(params.value, params.terms, expect);
  if (domain.verifyingContract !== address(params.terms.token, "terms.token")) {
    throw new Error(
      `tokenDomain.verifyingContract ${domain.verifyingContract} is not terms.token ${params.terms.token}`,
    );
  }
  assertExpiry(params.deadline, "deadline", nowOf(opts));
  assertKeyIsFrom(privateKey, params.from);
  const permit = buildSweepPermitTypedData(params);
  const termsParams = {
    chainId: domain.chainId,
    sweeper: params.sweeper,
    from: params.from,
    value: params.value,
    deadline: params.deadline,
    nonce: params.termsNonce,
  };
  const sweepTerms = buildSweepTermsTypedData({ ...termsParams, terms: params.terms });
  const shown = buildSweepTermsTypedData({
    ...termsParams,
    terms: shownTerms(params.terms, expect),
  });
  if (shown.digest !== sweepTerms.digest) {
    throw new Error("the signed SweepTerms do not match the terms you showed");
  }
  return {
    permit,
    permitSignature: signDigest(privateKey, permit.digest),
    sweepTerms,
    termsSignature: signDigest(privateKey, sweepTerms.digest),
  };
}

function assertKeyIsFrom(privateKey: string, from: string): void {
  const key = assertValidPrivateKey(privateKey, "privateKey");
  if (ethers.computeAddress(key) !== address(from, "from")) {
    throw new Error("privateKey is not from's key");
  }
}

// ---------------------------------------------------------------------------
// Relayer request bodies (POST /xochi/claim/sweep; SPEC §3.9)
// ---------------------------------------------------------------------------

function wireTerms(terms: SweepTerms) {
  const t = normalTerms(terms);
  return {
    token: t.token,
    recipient: t.recipient,
    hook: t.hook,
    hook_data: t.hookData,
    max_fee: t.maxFee.toString(),
    relayer: t.relayer,
  };
}

/** The `POST /xochi/claim/sweep` body for a signed `sweep3009`. */
export function sweep3009RequestBody(params: Sweep3009Params, signature: string) {
  const domain = tokenDomainOf(params.tokenDomain);
  return {
    chain_id: Number(domain.chainId),
    kind: "sweep3009" as const,
    sweeper: address(params.sweeper, "sweeper"),
    from: address(params.from, "from"),
    value: uint256(params.value, "value").toString(),
    valid_after: uint256(params.validAfter, "validAfter").toString(),
    valid_before: uint256(params.validBefore, "validBefore").toString(),
    terms: wireTerms(params.terms),
    signature: bytes(signature, "signature"),
  };
}

/** The `POST /xochi/claim/sweep` body for a signed `sweepPermit`. */
export function sweepPermitRequestBody(
  params: SweepPermitParams & { terms: SweepTerms },
  permitSignature: string,
  termsSignature: string,
) {
  const domain = tokenDomainOf(params.tokenDomain);
  const permitSig = bytes(permitSignature, "permitSignature");
  if (permitSig.length !== 132) throw new Error("permitSignature must be 65 bytes");
  return {
    chain_id: Number(domain.chainId),
    kind: "sweep_permit" as const,
    sweeper: address(params.sweeper, "sweeper"),
    from: address(params.from, "from"),
    value: uint256(params.value, "value").toString(),
    deadline: uint256(params.deadline, "deadline").toString(),
    permit_nonce: uint256(params.permitNonce, "permitNonce").toString(),
    terms: wireTerms(params.terms),
    permit_signature: permitSig,
    terms_signature: bytes(termsSignature, "termsSignature"),
  };
}
