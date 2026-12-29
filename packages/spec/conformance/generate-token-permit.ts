#!/usr/bin/env node
// SPEC §3.10. Run npm run generate:token-permit to rebuild both files offline.
import { ethers } from "ethers";

import {
  ADDR,
  HARDHAT_TEST_KEYS,
  HEX32,
  SIG_ECDSA,
  STR,
  UINT,
  arr,
  obj,
  writeVectors,
} from "./_lib.js";

const key = new ethers.SigningKey(HARDHAT_TEST_KEYS[0]);
const owner = ethers.computeAddress(key).toLowerCase();
const spender = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const nonce = "0";
const deadline = "1800000000";
const maximum = ethers.MaxUint256.toString();

const standard = [
  { name: "owner", type: "address" },
  { name: "spender", type: "address" },
  { name: "value", type: "uint256" },
  { name: "nonce", type: "uint256" },
  { name: "deadline", type: "uint256" },
];
const dai = [
  { name: "holder", type: "address" },
  { name: "spender", type: "address" },
  { name: "nonce", type: "uint256" },
  { name: "expiry", type: "uint256" },
  { name: "allowed", type: "bool" },
];

type Form = "standard" | "chain_address" | "salted" | "dai";
type Token = [
  chain: number,
  symbol: string,
  decimals: number,
  address: string,
  form: Form,
  name?: string,
  version?: string,
  inferred?: boolean,
];
const tokens: Token[] = [
  [1, "EURC", 6, "0x1abaea1f7c830bd89acc67ec4af516284b1bc33c", "standard", "Euro Coin", "2"],
  [1, "PYUSD", 6, "0x6c3ea9036406852006290770bedfcaba0e23a0e8", "standard", "PayPal USD", "1"],
  [
    1,
    "EURe",
    18,
    "0x39b8b6385416f4ca36a20319f70d28621895279d",
    "standard",
    "Monerium EURe",
    "1",
    true,
  ],
  [10, "DAI", 18, "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1", "standard", "Dai Stablecoin", "2"],
  [8453, "EURC", 6, "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42", "standard", "EURC", "2"],
  [42161, "PYUSD", 6, "0x46850ad61c2b7d64d08c9c754f45254596696984", "standard", "PayPal USD", "1"],
  [
    42161,
    "EURe",
    18,
    "0x0c06ccf38114ddfc35e07427b9424adcca9f44f8",
    "standard",
    "Monerium EURe",
    "1",
    true,
  ],
  [
    42161,
    "DAI",
    18,
    "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1",
    "standard",
    "Dai Stablecoin",
    "2",
  ],
  [42161, "USDT", 6, "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", "standard", "USD₮0", "1", true],
  [
    42161,
    "USDC.e",
    6,
    "0xff970a61a04b1ca14834a43f5de4533ebddb5cc8",
    "standard",
    "USD Coin (Arb1)",
    "1",
    true,
  ],
  [4663, "USDG", 6, "0x5fc5360d0400a0fd4f2af552add042d716f1d168", "standard", "Global Dollar", "1"],
  [1, "ZCHF", 18, "0xb58e61c3098d85632df34eecfb899a1ed80921cb", "chain_address"],
  [137, "USDT", 6, "0xc2132d05d31c914a87c6611c10748aeb04b58e8f", "salted", "USDT0", "1"],
  [1, "DAI", 18, "0x6b175474e89094c44da98b954eedeac495271d0f", "dai", "Dai Stablecoin", "1"],
];

function invalidSignatures(sig: ethers.Signature, digest: string) {
  const other = new ethers.SigningKey(HARDHAT_TEST_KEYS[1]);
  return [
    { name: "parity_v", signature: ethers.concat([sig.r, sig.s, ethers.toBeHex(sig.yParity)]) },
    {
      name: "high_s",
      signature: ethers.concat([
        sig.r,
        ethers.toBeHex(ethers.N - BigInt(sig.s), 32),
        ethers.toBeHex(55 - sig.v),
      ]),
    },
    { name: "compact", signature: sig.compactSerialized },
    { name: "other_signer", signature: other.sign(digest).serialized },
  ];
}

function vector(
  [chainId, symbol, decimals, verifyingContract, form, name, version, inferred]: Token,
  unlimited = false,
) {
  const domain =
    form === "chain_address"
      ? { chainId, verifyingContract }
      : form === "salted"
        ? { name, version, verifyingContract, salt: ethers.toBeHex(chainId, 32) }
        : { name, version, chainId, verifyingContract };
  const permitted_amount = (10n ** BigInt(decimals)).toString();
  const value = unlimited || form === "dai" ? maximum : permitted_amount;
  const message =
    form === "dai"
      ? { holder: owner, spender, nonce, expiry: deadline, allowed: true }
      : { owner, spender, value, nonce, deadline };
  const encoder = ethers.TypedDataEncoder.from({ Permit: form === "dai" ? dai : standard });
  const digest = ethers.TypedDataEncoder.hash(domain, encoder.types, message);
  const sig = key.sign(digest);
  return {
    chain_id: chainId,
    token: verifyingContract,
    symbol,
    decimals,
    form,
    message_form: inferred || form === "chain_address" ? "inferred" : "confirmed",
    domain,
    domain_separator: ethers.TypedDataEncoder.hashDomain(domain),
    permitted_amount,
    message,
    type_hash: ethers.id(encoder.encodeType("Permit")),
    struct_hash: encoder.hash(message),
    digest,
    token_permit: { value, nonce, signature: sig.serialized },
    ...(chainId === 1 && symbol === "EURC" && !unlimited
      ? { invalid_signatures: invalidSignatures(sig, digest) }
      : {}),
  };
}
const vectors = tokens.map((token) => vector(token));
vectors.push(vector(tokens[0]!, true));

const chainId = { type: "integer", minimum: 1 };
const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "token-permit",
  ...obj({
    description: STR,
    private_key_note: STR,
    vectors: arr(
      obj(
        {
          chain_id: chainId,
          token: ADDR,
          symbol: {
            ...STR,
            description: "Registry label. Identify the token by chain_id and token address.",
          },
          decimals: { type: "integer", minimum: 0 },
          form: { enum: ["standard", "chain_address", "salted", "dai"] },
          message_form: { enum: ["confirmed", "inferred"] },
          domain: {
            oneOf: [
              obj({ name: STR, version: STR, chainId, verifyingContract: ADDR }),
              obj({ chainId, verifyingContract: ADDR }),
              obj({ name: STR, version: STR, verifyingContract: ADDR, salt: HEX32 }),
            ],
          },
          domain_separator: HEX32,
          permitted_amount: UINT,
          message: {
            oneOf: [
              obj({ owner: ADDR, spender: ADDR, value: UINT, nonce: UINT, deadline: UINT }),
              obj({
                holder: ADDR,
                spender: ADDR,
                nonce: UINT,
                expiry: UINT,
                allowed: { const: true },
              }),
            ],
          },
          type_hash: HEX32,
          struct_hash: HEX32,
          digest: HEX32,
          token_permit: obj({ value: UINT, nonce: UINT, signature: SIG_ECDSA }),
          invalid_signatures: arr(
            obj({
              name: { enum: ["parity_v", "high_s", "compact", "other_signer"] },
              signature: { type: "string", pattern: "^0x[0-9a-f]{128}([0-9a-f]{2})?$" },
            }),
          ),
        },
        ["invalid_signatures"],
      ),
    ),
  }),
};
writeVectors(
  "token-permit.json",
  {
    description:
      'SPEC §3.10. Generated by conformance/generate-token-permit.ts. The symbol is the registry label. Identify the token by chain_id and token address. These vectors are for offline hashing and signature recovery because the test owner cannot serve as a plain wallet for live or forked runs. Each token_permit signs the EIP-712 digest for message. confirmed means the token publishes the matching PERMIT_TYPEHASH. Each invalid_signatures entry replaces only token_permit.signature and must be refused with reason signature. "inferred" means no PERMIT_TYPEHASH getter returned a hash. All five such message forms passed permit simulation.',
    private_key_note:
      "Published Hardhat/Anvil test accounts 0 (owner) and 1 (other_signer). Never fund them.",
    vectors,
  },
  { schema },
);
