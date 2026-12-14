#!/usr/bin/env node
// Generates the StealthSweeper signed-message vectors (Riddler item 417; SPEC §2.7):
//
//   stealth_sweep_3009.json           sweepNonce, and the token-domain ERC-3009
//                                     ReceiveWithAuthorization the stealth key signs for sweep3009
//   stealth_sweep_terms.json          EIP-712 SweepTerms under the sweeper's domain (sweepPermit)
//   stealth_sweep_announce_hook.json  AnnounceHook hookData and the ERC-5564 metadata it announces
//
// The cases and computations are those of Riddler's `contracts/stealth-sweeper/vectors/
// generate.mjs` (Riddler 7e6309ed8, #1602), moved here so the spec owns them; Riddler
// re-vendors the files from `packages/spec/sweep/` byte for byte. The three files were first
// written by that script, and this one reproduces them byte for byte, `description` strings
// included, until Riddler re-vendors. sha256 of Riddler's copies at 7e6309ed8 and bbf0de37a:
//   stealth_sweep_3009.json           23a557c18a80312ee7b79a4501a7ae1325becb88ae73367c65b3ca58ed02642b
//   stealth_sweep_terms.json          6cda60982207e5d52778ebd39d2088f15bfdc9584081d03d11e15adffd9812f8
//   stealth_sweep_announce_hook.json  47eead7c627b2efac4870c53191763c44dd71018778a3be2bc5750c9987052ee
//
// INDEPENDENT OF @xochi/signer and of the contract: every value is ethers (TypedDataEncoder,
// AbiCoder, Wallet). @xochi/signer's `stealth-sweep.ts` and the Solidity `SweepHashes` are
// graded against the committed JSON, so a match is agreement between implementations.
// Signer keys are PUBLIC Hardhat/Anvil test keys: never fund them.
//
// Run: npm run generate:sweep -w @xochi/spec   (SPEC_VECTORS_DIR overrides the output dir)

import path from "path";
import { fileURLToPath } from "url";
import {
  AbiCoder,
  keccak256,
  Signature,
  solidityPacked,
  toUtf8Bytes,
  TypedDataEncoder,
  Wallet,
} from "ethers";

import {
  arr,
  HARDHAT_TEST_KEYS,
  HEX32,
  obj,
  outDir,
  SIG_ECDSA,
  STR,
  UINT,
  writeVectors,
} from "../conformance/_lib.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = outDir(HERE);
const abi = AbiCoder.defaultAbiCoder();

const KEYS = [HARDHAT_TEST_KEYS[0], HARDHAT_TEST_KEYS[1]] as const;

const SWEEP3009_TYPE =
  "StealthSweeper/v1/Sweep3009(uint256 chainId,address sweeper,address token,address recipient,address hook,bytes hookData,uint256 maxFee,address relayer)";
const SWEEP3009_TYPEHASH = keccak256(toUtf8Bytes(SWEEP3009_TYPE));

const RWA_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

const SWEEP_TERMS_TYPES = {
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

const ZERO = "0x0000000000000000000000000000000000000000";
const SWEEPER = "0x5555555555555555555555555555555555555555";
const HOOK = "0x6666666666666666666666666666666666666666";
const RELAYER = "0x7777777777777777777777777777777777777777";
const RECIPIENT = "0x1111111111111111111111111111111111111111";
const MAX = (2n ** 256n - 1n).toString();

// Token domains as FiatToken v2.2 defines them (name, version "2"). Fixture data, not a claim
// about a chain: Riddler's fork suite reads the live domain.
type Domain = { name: string; version: string; chainId: string; verifyingContract: string };
const USDC_BASE: Domain = {
  name: "USD Coin",
  version: "2",
  chainId: "8453",
  verifyingContract: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
};
const EURC_MAINNET: Domain = {
  name: "EURC",
  version: "2",
  chainId: "1",
  verifyingContract: "0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c",
};
const USDC_ARB: Domain = {
  name: "USD Coin",
  version: "2",
  chainId: "42161",
  verifyingContract: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
};

const announceHookData = (schemeId: number, ephemeralPubKey: string, viewTag: number): string =>
  abi.encode(["uint256", "bytes", "uint8"], [schemeId, ephemeralPubKey, viewTag]);
const EPHEMERAL = "0x02a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

const sign = (key: string, digest: string): string =>
  Signature.from(new Wallet(key).signingKey.sign(digest)).serialized;

type Terms = {
  token: string;
  recipient: string;
  hook: string;
  hookData: string;
  maxFee: string;
  relayer: string;
};

// --- sweep3009 ---------------------------------------------------------------------------

const CASES_3009: {
  name: string;
  domain: Domain;
  sweeper: string;
  terms: Terms;
  value: string;
  validAfter: string;
  validBefore: string;
  key: string;
}[] = [
  {
    name: "plain-subsidised-base-usdc",
    domain: USDC_BASE,
    sweeper: SWEEPER,
    terms: {
      token: USDC_BASE.verifyingContract,
      recipient: RECIPIENT,
      hook: ZERO,
      hookData: "0x",
      maxFee: "0",
      relayer: RELAYER,
    },
    value: "100000000",
    validAfter: "0",
    validBefore: "1900000000",
    key: KEYS[0],
  },
  {
    name: "plain-fee-paying-permissionless-base-usdc",
    domain: USDC_BASE,
    sweeper: SWEEPER,
    terms: {
      token: USDC_BASE.verifyingContract,
      recipient: RECIPIENT,
      hook: ZERO,
      hookData: "0x",
      maxFee: "25000",
      relayer: ZERO,
    },
    value: "100000000",
    validAfter: "0",
    validBefore: "1900000000",
    key: KEYS[0],
  },
  {
    name: "announce-hook-mainnet-eurc",
    domain: EURC_MAINNET,
    sweeper: SWEEPER,
    terms: {
      token: EURC_MAINNET.verifyingContract,
      recipient: RECIPIENT,
      hook: HOOK,
      hookData: announceHookData(1, EPHEMERAL, 0x99),
      maxFee: "1500000",
      relayer: ZERO,
    },
    value: "250000000",
    validAfter: "1800000000",
    validBefore: "1800003600",
    key: KEYS[1],
  },
  {
    name: "arbitrum-usdc-max-values",
    domain: USDC_ARB,
    sweeper: "0x9A676e781A523b5d0C0e43731313A708CB607508",
    terms: {
      token: USDC_ARB.verifyingContract,
      recipient: "0xffffffffffffffffffffffffffffffffffffffff",
      hook: ZERO,
      hookData: "0x",
      maxFee: MAX,
      relayer: ZERO,
    },
    value: MAX,
    validAfter: "0",
    validBefore: MAX,
    key: KEYS[1],
  },
];

const sweepNonce = (chainId: string, sweeper: string, t: Terms): string =>
  keccak256(
    abi.encode(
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
        chainId,
        sweeper,
        t.token,
        t.recipient,
        t.hook,
        keccak256(t.hookData),
        t.maxFee,
        t.relayer,
      ],
    ),
  );

const vectors3009 = CASES_3009.map((c) => {
  const from = new Wallet(c.key).address;
  const nonce = sweepNonce(c.domain.chainId, c.sweeper, c.terms);
  const message = {
    from,
    to: c.sweeper,
    value: c.value,
    validAfter: c.validAfter,
    validBefore: c.validBefore,
    nonce,
  };
  const digest = TypedDataEncoder.hash(c.domain, RWA_TYPES, message);
  return {
    name: c.name,
    chainId: c.domain.chainId,
    sweeper: c.sweeper,
    terms: c.terms,
    expected_sweep_nonce: nonce,
    token_domain: c.domain,
    from,
    value: c.value,
    validAfter: c.validAfter,
    validBefore: c.validBefore,
    expected_token_domain_separator: TypedDataEncoder.hashDomain(c.domain),
    expected_struct_hash: TypedDataEncoder.from(RWA_TYPES).hash(message),
    expected_digest: digest,
    signer_private_key: c.key,
    expected_signature: sign(c.key, digest),
  };
});

// --- sweepPermit SweepTerms --------------------------------------------------------------

const CASES_TERMS: {
  name: string;
  chainId: string;
  sweeper: string;
  terms: Terms;
  value: string;
  deadline: string;
  nonce: string;
  key: string;
}[] = [
  {
    name: "plain-base",
    chainId: "8453",
    sweeper: SWEEPER,
    terms: {
      token: USDC_BASE.verifyingContract,
      recipient: RECIPIENT,
      hook: ZERO,
      hookData: "0x",
      maxFee: "25000",
      relayer: ZERO,
    },
    value: "100000000",
    deadline: "1900000000",
    nonce: "0",
    key: KEYS[0],
  },
  {
    name: "relayer-bound-second-nonce",
    chainId: "8453",
    sweeper: SWEEPER,
    terms: {
      token: USDC_BASE.verifyingContract,
      recipient: RECIPIENT,
      hook: ZERO,
      hookData: "0x",
      maxFee: "0",
      relayer: RELAYER,
    },
    value: "5000000",
    deadline: "1900000000",
    nonce: "1",
    key: KEYS[0],
  },
  {
    name: "announce-hook-mainnet",
    chainId: "1",
    sweeper: "0x9A676e781A523b5d0C0e43731313A708CB607508",
    terms: {
      token: EURC_MAINNET.verifyingContract,
      recipient: RECIPIENT,
      hook: HOOK,
      hookData: announceHookData(1, EPHEMERAL, 0x00),
      maxFee: "1500000",
      relayer: ZERO,
    },
    value: "250000000",
    deadline: "1800003600",
    nonce: "7",
    key: KEYS[1],
  },
];

const vectorsTerms = CASES_TERMS.map((c) => {
  const from = new Wallet(c.key).address;
  const domain = {
    name: "StealthSweeper",
    version: "1",
    chainId: c.chainId,
    verifyingContract: c.sweeper,
  };
  const message = { from, ...c.terms, value: c.value, deadline: c.deadline, nonce: c.nonce };
  const digest = TypedDataEncoder.hash(domain, SWEEP_TERMS_TYPES, message);
  return {
    name: c.name,
    chainId: c.chainId,
    sweeper: c.sweeper,
    from,
    value: c.value,
    deadline: c.deadline,
    nonce: c.nonce,
    terms: c.terms,
    expected_domain_separator: TypedDataEncoder.hashDomain(domain),
    expected_struct_hash: TypedDataEncoder.from(SWEEP_TERMS_TYPES).hash(message),
    expected_digest: digest,
    signer_private_key: c.key,
    expected_signature: sign(c.key, digest),
  };
});

// --- AnnounceHook ------------------------------------------------------------------------

const CASES_HOOK = [
  {
    name: "usdc-base-net-after-fee",
    schemeId: 1,
    ephemeralPubKey: EPHEMERAL,
    viewTag: 0x99,
    token: USDC_BASE.verifyingContract,
    net: "99975000",
  },
  {
    name: "view-tag-zero",
    schemeId: 1,
    ephemeralPubKey: EPHEMERAL,
    viewTag: 0,
    token: EURC_MAINNET.verifyingContract,
    net: "1",
  },
  {
    name: "view-tag-max-amount-max",
    schemeId: 1,
    ephemeralPubKey: EPHEMERAL,
    viewTag: 255,
    token: USDC_ARB.verifyingContract,
    net: MAX,
  },
];

const vectorsHook = CASES_HOOK.map((c) => ({
  ...c,
  expected_hook_data: announceHookData(c.schemeId, c.ephemeralPubKey, c.viewTag),
  expected_metadata: solidityPacked(
    ["uint8", "bytes4", "address", "uint256"],
    [c.viewTag, "0xa9059cbb", c.token, c.net],
  ),
}));

// --- Schemas -----------------------------------------------------------------------------
// Addresses keep the checksum spelling Riddler's bytes carry, so the pattern admits either case.

const ADDRESS = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" };
const BYTES = { type: "string", pattern: "^0x([0-9a-f]{2})*$" };
const TERMS = obj({
  token: ADDRESS,
  recipient: ADDRESS,
  hook: ADDRESS,
  hookData: BYTES,
  maxFee: UINT,
  relayer: ADDRESS,
});
const doc = (file: string, title: string, props: Record<string, unknown>) => ({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: `https://xochi.fi/spec/sweep/${file}.schema.json`,
  title: `@xochi/spec ${file}.json (${title})`,
  ...obj(props),
});

const SCHEMA_3009 = doc("stealth_sweep_3009", "StealthSweeper sweep3009", {
  description: STR,
  sweep3009_type: { const: SWEEP3009_TYPE },
  sweep3009_typehash: HEX32,
  vectors: arr(
    obj({
      name: STR,
      chainId: UINT,
      sweeper: ADDRESS,
      terms: TERMS,
      expected_sweep_nonce: HEX32,
      token_domain: obj({ name: STR, version: STR, chainId: UINT, verifyingContract: ADDRESS }),
      from: ADDRESS,
      value: UINT,
      validAfter: UINT,
      validBefore: UINT,
      expected_token_domain_separator: HEX32,
      expected_struct_hash: HEX32,
      expected_digest: HEX32,
      signer_private_key: HEX32,
      expected_signature: SIG_ECDSA,
    }),
  ),
});

const SCHEMA_TERMS = doc("stealth_sweep_terms", "StealthSweeper SweepTerms", {
  description: STR,
  domain: obj({ name: { const: "StealthSweeper" }, version: { const: "1" } }),
  sweep_terms_type: STR,
  sweep_terms_typehash: HEX32,
  vectors: arr(
    obj({
      name: STR,
      chainId: UINT,
      sweeper: ADDRESS,
      from: ADDRESS,
      value: UINT,
      deadline: UINT,
      nonce: UINT,
      terms: TERMS,
      expected_domain_separator: HEX32,
      expected_struct_hash: HEX32,
      expected_digest: HEX32,
      signer_private_key: HEX32,
      expected_signature: SIG_ECDSA,
    }),
  ),
});

const SCHEMA_HOOK = doc("stealth_sweep_announce_hook", "StealthSweeper AnnounceHook", {
  description: STR,
  vectors: arr(
    obj({
      name: STR,
      schemeId: { type: "integer", minimum: 0 },
      ephemeralPubKey: { type: "string", pattern: "^0x0[23][0-9a-f]{64}$" },
      viewTag: { type: "integer", minimum: 0, maximum: 255 },
      token: ADDRESS,
      net: UINT,
      expected_hook_data: BYTES,
      expected_metadata: { type: "string", pattern: "^0x[0-9a-f]{114}$" },
    }),
  ),
});

// --- Write -------------------------------------------------------------------------------

writeVectors(
  "stealth_sweep_3009.json",
  {
    description:
      "StealthSweeper.sweep3009: the sweepNonce bound into ERC-3009 ReceiveWithAuthorization(from, to = sweeper, value, validAfter, validBefore, nonce), and the token-domain digest the stealth key signs. Generated by contracts/stealth-sweeper/vectors/generate.mjs (ethers); never edit by hand. signer_private_key values are PUBLIC Hardhat/Anvil test keys.",
    sweep3009_type: SWEEP3009_TYPE,
    sweep3009_typehash: SWEEP3009_TYPEHASH,
    vectors: vectors3009,
  },
  { schema: SCHEMA_3009, dir: OUT },
);

const termsType = TypedDataEncoder.from(SWEEP_TERMS_TYPES).encodeType("SweepTerms");
writeVectors(
  "stealth_sweep_terms.json",
  {
    description:
      "StealthSweeper.sweepPermit: EIP-712 SweepTerms under the sweeper's domain (name StealthSweeper, version 1). Generated by contracts/stealth-sweeper/vectors/generate.mjs (ethers); never edit by hand. signer_private_key values are PUBLIC Hardhat/Anvil test keys.",
    domain: { name: "StealthSweeper", version: "1" },
    sweep_terms_type: termsType,
    sweep_terms_typehash: keccak256(toUtf8Bytes(termsType)),
    vectors: vectorsTerms,
  },
  { schema: SCHEMA_TERMS, dir: OUT },
);

writeVectors(
  "stealth_sweep_announce_hook.json",
  {
    description:
      "AnnounceHook: hookData = abi.encode(uint256 schemeId, bytes ephemeralPubKey, uint8 viewTag), and the ERC-5564 scheme-1 token metadata the hook announces for the NET amount (viewTag || 0xa9059cbb || token || net). Generated by contracts/stealth-sweeper/vectors/generate.mjs (ethers); never edit by hand.",
    vectors: vectorsHook,
  },
  { schema: SCHEMA_HOOK, dir: OUT },
);
