// Generator for ../scopelift-stealth-vectors.json. NOT run by CI: the point of the
// file is that its derived fields come from an implementation this repo cannot edit.
//
// Run from an empty directory outside the repo, with Bun (the SDK's dist uses
// extensionless ESM imports Node refuses):
//   bun add @scopelift/stealth-address-sdk@1.0.0-beta.5 @noble/secp256k1@2.3.0 viem@2.57.7
//   bun <this file> > scopelift-stealth-vectors.json
// ScopeLift sender-side reference vectors for standard ERC-5564 scheme-1
// payments to address(P') with 57-byte metadata. Every derived field comes from
// @scopelift/stealth-address-sdk; only the private keys and amounts are chosen.
import {
  generateStealthAddress,
  computeStealthKey,
  checkStealthAddress,
  buildMetadataForERC20,
  buildMetadataForETH,
  parseMetadata,
  VALID_SCHEME_ID,
} from "@scopelift/stealth-address-sdk";
import { getPublicKey } from "@noble/secp256k1";
import { bytesToHex, hexToBytes, keccak256, toHex } from "viem";
import { privateKeyToAddress } from "viem/accounts";

const scalar = (label: string) => keccak256(toHex(label));
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const cases = [
  { name: "erc20-usdc", recipient: "a", eph: "e1", token: USDC, amount: 1_965_845n },
  { name: "erc20-usdc-2", recipient: "b", eph: "e2", token: USDC, amount: 250_000_000n },
  { name: "eth-native", recipient: "a", eph: "e3", token: null, amount: 10n ** 16n },
];
const out = cases.map((c) => {
  const spendingPriv = scalar(`xochi-sdk scopelift vector spending ${c.recipient}`);
  const viewingPriv = scalar(`xochi-sdk scopelift vector viewing ${c.recipient}`);
  const ephemeralPriv = scalar(`xochi-sdk scopelift vector ephemeral ${c.eph}`);
  const spendingPub = bytesToHex(getPublicKey(hexToBytes(spendingPriv), true));
  const viewingPub = bytesToHex(getPublicKey(hexToBytes(viewingPriv), true));
  const uri = `st:eth:0x${spendingPub.slice(2)}${viewingPub.slice(2)}`;
  const gen = generateStealthAddress({
    stealthMetaAddressURI: uri,
    schemeId: VALID_SCHEME_ID.SCHEME_ID_1,
    ephemeralPrivateKey: hexToBytes(ephemeralPriv),
  });
  const metadata = c.token
    ? buildMetadataForERC20({ viewTag: gen.viewTag, tokenAddress: c.token as `0x${string}`, amount: c.amount })
    : buildMetadataForETH({ viewTag: gen.viewTag, amount: c.amount });
  const parsed = parseMetadata(metadata);
  const stealthPriv = computeStealthKey({
    ephemeralPublicKey: gen.ephemeralPublicKey,
    spendingPrivateKey: spendingPriv,
    viewingPrivateKey: viewingPriv,
    schemeId: VALID_SCHEME_ID.SCHEME_ID_1,
  });
  const ok = checkStealthAddress({
    ephemeralPublicKey: gen.ephemeralPublicKey,
    spendingPublicKey: spendingPub,
    userStealthAddress: gen.stealthAddress,
    viewingPrivateKey: viewingPriv,
    viewTag: gen.viewTag,
    schemeId: VALID_SCHEME_ID.SCHEME_ID_1,
  });
  if (!ok) throw new Error("ScopeLift rejects its own vector");
  if (privateKeyToAddress(stealthPriv as `0x${string}`).toLowerCase() !== gen.stealthAddress.toLowerCase())
    throw new Error("stealth key does not control the stealth address");
  return {
    name: c.name,
    spending_priv: spendingPriv,
    viewing_priv: viewingPriv,
    spending_pub: spendingPub,
    viewing_pub: viewingPub,
    ephemeral_priv: ephemeralPriv,
    ephemeral_pub: gen.ephemeralPublicKey,
    stealth_address: gen.stealthAddress,
    view_tag: gen.viewTag,
    stealth_priv: stealthPriv,
    metadata,
    parsed_metadata: parsed,
  };
});
console.log(JSON.stringify({
  source: "@scopelift/stealth-address-sdk@1.0.0-beta.5 (generateStealthAddress, computeStealthKey, buildMetadataForERC20/ETH, parseMetadata)",
  vectors: out,
}, null, 2));
