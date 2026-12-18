#!/usr/bin/env node
// Generates `conformance/shielded-terms.json` (+ `shielded-terms.schema.json`): the typed
// encodings of the shielded settlement contract v1 design-A terms (xochi
// docs/planning/shielded-execution.md §7 "D7 amendment"; axol-io/Riddler#1296):
//
//   - `ShieldedTermsV1`: EXACTLY §7's SignedTerms member set, in its order, PLUS the two
//     destination members the amendment adds, `rail` and `feePayer`. The rail enum is
//     `a_tracer` only; `b_panel` is refused as an unknown rail.
//   - `ShieldedPreviewV1`: the NON-SIGNABLE preview digest. Its own primary type, its own
//     `protocolVersion` and its own domain name, so no preview signature verifies as terms. It
//     carries every terms member except the five per-execution ones.
//   - `CorridorManifestV1`: the §6/§7 manifest identity fields whose `hashStruct` IS
//     `manifestDigest`, computed rather than configured.
//
//   - V2 (`shielded-terms-v2.json`, SPEC 0.18 §5.1): ShieldedTermsV2, ShieldedPreviewV2 and
//     CorridorManifestV2 (revision 3 on), the V1 types plus the solver-funded source members.
//     The V1 output above is unchanged by them.
//
// Every literal, width and member list §7 does not spell is listed in the output's `proposed`
// array, each one a draft awaiting owner review: the file is `status: "PROPOSED"`.
//
// INDEPENDENT OF @xochi/signer and of Riddler: every value is derived here with ethers'
// generic primitives (TypedDataEncoder, keccak256, AbiCoder, Wallet), every refusal is written
// below as DATA. Implementations meet only at the committed JSON.
//
// Values decided for manifest revision 1 (§7 "Tracer source", "tracer network" and the tracer
// provisioning record) are used as such: Base Sepolia 84532, its USDC, Aztec SDK 6.0.0 and the
// XTU token and class. Every other network, corridor, digest, Aztec value and identifier is a
// FIXTURE. The signer keys are the PUBLIC Hardhat/Anvil test keys #0 and #1.
//
// Run: npm run generate:shielded-terms -w @xochi/spec   (SPEC_VECTORS_DIR overrides the output dir)

import { ethers } from "ethers";

import {
  ADDR,
  arr,
  HARDHAT_TEST_KEYS,
  HEX32,
  obj,
  SIG_ECDSA,
  STR,
  UINT,
  writeVectors,
} from "./_lib.js";

// --- Literals ----------------------------------------------------------------------------

// §7, approved.
const DOMAIN_VERSION = "1";
const TERMS_DOMAIN_NAME = "Xochi Shielded Terms";
const BINDING_DOMAIN_NAME = "Xochi Shielded Recipient";
const BINDING_PURPOSE = "xochi.shielded.recipient-binding.v1";
const DOMAIN_TYPE_STRING = "EIP712Domain(string name,string version,uint256 chainId,bytes32 salt)";
const SETTLEMENT_TYPE = "shielded";
const PRIVACY_LEVEL = "private";
const DISCLOSURE_PROFILE_A = "recipient-private-public-amount-v1";
// §7 D7 amendment.
const RAIL_A = "a_tracer";
// PROPOSED (listed in `proposed`).
const TERMS_PROTOCOL_VERSION = "xochi.shielded.terms.v1";
const PREVIEW_PROTOCOL_VERSION = "xochi.shielded.preview.v1";
const PREVIEW_DOMAIN_NAME = "Xochi Shielded Preview";
const ROUNDING = "ceil-source-units";

const NETWORK_IDENTITY_TYPE_STRING =
  "NetworkIdentity(uint256 aztecChainId,uint256 protocolVersion,address rollupAddress," +
  "uint256 l1ChainId,bytes32 genesisOrNetworkDigest)";
const SOURCE_TYPE_STRING =
  "ShieldedSource(uint256 chainId,address token,address wallet,address collector,uint256 amount)";
const CORRIDOR_TYPE_STRING =
  "ShieldedCorridor(bytes32 corridorId,uint32 corridorRevision,bytes32 manifestDigest)";
const DESTINATION_TYPE_STRING =
  "ShieldedDestination(string settlementType,string privacyLevel,string disclosureProfile," +
  "string rail,NetworkIdentity network,ShieldedCorridor corridor,string assetId," +
  "bytes32 aztecToken,string recipientBindingId,bytes32 descriptorDigest," +
  "bytes32 aztecRecipient,uint256 amount,bytes32 feePayer)";
const FEE_TYPE_STRING =
  "ShieldedFeeBreakdown(uint256 gasFloor,uint16 solverFeeBps,uint256 solverFee," +
  "uint16 priceImpactBps,uint256 priceImpact,uint16 venueFeeBps,uint256 venueFee," +
  "uint16 routingFeeBps,uint256 routingFee,uint16 totalBps,uint256 totalFee)";
const TERMS_TYPE_STRING =
  "ShieldedTermsV1(string protocolVersion,string environment,string intentId,string quoteId," +
  "string operationId,ShieldedSource source,ShieldedDestination destination," +
  "ShieldedFeeBreakdown feeBreakdown,bytes32 sourceAuthorizationDigest,address refundAddress," +
  "uint256 refundAmount,uint64 collectBefore,uint64 settlementServiceDeadline," +
  "bytes32 recipientBindingDigest,uint32 policyRevision,string reservationId)";
const PREVIEW_TYPE_STRING =
  "ShieldedPreviewV1(string protocolVersion,string environment,ShieldedSource source," +
  "ShieldedDestination destination,ShieldedFeeBreakdown feeBreakdown,address refundAddress," +
  "uint256 refundAmount,uint64 collectBefore,uint64 settlementServiceDeadline," +
  "bytes32 recipientBindingDigest,uint32 policyRevision)";
const MANIFEST_TYPE_STRING =
  "CorridorManifestV1(bytes32 corridorId,uint32 revision,string environment,string rail," +
  "uint256 sourceChainId,bytes32 sourceGenesisHash,address sourceToken,uint8 sourceDecimals," +
  "address collector,NetworkIdentity network,string aztecSdkVersion,bytes32 aztecToken," +
  "uint8 destinationDecimals,bytes32 aztecTokenClassId,bytes32 aztecTokenArtifactDigest," +
  "string issuerProvenance,string redemptionRules,uint256 sourceUnits,uint256 destinationUnits," +
  "string rounding,bytes32 solverAccount,bytes32 solverClassId,bytes32 solverConstructorDigest," +
  "string sourceFinality,string destinationFinality,bytes32 feePayer)";

// Member lists, parsed from the literal type strings so the two cannot disagree.
const members = (typeString: string) =>
  typeString
    .slice(typeString.indexOf("(") + 1, -1)
    .split(",")
    .map((m): { name: string; type: string } => {
      const [type, name] = m.split(" ");
      if (!type || !name) throw new Error(`malformed member ${m}`);
      return { name, type };
    });
const NETWORK_MEMBERS = members(NETWORK_IDENTITY_TYPE_STRING);
const SHARED = {
  NetworkIdentity: NETWORK_MEMBERS,
  ShieldedSource: members(SOURCE_TYPE_STRING),
  ShieldedCorridor: members(CORRIDOR_TYPE_STRING),
  ShieldedDestination: members(DESTINATION_TYPE_STRING),
  ShieldedFeeBreakdown: members(FEE_TYPE_STRING),
};
const TERMS_TYPES = { ...SHARED, ShieldedTermsV1: members(TERMS_TYPE_STRING) };
const PREVIEW_TYPES = { ...SHARED, ShieldedPreviewV1: members(PREVIEW_TYPE_STRING) };
const MANIFEST_TYPES = {
  NetworkIdentity: NETWORK_MEMBERS,
  CorridorManifestV1: members(MANIFEST_TYPE_STRING),
};
const BINDING_TYPES = {
  RecipientBinding: members(
    "RecipientBinding(address sourceWallet,uint256 sourceChainId,bytes32 aztecRecipient," +
      "bytes32 aztecToken,bytes32 descriptorDigest,bytes32 corridorId,uint32 corridorRevision," +
      "bytes32 manifestDigest,bytes32 nonce,uint64 challengeExpiry,string purpose)",
  ),
};

const termsEncoder = ethers.TypedDataEncoder.from(TERMS_TYPES);
const previewEncoder = ethers.TypedDataEncoder.from(PREVIEW_TYPES);
const manifestEncoder = ethers.TypedDataEncoder.from(MANIFEST_TYPES);

// EIP-712 encodeType: the primary type, then every referenced type sorted by name.
const REFERENCED =
  NETWORK_IDENTITY_TYPE_STRING +
  CORRIDOR_TYPE_STRING +
  DESTINATION_TYPE_STRING +
  FEE_TYPE_STRING +
  SOURCE_TYPE_STRING;
const TERMS_ENCODE_TYPE = TERMS_TYPE_STRING + REFERENCED;
const PREVIEW_ENCODE_TYPE = PREVIEW_TYPE_STRING + REFERENCED;
const DESTINATION_ENCODE_TYPE =
  DESTINATION_TYPE_STRING + NETWORK_IDENTITY_TYPE_STRING + CORRIDOR_TYPE_STRING;
const MANIFEST_ENCODE_TYPE = MANIFEST_TYPE_STRING + NETWORK_IDENTITY_TYPE_STRING;
for (const [encoder, primary, expected] of [
  [termsEncoder, "ShieldedTermsV1", TERMS_ENCODE_TYPE],
  [previewEncoder, "ShieldedPreviewV1", PREVIEW_ENCODE_TYPE],
  [termsEncoder, "ShieldedDestination", DESTINATION_ENCODE_TYPE],
  [termsEncoder, "ShieldedSource", SOURCE_TYPE_STRING],
  [termsEncoder, "ShieldedFeeBreakdown", FEE_TYPE_STRING],
  [termsEncoder, "ShieldedCorridor", CORRIDOR_TYPE_STRING],
  [manifestEncoder, "CorridorManifestV1", MANIFEST_ENCODE_TYPE],
] as const) {
  if (encoder.encodeType(primary) !== expected) {
    throw new Error(`${primary} encodes as ${encoder.encodeType(primary)}`);
  }
}

// The terms member set is §7's SignedTerms list in order, plus nothing at the top level.
const SIGNED_TERMS_ORDER = [
  "protocolVersion",
  "environment",
  "intentId",
  "quoteId",
  "operationId",
  "source",
  "destination",
  "feeBreakdown",
  "sourceAuthorizationDigest",
  "refundAddress",
  "refundAmount",
  "collectBefore",
  "settlementServiceDeadline",
  "recipientBindingDigest",
  "policyRevision",
  "reservationId",
];
const EXECUTION_MEMBERS = [
  "intentId",
  "quoteId",
  "operationId",
  "sourceAuthorizationDigest",
  "reservationId",
];
if (TERMS_TYPES.ShieldedTermsV1.map((m) => m.name).join() !== SIGNED_TERMS_ORDER.join()) {
  throw new Error("ShieldedTermsV1 is not §7's SignedTerms order");
}
if (
  PREVIEW_TYPES.ShieldedPreviewV1.map((m) => m.name).join() !==
  SIGNED_TERMS_ORDER.filter((m) => !EXECUTION_MEMBERS.includes(m)).join()
) {
  throw new Error("ShieldedPreviewV1 is not the terms minus the execution members");
}

// BN254 scalar field order r; Aztec field elements and addresses are below it.
const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const AMOUNT_MAX = 2n ** 128n - 1n;
const UINT8_MAX = 2n ** 8n - 1n;
const UINT16_MAX = 2n ** 16n - 1n;
const UINT32_MAX = 2n ** 32n - 1n;
const UINT64_MAX = 2n ** 64n - 1n;
const BPS_MAX = 10000n;

const WALLET_0 = new ethers.Wallet(HARDHAT_TEST_KEYS[0]);
const WALLET_1 = new ethers.Wallet(HARDHAT_TEST_KEYS[1]);
const ADDR_0 = WALLET_0.address.toLowerCase();
const ADDR_1 = WALLET_1.address.toLowerCase();

const hex32 = (v: bigint) => "0x" + v.toString(16).padStart(64, "0");
const rep32 = (byte: string) => "0x" + byte.repeat(32);
const rep20 = (byte: string) => "0x" + byte.repeat(20);

type Network = Record<
  "aztecChainId" | "protocolVersion" | "rollupAddress" | "l1ChainId" | "genesisOrNetworkDigest",
  string
>;
type Manifest = Record<string, string | Network> & { network: Network };
type Policy = {
  gasFloor: bigint;
  solverFeeBps: bigint;
  priceImpactBps: bigint;
  venueFeeBps: bigint;
  routingFeeBps: bigint;
  policyRevision: string;
  assetId: string;
};
type Caller = {
  wallet: string;
  aztecRecipient: string;
  descriptorDigest: string;
  amount: string;
  recipientBindingId: string;
  nonce: string;
  challengeExpiry: string;
  refundAddress: string;
  collectBefore: string;
  settlementServiceDeadline: string;
};

const networkDigest = (n: Network) =>
  ethers.TypedDataEncoder.hashStruct("NetworkIdentity", { NetworkIdentity: NETWORK_MEMBERS }, n);
// §7: salt = keccak256(abi.encode(keccak256(bytes(environment)), network_identity_digest)).
const domainFor = (name: string, chainId: string, environment: string, network: Network) => ({
  name,
  version: DOMAIN_VERSION,
  chainId,
  salt: ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["bytes32", "bytes32"],
      [ethers.id(environment), networkDigest(network)],
    ),
  ),
});
const manifestDigest = (m: Manifest) => manifestEncoder.hashStruct("CorridorManifestV1", m);

// --- Fixtures ----------------------------------------------------------------------------

const NET_A: Network = {
  aztecChainId: "11155111",
  protocolVersion: "3924331020",
  rollupAddress: rep20("a1"),
  l1ChainId: "11155111",
  genesisOrNetworkDigest: rep32("9e"),
};

// Revision 1 of the tracer corridor. Decided values (§7) are marked; the rest are FIXTURES.
const BASE_MANIFEST: Manifest = {
  corridorId: rep32("c0"),
  revision: "1",
  environment: "staging",
  rail: RAIL_A,
  sourceChainId: "84532", // decided: Base Sepolia
  sourceGenesisHash: rep32("6e"),
  sourceToken: "0x036cbd53842c5426634e7929541ec2318f3dcf7e", // decided: Circle testnet USDC
  sourceDecimals: "6",
  collector: rep20("c1"),
  network: NET_A,
  aztecSdkVersion: "6.0.0", // decided
  aztecToken: "0x13b600d8f842babc98a7130dcb79a2d1f4f0ba22569b2fb99f3ecc3b5c39282b", // XTU
  destinationDecimals: "6", // XTU
  aztecTokenClassId: "0x067df4ddda0b0872ef604f47f3681d5e8c0de98280ac6b79963851c055ba91e0", // XTU
  aztecTokenArtifactDigest: rep32("af"),
  issuerProvenance: "fixture: Xochi deployment of the Aztec standard Token",
  redemptionRules: "fixture: test unit, not redeemable",
  sourceUnits: "1",
  destinationUnits: "1",
  rounding: ROUNDING,
  solverAccount: rep32("05"),
  solverClassId: rep32("06"),
  solverConstructorDigest: rep32("07"),
  sourceFinality: "fixture: finalized",
  destinationFinality: "fixture: finalized",
  feePayer: "0x" + "0f".repeat(31) + "01",
};

const BASE_POLICY: Policy = {
  gasFloor: 5000n,
  solverFeeBps: 18n,
  priceImpactBps: 0n,
  venueFeeBps: 10n,
  routingFeeBps: 12n,
  policyRevision: "1",
  assetId: "aztec-testnet-xtu",
};

const BASE_CALLER: Caller = {
  wallet: ADDR_0,
  aztecRecipient: rep32("1c"),
  descriptorDigest: rep32("d5"),
  amount: "1000000",
  recipientBindingId: "bnd_0001",
  nonce: rep32("0e"),
  challengeExpiry: "1899999700",
  refundAddress: ADDR_0,
  collectBefore: "1900000000",
  settlementServiceDeadline: "1900003600",
};

// An 18-decimal corridor: L1 DAI to Oxide DAI (OXDAI), 18 decimals on both sides, 1:1 units
// (xochi#736). The token identities are the real ones; the network and every other member stay
// fixtures, so this is decimals coverage, not the production manifest (Riddler pins that as
// revision 2).
const EIGHTEEN_DECIMAL_MANIFEST: Partial<Manifest> = {
  sourceChainId: "1", // fixture: Ethereum, where this DAI address lives
  sourceToken: "0x6b175474e89094c44da98b954eedeac495271d0f", // L1 DAI
  sourceDecimals: "18",
  aztecToken: "0x11d2bed21a36289fd6f6a6af93a546b5be7115caf957f0f700f42d56e25fe0a3", // OXDAI
  destinationDecimals: "18",
  aztecTokenClassId: "0x27df40f914de0e4368b39b4d02821d42573dfe703502c3e7a44f5254345f3949", // OXDAI
  issuerProvenance: "fixture: Oxide DAI, backed by L1 DAI held in its portal",
  redemptionRules: "fixture: redeemable 1:1 for L1 DAI through the portal",
};

// BASE_POLICY's 5,000-unit floor is $0.005 at 6 decimals; the same floor at 18 decimals.
const EIGHTEEN_DECIMAL_POLICY: Partial<Policy> = {
  gasFloor: 5000n * 10n ** 12n,
  assetId: "fixture-18-decimal-dai",
};

// A mixed-decimal corridor: Ethereum USDC (6 decimals) to OXDAI (18 decimals), units 1 : 10^12,
// the conversion of the production OXDAI corridor (xochi#757, revision 2). The token identities
// are the real ones; the network and every other member stay fixtures, so this pins the 6 -> 18
// conversion and its rounding, not the production manifest.
// NOT the production shape: it stays revision 1 / `staging` with the Sepolia fixture network
// while naming chain-1 tokens. Riddler's conformance test, once it re-vendors this file, reads
// and digests it (`CorridorManifest.from_typed`). Configured as a corridor entry it is refused:
// Riddler fails to boot (`decode!/1` raises on the revision 1 fixed values, Base Sepolia USDC ->
// XTU) and `parse/1` refuses it `revision_identity_fixed`; a revision 2 copy would be refused
// on the fixed mainnet network. Never configure it.
const SIX_TO_EIGHTEEN_MANIFEST: Partial<Manifest> = {
  sourceChainId: "1", // fixture: Ethereum, where this USDC address lives
  sourceToken: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", // Ethereum USDC
  sourceDecimals: "6",
  aztecToken: "0x11d2bed21a36289fd6f6a6af93a546b5be7115caf957f0f700f42d56e25fe0a3", // OXDAI
  destinationDecimals: "18",
  aztecTokenClassId: "0x27df40f914de0e4368b39b4d02821d42573dfe703502c3e7a44f5254345f3949", // OXDAI
  issuerProvenance: "fixture: Oxide DAI, backed by L1 DAI held in its portal",
  redemptionRules: "fixture: redeemable 1:1 for L1 DAI through the portal",
  sourceUnits: "1",
  destinationUnits: "1000000000000",
};

// USD to USD is fee-classed stable: the Standard stable row (8 / 6 / 8 = 22 bps, `FEE_SCHEDULE`
// in xochi `tiers.ts`, Riddler#1425 (#1421)). Fees are in source base units, so BASE_POLICY's
// 5,000-unit ($0.005) floor applies unchanged.
// Fixture policy, not the price an OXDAI user pays: the xochi Worker admits Verified and above
// only, since Riddler#1425 each caller pays their own tier's stable row (xochi
// `expectedTracerAmounts`; the corridor entry's flat rates are not priced), and only the gas
// floor comes from the corridor entry (`policy.gas_floor`; the decided value is in xochi
// `OXDAI_REV2_POLICY`). These rates only exercise the conversion and the layer arithmetic.
const SIX_TO_EIGHTEEN_POLICY: Partial<Policy> = {
  solverFeeBps: 8n,
  venueFeeBps: 6n,
  routingFeeBps: 8n,
  assetId: "fixture-usdc-to-oxdai",
};

// --- Derivation (PROPOSED) ---------------------------------------------------------------
//
// Exact output. base = ceil(amount * sourceUnits / destinationUnits) in source base units;
// each layer = floor(base * bps / 10000) (FeePolicy: independently floored layers);
// totalFee = max(gasFloor, the four layers) -- FeePolicy's gas floor is a MINIMUM fee, never
// added on top; source.amount = base + totalFee; design A refunds
// the collected principal in full, so refundAmount = source.amount.
const derive = (manifest: Manifest, policy: Policy, caller: Caller) => {
  const su = BigInt(manifest.sourceUnits as string);
  const du = BigInt(manifest.destinationUnits as string);
  const base = (BigInt(caller.amount) * su + du - 1n) / du;
  const layer = (bps: bigint) => (base * bps) / BPS_MAX;
  const solverFee = layer(policy.solverFeeBps);
  const priceImpact = layer(policy.priceImpactBps);
  const venueFee = layer(policy.venueFeeBps);
  const routingFee = layer(policy.routingFeeBps);
  const layers = solverFee + priceImpact + venueFee + routingFee;
  const totalFee = layers > policy.gasFloor ? layers : policy.gasFloor;
  const totalBps =
    policy.solverFeeBps + policy.priceImpactBps + policy.venueFeeBps + policy.routingFeeBps;
  const sourceAmount = base + totalFee;
  const corridor = {
    corridorId: manifest.corridorId as string,
    corridorRevision: manifest.revision as string,
    manifestDigest: manifestDigest(manifest),
  };
  const bindingMessage = {
    sourceWallet: caller.wallet,
    sourceChainId: manifest.sourceChainId as string,
    aztecRecipient: caller.aztecRecipient,
    aztecToken: manifest.aztecToken as string,
    descriptorDigest: caller.descriptorDigest,
    corridorId: corridor.corridorId,
    corridorRevision: corridor.corridorRevision,
    manifestDigest: corridor.manifestDigest,
    nonce: caller.nonce,
    challengeExpiry: caller.challengeExpiry,
    purpose: BINDING_PURPOSE,
  };
  const bindingDomain = domainFor(
    BINDING_DOMAIN_NAME,
    manifest.sourceChainId as string,
    manifest.environment as string,
    manifest.network,
  );
  const bindingDigest = ethers.TypedDataEncoder.hash(bindingDomain, BINDING_TYPES, bindingMessage);
  const preview = {
    protocolVersion: PREVIEW_PROTOCOL_VERSION,
    environment: manifest.environment as string,
    source: {
      chainId: manifest.sourceChainId as string,
      token: manifest.sourceToken as string,
      wallet: caller.wallet,
      collector: manifest.collector as string,
      amount: sourceAmount.toString(),
    },
    destination: {
      settlementType: SETTLEMENT_TYPE,
      privacyLevel: PRIVACY_LEVEL,
      disclosureProfile: DISCLOSURE_PROFILE_A,
      rail: manifest.rail as string,
      network: manifest.network,
      corridor,
      assetId: policy.assetId,
      aztecToken: manifest.aztecToken as string,
      recipientBindingId: caller.recipientBindingId,
      descriptorDigest: caller.descriptorDigest,
      aztecRecipient: caller.aztecRecipient,
      amount: caller.amount,
      feePayer: manifest.feePayer as string,
    },
    feeBreakdown: {
      gasFloor: policy.gasFloor.toString(),
      solverFeeBps: policy.solverFeeBps.toString(),
      solverFee: solverFee.toString(),
      priceImpactBps: policy.priceImpactBps.toString(),
      priceImpact: priceImpact.toString(),
      venueFeeBps: policy.venueFeeBps.toString(),
      venueFee: venueFee.toString(),
      routingFeeBps: policy.routingFeeBps.toString(),
      routingFee: routingFee.toString(),
      totalBps: totalBps.toString(),
      totalFee: totalFee.toString(),
    },
    refundAddress: caller.refundAddress,
    refundAmount: sourceAmount.toString(),
    collectBefore: caller.collectBefore,
    settlementServiceDeadline: caller.settlementServiceDeadline,
    recipientBindingDigest: bindingDigest,
    policyRevision: policy.policyRevision,
  };
  return { bindingMessage, bindingDigest, preview };
};

const policyWire = (p: Policy) => ({
  gasFloor: p.gasFloor.toString(),
  solverFeeBps: p.solverFeeBps.toString(),
  priceImpactBps: p.priceImpactBps.toString(),
  venueFeeBps: p.venueFeeBps.toString(),
  routingFeeBps: p.routingFeeBps.toString(),
  policyRevision: p.policyRevision,
  assetId: p.assetId,
});

// --- Manifest vectors --------------------------------------------------------------------

const MANIFEST_CASES: { name: string; manifest: Partial<Manifest> }[] = [
  { name: "baseline", manifest: {} },
  { name: "other-corridor-id", manifest: { corridorId: rep32("c3") } },
  { name: "next-revision", manifest: { revision: "2" } },
  { name: "other-environment", manifest: { environment: "production" } },
  { name: "other-source-chain", manifest: { sourceChainId: "11155111" } },
  { name: "other-source-genesis", manifest: { sourceGenesisHash: rep32("6f") } },
  { name: "other-source-token", manifest: { sourceToken: rep20("5d") } },
  { name: "other-source-decimals", manifest: { sourceDecimals: "18" } },
  { name: "rotated-collector", manifest: { collector: rep20("c2") } },
  {
    name: "redeployed-rollup",
    manifest: { network: { ...NET_A, rollupAddress: rep20("a2") } },
  },
  { name: "other-sdk-version", manifest: { aztecSdkVersion: "6.0.1" } },
  { name: "other-aztec-token", manifest: { aztecToken: rep32("2c") } },
  { name: "other-destination-decimals", manifest: { destinationDecimals: "18" } },
  { name: "other-token-class", manifest: { aztecTokenClassId: rep32("08") } },
  { name: "other-token-artifact", manifest: { aztecTokenArtifactDigest: rep32("ae") } },
  { name: "other-provenance", manifest: { issuerProvenance: "fixture: other issuer" } },
  { name: "other-redemption", manifest: { redemptionRules: "fixture: redeemable 1:1" } },
  { name: "other-unit-conversion", manifest: { sourceUnits: "2" } },
  { name: "rotated-solver-account", manifest: { solverAccount: rep32("15") } },
  { name: "other-solver-class", manifest: { solverClassId: rep32("16") } },
  { name: "other-solver-constructor", manifest: { solverConstructorDigest: rep32("17") } },
  { name: "other-source-finality", manifest: { sourceFinality: "fixture: safe" } },
  { name: "other-destination-finality", manifest: { destinationFinality: "fixture: proven" } },
  { name: "other-fee-payer", manifest: { feePayer: "0x" + "0f".repeat(31) + "02" } },
  { name: "eighteen-decimal-corridor", manifest: EIGHTEEN_DECIMAL_MANIFEST },
  { name: "six-to-eighteen-decimal-corridor", manifest: SIX_TO_EIGHTEEN_MANIFEST },
];

const manifestVectors = MANIFEST_CASES.map(({ name, manifest }) => {
  const message = { ...BASE_MANIFEST, ...manifest } as Manifest;
  return { name, message, manifestDigest: manifestDigest(message) };
});

// --- Preview vectors ---------------------------------------------------------------------

const PREVIEW_CASES: {
  name: string;
  caller?: Partial<Caller>;
  manifest?: Partial<Manifest>;
  policy?: Partial<Policy>;
}[] = [
  { name: "baseline" },
  { name: "other-aztec-recipient", caller: { aztecRecipient: rep32("1d") } },
  { name: "other-descriptor-digest", caller: { descriptorDigest: rep32("d6") } },
  { name: "other-destination-amount", caller: { amount: "1000001" } },
  { name: "other-recipient-binding-id", caller: { recipientBindingId: "bnd_0002" } },
  { name: "other-binding-nonce", caller: { nonce: rep32("0f") } },
  { name: "other-binding-challenge-expiry", caller: { challengeExpiry: "1899999701" } },
  { name: "other-source-wallet", caller: { wallet: ADDR_1, refundAddress: ADDR_1 } },
  { name: "other-refund-address", caller: { refundAddress: rep20("ad") } },
  { name: "other-collect-before", caller: { collectBefore: "1900000001" } },
  { name: "other-service-deadline", caller: { settlementServiceDeadline: "1900003601" } },
  { name: "other-manifest-revision", manifest: { revision: "2" } },
  { name: "redeployed-rollup", manifest: { network: { ...NET_A, rollupAddress: rep20("a2") } } },
  { name: "other-policy-revision", policy: { policyRevision: "2" } },
  { name: "other-solver-fee", policy: { solverFeeBps: 19n } },
  { name: "other-gas-floor", policy: { gasFloor: 5001n } },
  // 10 test units: the layers (40,000) exceed the 5,000 floor, so the floor does not bind.
  { name: "layers-above-floor", caller: { amount: "10000000" } },
  // 1 DAI at 18 decimals: the layers (4e15) are below the 5e15 floor, so the floor binds.
  {
    name: "eighteen-decimal-floor-binds",
    manifest: EIGHTEEN_DECIMAL_MANIFEST,
    policy: EIGHTEEN_DECIMAL_POLICY,
    caller: { amount: (10n ** 18n).toString() },
  },
  // Oxide DAI's per-note cap, 5,166 DAI: every amount is above 2^64 and the layers bind.
  {
    name: "eighteen-decimal-note-cap",
    manifest: EIGHTEEN_DECIMAL_MANIFEST,
    policy: EIGHTEEN_DECIMAL_POLICY,
    caller: { amount: (5166n * 10n ** 18n).toString() },
  },
  // 6 -> 18 decimals, 1 : 10^12 units. 1 OXDAI (1e18 base units) is an exact multiple: the base
  // is 1,000,000 USDC units and the floor binds.
  {
    name: "six-to-eighteen-exact-multiple",
    manifest: SIX_TO_EIGHTEEN_MANIFEST,
    policy: SIX_TO_EIGHTEEN_POLICY,
    caller: { amount: (10n ** 18n).toString() },
  },
  // 1e18 + 1 OXDAI base units is not a multiple of 10^12: ceil-source-units rounds the base up
  // by one USDC unit (1,000,001), so the exact destination is always covered.
  {
    name: "six-to-eighteen-rounds-up",
    manifest: SIX_TO_EIGHTEEN_MANIFEST,
    policy: SIX_TO_EIGHTEEN_POLICY,
    caller: { amount: (10n ** 18n + 1n).toString() },
  },
  // 1,000 OXDAI: base 1e9 USDC units, the layers bind. The amount is pxe-bridge's current
  // per-transaction cap (xochi `OXDAI_REV2_OPERATING_INPUTS.maxAmountPerTx`, an operating input,
  // not a manifest member); no vector enforces that cap.
  {
    name: "six-to-eighteen-layers-bind",
    manifest: SIX_TO_EIGHTEEN_MANIFEST,
    policy: SIX_TO_EIGHTEEN_POLICY,
    caller: { amount: (1000n * 10n ** 18n).toString() },
  },
  // The rounded-up base moves the fee: base 2,500,000 (not 2,499,999), layers 2,000 / 1,500 /
  // 2,000 = 5,500 above the floor. A fee computed on the rounded-down base gives 5,497.
  {
    name: "six-to-eighteen-round-up-moves-layers",
    manifest: SIX_TO_EIGHTEEN_MANIFEST,
    policy: SIX_TO_EIGHTEEN_POLICY,
    caller: { amount: (2499999n * 10n ** 12n + 1n).toString() },
  },
  // Every layer has a remainder, inside OXDAI's note and per-transaction caps: base 999,999,999,
  // layers floor to 799,999 / 599,999 / 799,999 = 2,199,997. One combined
  // floor(base * 22 / 10000) gives 2,199,999, and rounding each layer up gives 2,200,000.
  {
    name: "six-to-eighteen-layer-remainders",
    manifest: SIX_TO_EIGHTEEN_MANIFEST,
    policy: SIX_TO_EIGHTEEN_POLICY,
    caller: { amount: (999999998n * 10n ** 12n + 1n).toString() },
  },
];

const previewVectors = PREVIEW_CASES.map(({ name, caller, manifest, policy }) => {
  const m = { ...BASE_MANIFEST, ...manifest } as Manifest;
  const p = { ...BASE_POLICY, ...policy };
  const c = { ...BASE_CALLER, ...caller };
  const { bindingMessage, bindingDigest, preview } = derive(m, p, c);
  const domain = domainFor(
    PREVIEW_DOMAIN_NAME,
    m.sourceChainId as string,
    m.environment as string,
    m.network,
  );
  return {
    name,
    inputs: { manifest: m, policy: policyWire(p), caller: c },
    recipientBinding: { message: bindingMessage, digest: bindingDigest },
    message: preview,
    domain,
    domainSeparator: ethers.TypedDataEncoder.hashDomain(domain),
    structHash: previewEncoder.hashStruct("ShieldedPreviewV1", preview),
    digest: ethers.TypedDataEncoder.hash(domain, PREVIEW_TYPES, preview),
  };
});

// --- Terms vectors -----------------------------------------------------------------------

type Execution = {
  intentId: string;
  quoteId: string;
  operationId: string;
  sourceAuthorizationDigest: string;
  reservationId: string;
};
const BASE_EXECUTION: Execution = {
  intentId: "xi_fixture0001",
  quoteId: "xq_fixture0001",
  operationId: "op_fixture0001",
  sourceAuthorizationDigest: rep32("5a"),
  reservationId: "rsv_fixture0001",
};

const termsFrom = (preview: (typeof previewVectors)[number]["message"], e: Execution) => {
  const { protocolVersion: _p, environment, source, destination, feeBreakdown, ...rest } = preview;
  return {
    protocolVersion: TERMS_PROTOCOL_VERSION,
    environment,
    intentId: e.intentId,
    quoteId: e.quoteId,
    operationId: e.operationId,
    source,
    destination,
    feeBreakdown,
    sourceAuthorizationDigest: e.sourceAuthorizationDigest,
    refundAddress: rest.refundAddress,
    refundAmount: rest.refundAmount,
    collectBefore: rest.collectBefore,
    settlementServiceDeadline: rest.settlementServiceDeadline,
    recipientBindingDigest: rest.recipientBindingDigest,
    policyRevision: rest.policyRevision,
    reservationId: e.reservationId,
  };
};
type Terms = ReturnType<typeof termsFrom>;

const previewByName = Object.fromEntries(previewVectors.map((v) => [v.name, v]));
const TERMS_CASES: {
  name: string;
  preview: string;
  execution?: Partial<Execution>;
  wallet?: ethers.Wallet;
}[] = [
  { name: "baseline", preview: "baseline" },
  { name: "other-intent-id", preview: "baseline", execution: { intentId: "xi_fixture0002" } },
  { name: "other-quote-id", preview: "baseline", execution: { quoteId: "xq_fixture0002" } },
  {
    name: "other-operation-id",
    preview: "baseline",
    execution: { operationId: "op_fixture0002" },
  },
  {
    name: "other-source-authorization",
    preview: "baseline",
    execution: { sourceAuthorizationDigest: rep32("5b") },
  },
  {
    name: "other-reservation-id",
    preview: "baseline",
    execution: { reservationId: "rsv_fixture0002" },
  },
  ...PREVIEW_CASES.filter((c) => c.name !== "baseline").map((c) => ({
    name: c.name,
    preview: c.name,
    wallet: c.caller?.wallet === ADDR_1 ? WALLET_1 : undefined,
  })),
];

const termsVectors = await Promise.all(
  TERMS_CASES.map(async ({ name, preview, execution, wallet }) => {
    const pv = previewByName[preview];
    if (!pv) throw new Error(`${name}: no preview vector ${preview}`);
    const message: Terms = termsFrom(pv.message, { ...BASE_EXECUTION, ...execution });
    const signer = wallet ?? WALLET_0;
    if (signer.address.toLowerCase() !== message.source.wallet) {
      throw new Error(`${name}: the signer must be the source wallet`);
    }
    const domain = domainFor(
      TERMS_DOMAIN_NAME,
      message.source.chainId,
      message.environment,
      message.destination.network,
    );
    const digest = ethers.TypedDataEncoder.hash(domain, TERMS_TYPES, message);
    const signature = ethers.Signature.from(
      await signer.signTypedData(domain, TERMS_TYPES, message),
    ).serialized;
    if (ethers.recoverAddress(digest, signature).toLowerCase() !== message.source.wallet) {
      throw new Error(`${name}: signature does not recover the source wallet`);
    }
    if (digest === pv.digest) throw new Error(`${name}: terms digest equals its preview digest`);
    return {
      name,
      previewVector: preview,
      message,
      domain,
      domainSeparator: ethers.TypedDataEncoder.hashDomain(domain),
      sourceHash: termsEncoder.hashStruct("ShieldedSource", message.source),
      corridorHash: termsEncoder.hashStruct("ShieldedCorridor", message.destination.corridor),
      destinationHash: termsEncoder.hashStruct("ShieldedDestination", message.destination),
      feeBreakdownHash: termsEncoder.hashStruct("ShieldedFeeBreakdown", message.feeBreakdown),
      structHash: termsEncoder.hashStruct("ShieldedTermsV1", message),
      digest,
      signer: message.source.wallet,
      signature,
    };
  }),
);

// Every digest is distinct within and across the three sets, and every accepted vector carries
// admissible Aztec values (nonzero, below r).
const seen = new Map<string, string>();
for (const [set, list] of [
  ["manifest", manifestVectors.map((v): [string, string] => [v.name, v.manifestDigest])],
  ["preview", previewVectors.map((v): [string, string] => [v.name, v.digest])],
  ["terms", termsVectors.map((v): [string, string] => [v.name, v.digest])],
] as const) {
  for (const [name, digest] of list) {
    const other = seen.get(digest);
    if (other) throw new Error(`${set}/${name} and ${other} share a digest`);
    seen.set(digest, `${set}/${name}`);
  }
}
for (const v of previewVectors) {
  const d = v.message.destination;
  for (const [field, value] of [
    ["aztecToken", d.aztecToken],
    ["aztecRecipient", d.aztecRecipient],
    ["feePayer", d.feePayer],
    ["network.aztecChainId", d.network.aztecChainId],
    ["network.protocolVersion", d.network.protocolVersion],
  ] as const) {
    if (BigInt(value) === 0n || BigInt(value) >= P) {
      throw new Error(`${v.name}: ${field} is not an Aztec value`);
    }
  }
}

// --- Refusals: expectations are DATA -----------------------------------------------------
//
// Encoding-level codes, shared with shielded.json where the rule is the same:
//   terms_version_unsupported    protocolVersion is not this type's literal
//   settlement_type_mismatch     destination.settlementType is not "shielded"
//   privacy_level_unsupported    destination.privacyLevel is not "private" (Sovereign refused)
//   disclosure_profile_mismatch  a profile other than §7's design-A profile
//   rail_unknown                 rail is not "a_tracer" (b_panel is not a v1 rail)
//   string_empty                 an id, assetId or recipientBindingId is empty
//   environment_empty            environment is empty (shielded.json's code)
//   deadline_order               settlementServiceDeadline <= collectBefore
//   fee_breakdown_inconsistent   totalFee != max(gasFloor, layers), or totalBps != sum of rates
//   rounding_unknown             a manifest rounding rule other than "ceil-source-units"
//   aztec_zero / aztec_out_of_field / not_bytes32 / amount_* / evm_address_zero /
//   not_evm_address / uint_out_of_range / chain_id_zero   as in shielded.json

const baseTerms: Terms = termsFrom(
  derive(BASE_MANIFEST, BASE_POLICY, BASE_CALLER).preview,
  BASE_EXECUTION,
);
const withDest = (d: Partial<Terms["destination"]>) => ({
  destination: { ...baseTerms.destination, ...d },
});
const withFee = (f: Partial<Terms["feeBreakdown"]>) => ({
  feeBreakdown: { ...baseTerms.feeBreakdown, ...f },
});
const withSource = (s: Partial<Terms["source"]>) => ({ source: { ...baseTerms.source, ...s } });

const termsRefusals = (
  [
    [
      "protocol-version-preview",
      { protocolVersion: PREVIEW_PROTOCOL_VERSION },
      "terms_version_unsupported",
      "protocolVersion",
    ],
    [
      "settlement-type-stealth",
      withDest({ settlementType: "stealth" }),
      "settlement_type_mismatch",
      "destination.settlementType",
    ],
    [
      "privacy-level-sovereign",
      withDest({ privacyLevel: "sovereign" }),
      "privacy_level_unsupported",
      "destination.privacyLevel",
    ],
    [
      "other-profile",
      withDest({ disclosureProfile: "recipient-private-private-amount-v1" }),
      "disclosure_profile_mismatch",
      "destination.disclosureProfile",
    ],
    ["rail-b-panel", withDest({ rail: "b_panel" }), "rail_unknown", "destination.rail"],
    ["intent-id-empty", { intentId: "" }, "string_empty", "intentId"],
    ["reservation-id-empty", { reservationId: "" }, "string_empty", "reservationId"],
    ["asset-id-empty", withDest({ assetId: "" }), "string_empty", "destination.assetId"],
    ["environment-empty", { environment: "" }, "environment_empty", "environment"],
    [
      "service-deadline-equals-collect-before",
      { settlementServiceDeadline: baseTerms.collectBefore },
      "deadline_order",
      "settlementServiceDeadline",
    ],
    [
      "collect-before-over-uint64",
      { collectBefore: (UINT64_MAX + 1n).toString() },
      "uint_out_of_range",
      "collectBefore",
    ],
    [
      "policy-revision-over-uint32",
      { policyRevision: (UINT32_MAX + 1n).toString() },
      "uint_out_of_range",
      "policyRevision",
    ],
    [
      "fee-total-off-by-one",
      withFee({ totalFee: (BigInt(baseTerms.feeBreakdown.totalFee) + 1n).toString() }),
      "fee_breakdown_inconsistent",
      "feeBreakdown.totalFee",
    ],
    [
      "fee-total-bps-off-by-one",
      withFee({ totalBps: (BigInt(baseTerms.feeBreakdown.totalBps) + 1n).toString() }),
      "fee_breakdown_inconsistent",
      "feeBreakdown.totalBps",
    ],
    [
      "fee-bps-over-uint16",
      withFee({ solverFeeBps: (UINT16_MAX + 1n).toString() }),
      "uint_out_of_range",
      "feeBreakdown.solverFeeBps",
    ],
    [
      "aztec-recipient-zero",
      withDest({ aztecRecipient: hex32(0n) }),
      "aztec_zero",
      "destination.aztecRecipient",
    ],
    [
      "aztec-token-field-modulus",
      withDest({ aztecToken: hex32(P) }),
      "aztec_out_of_field",
      "destination.aztecToken",
    ],
    ["fee-payer-zero", withDest({ feePayer: hex32(0n) }), "aztec_zero", "destination.feePayer"],
    [
      "aztec-recipient-evm-length",
      withDest({ aztecRecipient: ADDR_1 }),
      "not_bytes32",
      "destination.aztecRecipient",
    ],
    ["destination-amount-zero", withDest({ amount: "0" }), "amount_zero", "destination.amount"],
    [
      "source-amount-over-max",
      withSource({ amount: (AMOUNT_MAX + 1n).toString() }),
      "amount_over_max",
      "source.amount",
    ],
    ["refund-amount-not-canonical", { refundAmount: "01" }, "amount_not_canonical", "refundAmount"],
    [
      "collector-zero",
      withSource({ collector: rep20("00") }),
      "evm_address_zero",
      "source.collector",
    ],
    [
      "source-token-aztec-length",
      withSource({ token: rep32("2b") }),
      "not_evm_address",
      "source.token",
    ],
    ["source-chain-zero", withSource({ chainId: "0" }), "chain_id_zero", "source.chainId"],
    [
      "source-authorization-not-bytes32",
      { sourceAuthorizationDigest: rep20("5a") },
      "not_bytes32",
      "sourceAuthorizationDigest",
    ],
  ] as [string, Partial<Terms>, string, string][]
).map(([name, terms, code, field]) => ({
  name,
  message: { ...baseTerms, ...terms },
  error: { code, field },
}));

const baseManifest = BASE_MANIFEST;
const manifestRefusals = (
  [
    ["rail-b-panel", { rail: "b_panel" }, "rail_unknown", "rail"],
    ["rounding-other", { rounding: "floor-source-units" }, "rounding_unknown", "rounding"],
    ["revision-zero", { revision: "0" }, "uint_out_of_range", "revision"],
    [
      "decimals-over-uint8",
      { sourceDecimals: (UINT8_MAX + 1n).toString() },
      "uint_out_of_range",
      "sourceDecimals",
    ],
    ["source-units-zero", { sourceUnits: "0" }, "amount_zero", "sourceUnits"],
    ["environment-empty", { environment: "" }, "environment_empty", "environment"],
    ["sdk-version-empty", { aztecSdkVersion: "" }, "string_empty", "aztecSdkVersion"],
    ["aztec-token-zero", { aztecToken: hex32(0n) }, "aztec_zero", "aztecToken"],
    [
      "solver-account-field-modulus",
      { solverAccount: hex32(P) },
      "aztec_out_of_field",
      "solverAccount",
    ],
    ["collector-zero", { collector: rep20("00") }, "evm_address_zero", "collector"],
    ["source-chain-zero", { sourceChainId: "0" }, "chain_id_zero", "sourceChainId"],
  ] as [string, Partial<Manifest>, string, string][]
).map(([name, manifest, code, field]) => ({
  name,
  message: { ...baseManifest, ...manifest },
  error: { code, field },
}));

// --- Output ------------------------------------------------------------------------------

const out = {
  version: 2,
  status: "PROPOSED",
  generator: "packages/spec/conformance/generate-shielded-terms.ts",
  source:
    'xochi docs/planning/shielded-execution.md §7 "Decided 2026-10-27 (D7 amendment)" ' +
    '(axol-io/Riddler#1296); manifest revision 1 values from §7 "Tracer source", ' +
    '"Decided 2026-10-24 (third set)" and "Provisioned 2026-10-25"',
  constants: {
    aztecFieldModulus: P.toString(),
    amountMax: AMOUNT_MAX.toString(),
    domainVersion: DOMAIN_VERSION,
    termsDomainName: TERMS_DOMAIN_NAME,
    previewDomainName: PREVIEW_DOMAIN_NAME,
    termsProtocolVersion: TERMS_PROTOCOL_VERSION,
    previewProtocolVersion: PREVIEW_PROTOCOL_VERSION,
    settlementType: SETTLEMENT_TYPE,
    privacyLevel: PRIVACY_LEVEL,
    disclosureProfileA: DISCLOSURE_PROFILE_A,
    rails: [RAIL_A],
    rounding: ROUNDING,
    executionMembers: EXECUTION_MEMBERS,
  },
  domain: { typeString: DOMAIN_TYPE_STRING, typehash: ethers.id(DOMAIN_TYPE_STRING) },
  types: {
    terms: { encodeType: TERMS_ENCODE_TYPE, typehash: ethers.id(TERMS_ENCODE_TYPE) },
    preview: { encodeType: PREVIEW_ENCODE_TYPE, typehash: ethers.id(PREVIEW_ENCODE_TYPE) },
    manifest: { encodeType: MANIFEST_ENCODE_TYPE, typehash: ethers.id(MANIFEST_ENCODE_TYPE) },
    destination: {
      encodeType: DESTINATION_ENCODE_TYPE,
      typehash: ethers.id(DESTINATION_ENCODE_TYPE),
    },
    source: { encodeType: SOURCE_TYPE_STRING, typehash: ethers.id(SOURCE_TYPE_STRING) },
    corridor: { encodeType: CORRIDOR_TYPE_STRING, typehash: ethers.id(CORRIDOR_TYPE_STRING) },
    feeBreakdown: { encodeType: FEE_TYPE_STRING, typehash: ethers.id(FEE_TYPE_STRING) },
  },
  signerIsTestKey: true,
  manifest: { vectors: manifestVectors, refusals: manifestRefusals },
  preview: { vectors: previewVectors },
  terms: { vectors: termsVectors, refusals: termsRefusals },
  proposed: [
    {
      item: "member types and nesting",
      reason:
        "§7 names the SignedTerms members and the amendment adds rail and feePayer; the types and " +
        "the ShieldedSource / ShieldedDestination / ShieldedCorridor / ShieldedFeeBreakdown nesting " +
        "are fixed here.",
    },
    {
      item: "protocolVersion literals",
      reason: `"${TERMS_PROTOCOL_VERSION}" for terms, "${PREVIEW_PROTOCOL_VERSION}" for the preview.`,
    },
    {
      item: "ShieldedPreviewV1",
      reason:
        `Primary type ShieldedPreviewV1 under domain name "${PREVIEW_DOMAIN_NAME}" (version "1", ` +
        "the §7 chainId/salt scheme): the terms minus intentId, quoteId, operationId, " +
        "sourceAuthorizationDigest and reservationId. Never signed.",
    },
    {
      item: "widths",
      reason:
        "collectBefore and settlementServiceDeadline uint64 Unix seconds; policyRevision uint32; " +
        "bps uint16; decimals uint8; ids, assetId and recipientBindingId strings; " +
        "sourceAuthorizationDigest bytes32.",
    },
    {
      item: "ShieldedFeeBreakdown",
      reason:
        "The narrowest shape matching Riddler FeePolicy's layered breakdown, amounts in SOURCE base " +
        "units (an exact-output fee is added to the source pull). gasFloor is a MINIMUM, as in " +
        "FeePolicy: totalFee = max(gasFloor, the four layers); totalBps = the four rates. Tier, " +
        "asset class, total_usd and the surplus share are " +
        "not signing values.",
    },
    {
      item: "derivation",
      reason:
        "base = ceil(amount * sourceUnits / destinationUnits); each layer floor(base * bps / 10000); " +
        "totalFee = max(gasFloor, layers); source.amount = base + totalFee; refundAmount = " +
        "source.amount (design A refunds in full). Each preview vector carries its inputs, and a " +
        "preview never varies a revision's fixed identity field (that is a new revision).",
    },
    {
      item: "CorridorManifestV1",
      reason:
        "The §6/§7 identity fields as typed members: the recipient class pin is outside (decided " +
        "2026-10-24), the exact Aztec SDK version inside; rounding literal " +
        `"${ROUNDING}"; provenance, redemption and finality rules as strings. The manifest ` +
        "vectors pin the hash only: a revision's decided identity values are fixed, and changing " +
        "one is a new revision. Preimages (decided 2026-11-02, xochi shielded-execution.md §7): " +
        "aztecTokenArtifactDigest = sha256 of the raw bytes of the token's compiled artifact JSON " +
        "as published (rev 1: artifacts/token_contract-Token.json in @aztec-labs/noir-contracts.js " +
        "6.0.0); solverConstructorDigest = the solver account instance's Aztec initializationHash " +
        "(constructor selector and arguments), which with the instance's salt, deployer, class id and " +
        "public keys recomputes its address.",
    },
    {
      item: "recipientBindingDigest derivation",
      reason:
        "The EIP-712 digest of the §7 RecipientBinding whose shared members are the terms' own; " +
        "only nonce and challengeExpiry come from the binding.",
    },
  ],
};

// --- Schema ------------------------------------------------------------------------------

const LOOSE = { type: "object" };
const typed = (memberList: { name: string; type: string }[], nested: Record<string, unknown>) =>
  obj(
    Object.fromEntries(
      memberList.map(({ name, type }) => [
        name,
        nested[type] ??
          (type === "address" ? ADDR : type === "bytes32" ? HEX32 : type === "string" ? STR : UINT),
      ]),
    ),
  );
const NETWORK = typed(NETWORK_MEMBERS, {});
const SOURCE = typed(SHARED.ShieldedSource, {});
const CORRIDOR = typed(SHARED.ShieldedCorridor, {});
const FEE = typed(SHARED.ShieldedFeeBreakdown, {});
const DESTINATION = typed(SHARED.ShieldedDestination, {
  NetworkIdentity: NETWORK,
  ShieldedCorridor: CORRIDOR,
});
const NESTED = {
  ShieldedSource: SOURCE,
  ShieldedDestination: DESTINATION,
  ShieldedFeeBreakdown: FEE,
};
const MANIFEST = typed(MANIFEST_TYPES.CorridorManifestV1, { NetworkIdentity: NETWORK });
const DOMAIN = obj({ name: STR, version: STR, chainId: UINT, salt: HEX32 });
const TYPE_ENTRY = obj({ encodeType: STR, typehash: HEX32 });
const REFUSAL = (codes: string[]) =>
  arr(obj({ name: STR, message: LOOSE, error: obj({ code: { enum: codes }, field: STR }) }));
const CODES = [
  "terms_version_unsupported",
  "settlement_type_mismatch",
  "privacy_level_unsupported",
  "disclosure_profile_mismatch",
  "rail_unknown",
  "string_empty",
  "environment_empty",
  "deadline_order",
  "fee_breakdown_inconsistent",
  "rounding_unknown",
  "not_bytes32",
  "aztec_zero",
  "aztec_out_of_field",
  "amount_not_canonical",
  "amount_zero",
  "amount_over_max",
  "not_evm_address",
  "evm_address_zero",
  "uint_out_of_range",
  "chain_id_zero",
];

const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://xochi.fi/spec/conformance/shielded-terms.schema.json",
  title: "Shielded settlement v1 design-A terms, preview and manifest vectors (PROPOSED)",
  description:
    "ShieldedTermsV1 (§7 SignedTerms + rail + feePayer, D7 amendment 2026-10-27), the non-signable " +
    "ShieldedPreviewV1 and the CorridorManifestV1 hashStruct (manifestDigest), with single-member " +
    "refusals. Generated with ethers primitives, independently of @xochi/signer and Riddler. uint " +
    "values are decimal strings; bytes/addresses lowercase hex. All digests are distinct.",
  ...obj({
    version: { const: 2 },
    status: { const: "PROPOSED" },
    generator: STR,
    source: STR,
    constants: obj({
      aztecFieldModulus: UINT,
      amountMax: UINT,
      domainVersion: { const: DOMAIN_VERSION },
      termsDomainName: { const: TERMS_DOMAIN_NAME },
      previewDomainName: { const: PREVIEW_DOMAIN_NAME },
      termsProtocolVersion: { const: TERMS_PROTOCOL_VERSION },
      previewProtocolVersion: { const: PREVIEW_PROTOCOL_VERSION },
      settlementType: { const: SETTLEMENT_TYPE },
      privacyLevel: { const: PRIVACY_LEVEL },
      disclosureProfileA: { const: DISCLOSURE_PROFILE_A },
      rails: { type: "array", items: { const: RAIL_A } },
      rounding: { const: ROUNDING },
      executionMembers: { type: "array", items: STR },
    }),
    domain: obj({ typeString: STR, typehash: HEX32 }),
    types: obj({
      terms: TYPE_ENTRY,
      preview: TYPE_ENTRY,
      manifest: TYPE_ENTRY,
      destination: TYPE_ENTRY,
      source: TYPE_ENTRY,
      corridor: TYPE_ENTRY,
      feeBreakdown: TYPE_ENTRY,
    }),
    signerIsTestKey: { const: true },
    manifest: obj({
      vectors: arr(obj({ name: STR, message: MANIFEST, manifestDigest: HEX32 })),
      refusals: REFUSAL(CODES),
    }),
    preview: obj({
      vectors: arr(
        obj({
          name: STR,
          inputs: obj({ manifest: MANIFEST, policy: LOOSE, caller: LOOSE }),
          recipientBinding: obj({ message: LOOSE, digest: HEX32 }),
          message: typed(PREVIEW_TYPES.ShieldedPreviewV1, NESTED),
          domain: DOMAIN,
          domainSeparator: HEX32,
          structHash: HEX32,
          digest: HEX32,
        }),
      ),
    }),
    terms: obj({
      vectors: arr(
        obj({
          name: STR,
          previewVector: STR,
          message: typed(TERMS_TYPES.ShieldedTermsV1, NESTED),
          domain: DOMAIN,
          domainSeparator: HEX32,
          sourceHash: HEX32,
          corridorHash: HEX32,
          destinationHash: HEX32,
          feeBreakdownHash: HEX32,
          structHash: HEX32,
          digest: HEX32,
          signer: ADDR,
          signature: SIG_ECDSA,
        }),
      ),
      refusals: REFUSAL(CODES),
    }),
    proposed: arr(obj({ item: STR, reason: STR })),
  }),
};

writeVectors("shielded-terms.json", out, {
  schema,
  summary:
    `wrote shielded-terms.json: ${manifestVectors.length} manifests, ` +
    `${previewVectors.length} previews, ${termsVectors.length} terms, ` +
    `${manifestRefusals.length + termsRefusals.length} refusals`,
});

// =========================================================================================
// V2: solver-funded sources (SPEC 0.18 §5.1; xochi-sdk item 517, Riddler item 516).
//
// Written to `shielded-terms-v2.json` (+ schema). Everything above, and `shielded-terms.json`,
// stays byte-identical: ShieldedTermsV1, ShieldedPreviewV1 and CorridorManifestV1 are pinned in
// production (the OXDAI revision 2 manifestDigest among them), so V2 is new primary types, never
// new members on the V1 ones.
//
//   - `ShieldedTermsV2`: ShieldedTermsV1's members, in order, then `string sourceKind`
//     ("user_pull" | "solver_funded"), `address sourceFunder` (zero for user_pull),
//     `uint256 originChainId`, `bytes32 originRef`, `address refundToken` and
//     `uint8 refundTokenDecimals`.
//   - `ShieldedPreviewV2`: ShieldedTermsV2 minus the execution members, which now include
//     `originRef`.
//   - `CorridorManifestV2`: CorridorManifestV1's members, in order, then `string sourceKind` and
//     `address sourceFunder`. Used from manifest revision 3; revisions 1 and 2 stay V1.
//
// Semantics (SPEC §5.1), each one checked below or written as a refusal:
//   - source.wallet is the taker (the origin wallet) for both kinds: the signer, the binding's
//     sourceWallet and refundAddress.
//   - sourceAuthorizationDigest is the EIP-712 digest of the taker's own pull: the source pull
//     for user_pull, the origin Permit2 pull to the seller wallet for solver_funded.
//   - originRef = keccak256(abi.encode(sourceAuthorizationDigest, keccak256(bytes(saleId)),
//     originSalt)), originSalt a 32-byte per-intent secret the venue never discloses.
//   - The refund goes to source.wallet in refundToken: the source token on source.chainId for
//     user_pull (refundAmount = source.amount, as V1); the sale's proceeds token on originChainId
//     for solver_funded (refundAmount = the sale's committed minimum proceeds, a floor).
//   - Every taker signature (origin pull, recipient binding, terms) is on originChainId.
//
// The nested types (ShieldedSource, ShieldedDestination, ShieldedCorridor, ShieldedFeeBreakdown,
// NetworkIdentity) and RecipientBinding are V1's, unchanged.
// =========================================================================================

// Owner sign-off on xochi-sdk#507 (item 517): the V2 literals, the salted originRef, origin-chain
// signing, the refusal codes and the refund rule tied to the quote's min_sale_proceeds.
const DECIDED_BY = "owner sign-off, xochi-sdk#507 (item 517), 2026-12-18";
const SOURCE_KINDS = ["user_pull", "solver_funded"];
const ZERO_ADDRESS = rep20("00");
const MANIFEST_V2_FIRST_REVISION = 3n;
// Decided (listed in `decided`).
const TERMS_V2_PROTOCOL_VERSION = "xochi.shielded.terms.v2";
const PREVIEW_V2_PROTOCOL_VERSION = "xochi.shielded.preview.v2";

const V2_PREVIEW_TAIL =
  "string sourceKind,address sourceFunder,uint256 originChainId,address refundToken," +
  "uint8 refundTokenDecimals";
const V2_TERMS_TAIL =
  "string sourceKind,address sourceFunder,uint256 originChainId,bytes32 originRef," +
  "address refundToken,uint8 refundTokenDecimals";
const V2_MANIFEST_TAIL = "string sourceKind,address sourceFunder";
const extend = (typeString: string, from: string, to: string, tail: string) =>
  to + typeString.slice(from.length, -1) + "," + tail + ")";
const TERMS_V2_TYPE_STRING = extend(
  TERMS_TYPE_STRING,
  "ShieldedTermsV1",
  "ShieldedTermsV2",
  V2_TERMS_TAIL,
);
const PREVIEW_V2_TYPE_STRING = extend(
  PREVIEW_TYPE_STRING,
  "ShieldedPreviewV1",
  "ShieldedPreviewV2",
  V2_PREVIEW_TAIL,
);
const MANIFEST_V2_TYPE_STRING = extend(
  MANIFEST_TYPE_STRING,
  "CorridorManifestV1",
  "CorridorManifestV2",
  V2_MANIFEST_TAIL,
);
const TERMS_V2_TYPES = { ...SHARED, ShieldedTermsV2: members(TERMS_V2_TYPE_STRING) };
const PREVIEW_V2_TYPES = { ...SHARED, ShieldedPreviewV2: members(PREVIEW_V2_TYPE_STRING) };
const MANIFEST_V2_TYPES = {
  NetworkIdentity: NETWORK_MEMBERS,
  CorridorManifestV2: members(MANIFEST_V2_TYPE_STRING),
};
const termsV2Encoder = ethers.TypedDataEncoder.from(TERMS_V2_TYPES);
const previewV2Encoder = ethers.TypedDataEncoder.from(PREVIEW_V2_TYPES);
const manifestV2Encoder = ethers.TypedDataEncoder.from(MANIFEST_V2_TYPES);
const TERMS_V2_ENCODE_TYPE = TERMS_V2_TYPE_STRING + REFERENCED;
const PREVIEW_V2_ENCODE_TYPE = PREVIEW_V2_TYPE_STRING + REFERENCED;
const MANIFEST_V2_ENCODE_TYPE = MANIFEST_V2_TYPE_STRING + NETWORK_IDENTITY_TYPE_STRING;
for (const [encoder, primary, expected] of [
  [termsV2Encoder, "ShieldedTermsV2", TERMS_V2_ENCODE_TYPE],
  [previewV2Encoder, "ShieldedPreviewV2", PREVIEW_V2_ENCODE_TYPE],
  [manifestV2Encoder, "CorridorManifestV2", MANIFEST_V2_ENCODE_TYPE],
] as const) {
  if (encoder.encodeType(primary) !== expected) {
    throw new Error(`${primary} encodes as ${encoder.encodeType(primary)}`);
  }
}
const EXECUTION_MEMBERS_V2 = [...EXECUTION_MEMBERS, "originRef"];
const SIGNED_TERMS_V2_ORDER = [
  ...SIGNED_TERMS_ORDER,
  ...members(`T(${V2_TERMS_TAIL})`).map((m) => m.name),
];
if (TERMS_V2_TYPES.ShieldedTermsV2.map((m) => m.name).join() !== SIGNED_TERMS_V2_ORDER.join()) {
  throw new Error("ShieldedTermsV2 is not ShieldedTermsV1 plus the V2 tail");
}
if (
  PREVIEW_V2_TYPES.ShieldedPreviewV2.map((m) => m.name).join() !==
  SIGNED_TERMS_V2_ORDER.filter((m) => !EXECUTION_MEMBERS_V2.includes(m)).join()
) {
  throw new Error("ShieldedPreviewV2 is not the V2 terms minus the execution members");
}
if (
  MANIFEST_V2_TYPES.CorridorManifestV2.map((m) => m.name).join() !==
  [...MANIFEST_TYPES.CorridorManifestV1.map((m) => m.name), "sourceKind", "sourceFunder"].join()
) {
  throw new Error("CorridorManifestV2 is not CorridorManifestV1 plus sourceKind, sourceFunder");
}

const manifestV2Digest = (m: Manifest) => manifestV2Encoder.hashStruct("CorridorManifestV2", m);

const originRefOf = (sourceAuthorizationDigest: string, saleId: string, originSalt: string) =>
  ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["bytes32", "bytes32", "bytes32"],
      [sourceAuthorizationDigest, ethers.id(saleId), originSalt],
    ),
  );

// --- V2 fixtures --------------------------------------------------------------------------

// user_pull: revision 3 of the fixture tracer corridor. One testnet throughout: Base Sepolia
// source (= origin), the Sepolia-anchored NET_A, Circle testnet USDC.
const BASE_MANIFEST_V2: Manifest = {
  ...BASE_MANIFEST,
  revision: "3",
  sourceKind: "user_pull",
  sourceFunder: ZERO_ADDRESS,
};

// solver_funded: one mainnet throughout. Ethereum DAI source (18 decimals) into OXDAI on an
// L1-mainnet-anchored Aztec network FIXTURE; the taker's long-tail pull is on Arbitrum One (or
// Base) and the sale's proceeds are that chain's native USDC (6 decimals), so refundAmount and
// source.amount are in different units. The funder, collector, network and corridor are FIXTURES.
const NET_MAIN: Network = {
  aztecChainId: "1",
  protocolVersion: "2070860440",
  rollupAddress: rep20("a3"),
  l1ChainId: "1",
  genesisOrNetworkDigest: rep32("9f"),
};
const SOLVER_FUNDER = rep20("f1");
const SOLVER_FUNDED_MANIFEST: Partial<Manifest> = {
  ...EIGHTEEN_DECIMAL_MANIFEST,
  corridorId: rep32("c4"),
  environment: "production",
  network: NET_MAIN,
  sourceKind: "solver_funded",
  sourceFunder: SOLVER_FUNDER,
};
const ARBITRUM_ONE = "42161";
const BASE_MAINNET = "8453";
const PROCEEDS_USDC: Record<string, string> = {
  [ARBITRUM_ONE]: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", // Arbitrum One native USDC
  [BASE_MAINNET]: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", // Base native USDC
};

type Origin = {
  originChainId: string;
  saleId: string;
  originSalt: string;
  refundToken: string;
  refundTokenDecimals: string;
  saleMinProceeds: string | null; // solver_funded only: refundAmount
};
const userPullOrigin = (m: Manifest): Origin => ({
  originChainId: m.sourceChainId as string,
  saleId: "",
  originSalt: rep32("e1"), // FIXTURE: a venue-held per-intent secret
  refundToken: m.sourceToken as string,
  refundTokenDecimals: m.sourceDecimals as string,
  saleMinProceeds: null,
});
const solverFundedOrigin = (chainId: string): Origin => ({
  originChainId: chainId,
  saleId: "sale_fixture0001",
  originSalt: rep32("e2"), // FIXTURE: a venue-held per-intent secret
  refundToken: PROCEEDS_USDC[chainId]!,
  refundTokenDecimals: "6",
  // 1.004713 USDC: the sale's committed minimum output for this fixture order.
  saleMinProceeds: "1004713",
});
// The taker's origin Permit2 pull to the seller wallet, for solver_funded (FIXTURE digest).
const SOLVER_FUNDED_EXECUTION: Partial<Execution> = { sourceAuthorizationDigest: rep32("7a") };

// --- V2 manifest vectors ------------------------------------------------------------------

const MANIFEST_V2_CASES: { name: string; manifest: Partial<Manifest> }[] = [
  { name: "baseline-user-pull", manifest: {} },
  { name: "solver-funded", manifest: SOLVER_FUNDED_MANIFEST },
  {
    name: "solver-funded-other-funder",
    manifest: { ...SOLVER_FUNDED_MANIFEST, sourceFunder: rep20("f2") },
  },
  { name: "next-revision", manifest: { revision: "4" } },
];
const manifestV2Vectors = MANIFEST_V2_CASES.map(({ name, manifest }) => {
  const message = { ...BASE_MANIFEST_V2, ...manifest } as Manifest;
  return { name, message, manifestDigest: manifestV2Digest(message) };
});

// --- V2 preview and terms vectors ---------------------------------------------------------

// The V2 domain: V1's name, version and salt; chainId is originChainId.
const domainV2 = (name: string, originChainId: string, environment: string, network: Network) =>
  domainFor(name, originChainId, environment, network);

const deriveV2 = (manifest: Manifest, policy: Policy, caller: Caller, origin: Origin) => {
  // The V1 derivation, under the V2 manifest digest: the corridor binds CorridorManifestV2.
  const { bindingMessage: b1, preview: p1 } = derive(manifest, policy, caller);
  const corridor = { ...p1.destination.corridor, manifestDigest: manifestV2Digest(manifest) };
  const bindingMessage = { ...b1, manifestDigest: corridor.manifestDigest };
  // The binding is V1's RecipientBinding, signed on originChainId like every V2 taker signature.
  const bindingDomain = domainV2(
    BINDING_DOMAIN_NAME,
    origin.originChainId,
    manifest.environment as string,
    manifest.network,
  );
  const bindingDigest = ethers.TypedDataEncoder.hash(bindingDomain, BINDING_TYPES, bindingMessage);
  const solverFunded = manifest.sourceKind === "solver_funded";
  const preview = {
    ...p1,
    protocolVersion: PREVIEW_V2_PROTOCOL_VERSION,
    destination: { ...p1.destination, corridor },
    refundAmount: solverFunded ? (origin.saleMinProceeds as string) : p1.refundAmount,
    recipientBindingDigest: bindingDigest,
    sourceKind: manifest.sourceKind as string,
    sourceFunder: manifest.sourceFunder as string,
    originChainId: origin.originChainId,
    refundToken: origin.refundToken,
    refundTokenDecimals: origin.refundTokenDecimals,
  };
  return { bindingMessage, bindingDomain, bindingDigest, preview };
};

const PREVIEW_V2_CASES: {
  name: string;
  manifest?: Partial<Manifest>;
  policy?: Partial<Policy>;
  caller?: Partial<Caller>;
  origin?: Partial<Origin>;
  originChain?: string;
}[] = [
  { name: "baseline-user-pull" },
  {
    name: "solver-funded",
    manifest: SOLVER_FUNDED_MANIFEST,
    policy: EIGHTEEN_DECIMAL_POLICY,
    caller: { amount: (10n ** 18n).toString() },
  },
  {
    name: "solver-funded-base-origin",
    manifest: SOLVER_FUNDED_MANIFEST,
    policy: EIGHTEEN_DECIMAL_POLICY,
    caller: { amount: (10n ** 18n).toString() },
    originChain: BASE_MAINNET,
  },
  {
    name: "solver-funded-other-funder",
    manifest: { ...SOLVER_FUNDED_MANIFEST, sourceFunder: rep20("f2") },
    policy: EIGHTEEN_DECIMAL_POLICY,
    caller: { amount: (10n ** 18n).toString() },
  },
  {
    name: "solver-funded-other-min-proceeds",
    manifest: SOLVER_FUNDED_MANIFEST,
    policy: EIGHTEEN_DECIMAL_POLICY,
    caller: { amount: (10n ** 18n).toString() },
    origin: { saleMinProceeds: "1004714" },
  },
];
const originFor = (m: Manifest, chain?: string, o?: Partial<Origin>): Origin => ({
  ...(m.sourceKind === "solver_funded"
    ? solverFundedOrigin(chain ?? ARBITRUM_ONE)
    : userPullOrigin(m)),
  ...o,
});
const previewV2Vectors = PREVIEW_V2_CASES.map(
  ({ name, manifest, policy, caller, origin, originChain }) => {
    const m = { ...BASE_MANIFEST_V2, ...manifest } as Manifest;
    const p = { ...BASE_POLICY, ...policy };
    const c = { ...BASE_CALLER, ...caller };
    const o = originFor(m, originChain, origin);
    const { bindingMessage, bindingDomain, bindingDigest, preview } = deriveV2(m, p, c, o);
    const domain = domainV2(
      PREVIEW_DOMAIN_NAME,
      o.originChainId,
      m.environment as string,
      m.network,
    );
    return {
      name,
      inputs: {
        manifest: m,
        policy: policyWire(p),
        caller: c,
        origin: { ...o, saleMinProceeds: o.saleMinProceeds ?? undefined },
      },
      recipientBinding: { message: bindingMessage, domain: bindingDomain, digest: bindingDigest },
      message: preview,
      domain,
      domainSeparator: ethers.TypedDataEncoder.hashDomain(domain),
      structHash: previewV2Encoder.hashStruct("ShieldedPreviewV2", preview),
      digest: ethers.TypedDataEncoder.hash(domain, PREVIEW_V2_TYPES, preview),
    };
  },
);
const previewV2ByName = Object.fromEntries(previewV2Vectors.map((v) => [v.name, v]));

const termsV2From = (
  preview: (typeof previewV2Vectors)[number]["message"],
  e: Execution,
  originRef: string,
) => {
  const {
    sourceKind,
    sourceFunder,
    originChainId,
    refundToken,
    refundTokenDecimals,
    ...v1Preview
  } = preview;
  return {
    ...termsFrom({ ...v1Preview, protocolVersion: PREVIEW_PROTOCOL_VERSION }, e),
    protocolVersion: TERMS_V2_PROTOCOL_VERSION,
    sourceKind,
    sourceFunder,
    originChainId,
    originRef,
    refundToken,
    refundTokenDecimals,
  };
};
type TermsV2 = ReturnType<typeof termsV2From>;

const TERMS_V2_CASES: {
  name: string;
  preview: string;
  execution?: Partial<Execution>;
  origin?: Partial<Origin>;
}[] = [
  { name: "baseline-user-pull", preview: "baseline-user-pull" },
  {
    name: "user-pull-other-source-authorization",
    preview: "baseline-user-pull",
    execution: { sourceAuthorizationDigest: rep32("5b") },
  },
  {
    name: "user-pull-other-origin-salt",
    preview: "baseline-user-pull",
    origin: { originSalt: rep32("e3") },
  },
  { name: "solver-funded", preview: "solver-funded" },
  {
    name: "solver-funded-other-sale-id",
    preview: "solver-funded",
    origin: { saleId: "sale_fixture0002" },
  },
  {
    name: "solver-funded-other-origin-salt",
    preview: "solver-funded",
    origin: { originSalt: rep32("e4") },
  },
  {
    name: "solver-funded-other-origin-pull",
    preview: "solver-funded",
    execution: { sourceAuthorizationDigest: rep32("7b") },
  },
  {
    name: "solver-funded-other-intent-id",
    preview: "solver-funded",
    execution: { intentId: "xi_fixture0002" },
    // Another intent draws its own salt (SPEC §5.1: never reused across intents).
    origin: { originSalt: rep32("e5") },
  },
  ...PREVIEW_V2_CASES.filter((c) => !["baseline-user-pull", "solver-funded"].includes(c.name)).map(
    (c) => ({ name: c.name, preview: c.name }),
  ),
];
const termsV2Vectors = await Promise.all(
  TERMS_V2_CASES.map(async ({ name, preview, execution, origin }) => {
    const pv = previewV2ByName[preview];
    if (!pv) throw new Error(`${name}: no V2 preview vector ${preview}`);
    const solverFunded = pv.message.sourceKind === "solver_funded";
    const e = {
      ...BASE_EXECUTION,
      ...(solverFunded ? SOLVER_FUNDED_EXECUTION : {}),
      ...execution,
    };
    const o = { ...pv.inputs.origin, ...origin };
    const originRef = originRefOf(e.sourceAuthorizationDigest, o.saleId, o.originSalt);
    const message: TermsV2 = termsV2From(pv.message, e, originRef);
    if (message.source.wallet !== ADDR_0) throw new Error(`${name}: the signer is WALLET_0`);
    if (message.refundAddress !== message.source.wallet) {
      throw new Error(`${name}: V2 refunds go to the origin wallet`);
    }
    if (solverFunded && message.refundAmount === message.source.amount) {
      throw new Error(`${name}: refundAmount must not coincide with source.amount`);
    }
    const domain = domainV2(
      TERMS_DOMAIN_NAME,
      message.originChainId,
      message.environment,
      message.destination.network,
    );
    if (domain.chainId !== pv.recipientBinding.domain.chainId) {
      throw new Error(`${name}: the taker signs the binding and the terms on one chain`);
    }
    const digest = ethers.TypedDataEncoder.hash(domain, TERMS_V2_TYPES, message);
    const signature = ethers.Signature.from(
      await WALLET_0.signTypedData(domain, TERMS_V2_TYPES, message),
    ).serialized;
    if (ethers.recoverAddress(digest, signature).toLowerCase() !== message.source.wallet) {
      throw new Error(`${name}: signature does not recover the source wallet`);
    }
    return {
      name,
      previewVector: preview,
      // Venue-held preimage, published here only because these are FIXTURES (SPEC §5.1: it
      // never leaves the venue, and originRef never leaves the signed terms).
      originRefInputs: {
        sourceAuthorizationDigest: e.sourceAuthorizationDigest,
        saleId: o.saleId,
        originSalt: o.originSalt,
      },
      message,
      domain,
      domainSeparator: ethers.TypedDataEncoder.hashDomain(domain),
      destinationHash: termsV2Encoder.hashStruct("ShieldedDestination", message.destination),
      structHash: termsV2Encoder.hashStruct("ShieldedTermsV2", message),
      digest,
      signer: message.source.wallet,
      signature,
    };
  }),
);

// Distinct across V2 and from every V1 digest (a V2 hash never collides with a V1 one).
for (const [set, list] of [
  ["v2-manifest", manifestV2Vectors.map((v): [string, string] => [v.name, v.manifestDigest])],
  ["v2-preview", previewV2Vectors.map((v): [string, string] => [v.name, v.digest])],
  ["v2-terms", termsV2Vectors.map((v): [string, string] => [v.name, v.digest])],
] as const) {
  for (const [name, digest] of list) {
    const other = seen.get(digest);
    if (other) throw new Error(`${set}/${name} and ${other} share a digest`);
    seen.set(digest, `${set}/${name}`);
  }
}

// --- V2 refusals: expectations are DATA ----------------------------------------------------
//
// V1's codes apply unchanged to the V1 members. Each terms refusal carries its `context`: the
// corridor manifest the terms name and the firm quote's `from_chain_id`. New codes:
//   source_kind_unknown       sourceKind is not "user_pull" or "solver_funded"
//   source_kind_mismatch      the terms' sourceKind is not its manifest's
//   source_funder_mismatch    user_pull with a nonzero sourceFunder, solver_funded with a zero
//                             one, or a sourceFunder other than its manifest's
//   origin_chain_mismatch     user_pull: originChainId != source.chainId; solver_funded:
//                             originChainId != the quote's from_chain_id
//   origin_ref_zero           originRef is bytes32 zero
//   refund_address_mismatch   refundAddress != source.wallet (V2 refunds go to the origin wallet)
//   refund_token_mismatch     user_pull: refundToken != source.token or refundTokenDecimals !=
//                             the manifest's sourceDecimals; solver_funded: refundToken or
//                             refundTokenDecimals != the quote's min_sale_proceeds
//   refund_amount_mismatch    solver_funded: refundAmount != the quote's min_sale_proceeds.amount
//   settlement_deadline_too_far
//                             solver_funded: settlementServiceDeadline > context.now + 86400 - the
//                             refund margin (14400 s default). A client sanity cap (SPEC 0.19
//                             §5.1); the venue MUST of §2.3 "Refund in time" is what binds.
//
// Check order (SPEC 0.19 §5.1): the first failing check is the refusal. protocolVersion, the V1
// member checks, sourceKind, sourceFunder, originChainId, originRef, refundAddress, refundToken and
// refundTokenDecimals, refundAmount, then the settlementServiceDeadline cap. A case may break
// more than one rule only where the rules are coupled (originChainId and the proceeds token).
//   manifest_type_mismatch    a CorridorManifestV2 below revision 3, or a CorridorManifestV1 at 3
//                             or above

const termsV2ByName = Object.fromEntries(termsV2Vectors.map((v) => [v.name, v.message]));
const manifestOf = (name: string) => previewV2ByName[name]!.inputs.manifest as Manifest;
// The firm quote's committed minimum proceeds (SPEC §3.6 `min_sale_proceeds`) a solver_funded
// refund is held to; a user_pull quote (no long-tail sale) carries none.
const solverOrigin = previewV2ByName["solver-funded"]!.inputs.origin;
const SOLVER_MIN_SALE_PROCEEDS = {
  chain_id: Number(solverOrigin.originChainId),
  asset_id: solverOrigin.refundToken,
  decimals: Number(solverOrigin.refundTokenDecimals),
  amount: solverOrigin.saleMinProceeds as string,
};
// SPEC 0.19 §5.1 client sanity cap: a solver_funded settlementServiceDeadline is at most the
// client's clock at signing plus the 24-hour terminal bound less the refund margin (the venue's
// configured margin, else 14400 s). The fixture clock puts the solver-funded vector's deadline
// (1900003600) exactly at the cap, which is inclusive.
const TERMINAL_BOUND_SECONDS = 86400;
const DEFAULT_REFUND_MARGIN_SECONDS = 14400;
const SOLVER_SETTLEMENT_DEADLINE_CAP = 1900003600;
const SOLVER_SIGNING_NOW =
  SOLVER_SETTLEMENT_DEADLINE_CAP - TERMINAL_BOUND_SECONDS + DEFAULT_REFUND_MARGIN_SECONDS;
type Ctx = {
  manifest: Manifest;
  now?: number;
  quote: {
    from_chain_id: number;
    min_sale_proceeds?: typeof SOLVER_MIN_SALE_PROCEEDS;
  };
};
const userPullCtx: Ctx = {
  manifest: manifestOf("baseline-user-pull"),
  quote: { from_chain_id: 84532 },
};
const solverCtx: Ctx = {
  manifest: manifestOf("solver-funded"),
  now: SOLVER_SIGNING_NOW,
  quote: { from_chain_id: 42161, min_sale_proceeds: SOLVER_MIN_SALE_PROCEEDS },
};
// The same order quoted on Base: a well-formed quote whose min_sale_proceeds is on its origin.
const solverBaseCtx: Ctx = {
  ...solverCtx,
  quote: {
    from_chain_id: 8453,
    min_sale_proceeds: {
      ...SOLVER_MIN_SALE_PROCEEDS,
      chain_id: 8453,
      asset_id: PROCEEDS_USDC[BASE_MAINNET]!,
    },
  },
};
const U = termsV2ByName["baseline-user-pull"]!;
const S = termsV2ByName["solver-funded"]!;
if (
  S.refundAmount !== SOLVER_MIN_SALE_PROCEEDS.amount ||
  S.refundToken !== SOLVER_MIN_SALE_PROCEEDS.asset_id ||
  S.refundTokenDecimals !== String(SOLVER_MIN_SALE_PROCEEDS.decimals)
) {
  throw new Error("solver_funded refund is not the quote's min_sale_proceeds");
}
for (const t of termsV2Vectors) {
  if (
    t.message.sourceKind === "solver_funded" &&
    BigInt(t.message.settlementServiceDeadline) > BigInt(SOLVER_SETTLEMENT_DEADLINE_CAP)
  ) {
    throw new Error(`${t.name}: settlementServiceDeadline is past the client sanity cap`);
  }
}
const termsV2Refusals = (
  [
    [
      "source-kind-unknown",
      U,
      userPullCtx,
      { sourceKind: "solver_pull" },
      "source_kind_unknown",
      "sourceKind",
    ],
    ["source-kind-empty", U, userPullCtx, { sourceKind: "" }, "source_kind_unknown", "sourceKind"],
    ["source-kind-not-manifests", U, solverCtx, {}, "source_kind_mismatch", "sourceKind"],
    [
      "user-pull-nonzero-funder",
      U,
      userPullCtx,
      { sourceFunder: SOLVER_FUNDER },
      "source_funder_mismatch",
      "sourceFunder",
    ],
    [
      "solver-funded-zero-funder",
      S,
      solverCtx,
      { sourceFunder: ZERO_ADDRESS },
      "source_funder_mismatch",
      "sourceFunder",
    ],
    [
      "solver-funded-other-funder-than-manifest",
      S,
      solverCtx,
      { sourceFunder: rep20("f2") },
      "source_funder_mismatch",
      "sourceFunder",
    ],
    [
      "user-pull-origin-chain-not-source",
      U,
      userPullCtx,
      { originChainId: ARBITRUM_ONE },
      "origin_chain_mismatch",
      "originChainId",
    ],
    [
      "solver-funded-origin-chain-not-quote",
      S,
      solverBaseCtx,
      {},
      "origin_chain_mismatch",
      "originChainId",
    ],
    ["origin-chain-zero", S, solverCtx, { originChainId: "0" }, "chain_id_zero", "originChainId"],
    ["origin-ref-zero", S, solverCtx, { originRef: hex32(0n) }, "origin_ref_zero", "originRef"],
    [
      "origin-ref-not-bytes32",
      S,
      solverCtx,
      { originRef: rep20("7a") },
      "not_bytes32",
      "originRef",
    ],
    [
      "refund-address-not-origin-wallet",
      S,
      solverCtx,
      { refundAddress: rep20("ad") },
      "refund_address_mismatch",
      "refundAddress",
    ],
    [
      "user-pull-refund-token-not-source",
      U,
      userPullCtx,
      { refundToken: rep20("5d") },
      "refund_token_mismatch",
      "refundToken",
    ],
    [
      "user-pull-refund-decimals-not-source",
      U,
      userPullCtx,
      { refundTokenDecimals: "18" },
      "refund_token_mismatch",
      "refundTokenDecimals",
    ],
    [
      "solver-funded-refund-token-zero",
      S,
      solverCtx,
      { refundToken: ZERO_ADDRESS },
      "evm_address_zero",
      "refundToken",
    ],
    [
      "refund-decimals-over-uint8",
      S,
      solverCtx,
      { refundTokenDecimals: (UINT8_MAX + 1n).toString() },
      "uint_out_of_range",
      "refundTokenDecimals",
    ],
    [
      "solver-funded-refund-amount-not-quoted-minimum",
      S,
      solverCtx,
      { refundAmount: (BigInt(SOLVER_MIN_SALE_PROCEEDS.amount) - 1n).toString() },
      "refund_amount_mismatch",
      "refundAmount",
    ],
    [
      "solver-funded-refund-token-not-quoted-proceeds",
      S,
      solverCtx,
      { refundToken: rep20("5e") },
      "refund_token_mismatch",
      "refundToken",
    ],
    [
      "solver-funded-refund-decimals-not-quoted-proceeds",
      S,
      solverCtx,
      { refundTokenDecimals: "18" },
      "refund_token_mismatch",
      "refundTokenDecimals",
    ],
    [
      "solver-funded-refund-amount-zero",
      S,
      solverCtx,
      { refundAmount: "0" },
      "amount_zero",
      "refundAmount",
    ],
    [
      "solver-funded-settlement-deadline-past-terminal-bound",
      S,
      solverCtx,
      { settlementServiceDeadline: (SOLVER_SETTLEMENT_DEADLINE_CAP + 1).toString() },
      "settlement_deadline_too_far",
      "settlementServiceDeadline",
    ],
    [
      "protocol-version-v1",
      U,
      userPullCtx,
      { protocolVersion: TERMS_PROTOCOL_VERSION },
      "terms_version_unsupported",
      "protocolVersion",
    ],
  ] as [string, TermsV2, Ctx, Partial<TermsV2>, string, string][]
).map(([name, base, context, terms, code, field]) => ({
  name,
  context,
  message: { ...base, ...terms },
  error: { code, field },
}));
// Accepted terms with their context: the inclusive boundary of the settlementServiceDeadline cap.
const termsV2Accepts = [
  { name: "solver-funded-settlement-deadline-at-cap", context: solverCtx, message: S },
];
if (BigInt(S.settlementServiceDeadline) !== BigInt(SOLVER_SETTLEMENT_DEADLINE_CAP)) {
  throw new Error("the at-cap accept vector is not at the cap");
}
const manifestV2Refusals = (
  [
    ["revision-1", { revision: "1" }, "manifest_type_mismatch", "revision"],
    ["revision-2", { revision: "2" }, "manifest_type_mismatch", "revision"],
    ["source-kind-unknown", { sourceKind: "solver_pull" }, "source_kind_unknown", "sourceKind"],
    [
      "user-pull-nonzero-funder",
      { sourceFunder: SOLVER_FUNDER },
      "source_funder_mismatch",
      "sourceFunder",
    ],
    [
      "solver-funded-zero-funder",
      { sourceKind: "solver_funded" },
      "source_funder_mismatch",
      "sourceFunder",
    ],
  ] as [string, Partial<Manifest>, string, string][]
).map(([name, manifest, code, field]) => ({
  name,
  message: { ...BASE_MANIFEST_V2, ...manifest },
  error: { code, field },
}));
// The converse: a CorridorManifestV1 message claiming revision 3 or later.
const manifestV1Refusals = (
  [
    ["v1-revision-3", { revision: "3" }, "manifest_type_mismatch", "revision"],
    ["v1-revision-4", { revision: "4" }, "manifest_type_mismatch", "revision"],
  ] as [string, Partial<Manifest>, string, string][]
).map(([name, manifest, code, field]) => ({
  name,
  message: { ...BASE_MANIFEST, ...manifest },
  error: { code, field },
}));

// --- V2 output -----------------------------------------------------------------------------

const outV2 = {
  version: 1,
  status: "APPROVED",
  decidedBy: DECIDED_BY,
  generator: "packages/spec/conformance/generate-shielded-terms.ts",
  source:
    "SPEC 0.18 §5.1 (xochi-sdk item 517, Riddler item 516; owner decisions D6 and option A): " +
    "ShieldedTermsV1 / ShieldedPreviewV1 / CorridorManifestV1 of shielded-terms.json plus the " +
    "solver-funded source members",
  baseline: "./shielded-terms.json",
  constants: {
    termsProtocolVersion: TERMS_V2_PROTOCOL_VERSION,
    previewProtocolVersion: PREVIEW_V2_PROTOCOL_VERSION,
    termsDomainName: TERMS_DOMAIN_NAME,
    previewDomainName: PREVIEW_DOMAIN_NAME,
    bindingDomainName: BINDING_DOMAIN_NAME,
    domainVersion: DOMAIN_VERSION,
    domainChainId: "originChainId",
    sourceKinds: SOURCE_KINDS,
    manifestV2FirstRevision: MANIFEST_V2_FIRST_REVISION.toString(),
    executionMembers: EXECUTION_MEMBERS_V2,
    originRef:
      "keccak256(abi.encode(bytes32 sourceAuthorizationDigest, bytes32 keccak256(bytes(saleId)), " +
      "bytes32 originSalt))",
  },
  types: {
    terms: { encodeType: TERMS_V2_ENCODE_TYPE, typehash: ethers.id(TERMS_V2_ENCODE_TYPE) },
    preview: { encodeType: PREVIEW_V2_ENCODE_TYPE, typehash: ethers.id(PREVIEW_V2_ENCODE_TYPE) },
    manifest: {
      encodeType: MANIFEST_V2_ENCODE_TYPE,
      typehash: ethers.id(MANIFEST_V2_ENCODE_TYPE),
    },
  },
  signerIsTestKey: true,
  manifest: { vectors: manifestV2Vectors, refusals: manifestV2Refusals },
  manifestV1: { refusals: manifestV1Refusals },
  preview: { vectors: previewV2Vectors },
  terms: { vectors: termsV2Vectors, refusals: termsV2Refusals, accepts: termsV2Accepts },
  decided: [
    {
      item: "protocolVersion literals",
      reason: `"${TERMS_V2_PROTOCOL_VERSION}" for V2 terms, "${PREVIEW_V2_PROTOCOL_VERSION}" for the V2 preview.`,
    },
    {
      item: "domain chainId",
      reason:
        "originChainId for the terms, the preview and the V2 recipient binding, so the taker signs " +
        "every V2 message (origin pull, binding, terms) on the one chain its wallet is on. For " +
        "user_pull originChainId = source.chainId, which is V1's rule. Name, version and salt are V1's.",
    },
    {
      item: "originRef derivation",
      reason:
        "keccak256(abi.encode(sourceAuthorizationDigest, keccak256(bytes(saleId)), originSalt)); " +
        "originSalt is 32 random bytes per intent held by the venue, so originRef cannot be linked " +
        'to the public origin pull. saleId is "" for user_pull.',
    },
    {
      item: "refund (D6)",
      reason:
        "refundAddress = source.wallet (the origin wallet). user_pull: refundToken = source.token, " +
        "refundTokenDecimals = the manifest's sourceDecimals, refundAmount = source.amount. " +
        "solver_funded: refundToken, refundTokenDecimals and refundAmount are the firm quote's " +
        "min_sale_proceeds (the committed minimum proceeds on originChainId, shown to the taker). " +
        "solver_funded refundAmount is a floor. A refund is owed only for a payout that failed " +
        "after a successful atomic pull: under atomic_sale (SPEC 0.19 §2.3) it is the realized " +
        "proceeds of the sale, never less than refundAmount; a solver_fronted pull waits for the " +
        "payout to be final, so there the refund members bind only what the venue owes if it " +
        "breaks that rule.",
    },
    {
      item: "settlement deadline (0.19)",
      reason:
        "solver_funded client sanity cap: settlementServiceDeadline <= the client's clock at " +
        "signing (context.now) + 86400 - the refund margin (the venue's configured margin, else " +
        "14400), inclusive, refused before signing as settlement_deadline_too_far. It catches " +
        "terms that are plainly too late; it does not show the venue chose its deadline " +
        "correctly. What binds is the venue MUST of SPEC 0.19 §2.3: every payout transaction " +
        "expires by settlementServiceDeadline, the refund starts only once an Aztec block past it " +
        "is final without the payout, and the deadline is at most the quote's issue time + 86400 " +
        "less the venue's refund margin. execution_order is not signed, so the cap holds under " +
        "atomic_sale and solver_fronted alike; no member is added and no digest moves.",
    },
  ],
};

const MANIFEST_V2 = typed(MANIFEST_V2_TYPES.CorridorManifestV2, { NetworkIdentity: NETWORK });
const CODES_V2 = [
  ...CODES,
  "source_kind_unknown",
  "source_kind_mismatch",
  "source_funder_mismatch",
  "origin_chain_mismatch",
  "origin_ref_zero",
  "refund_address_mismatch",
  "refund_token_mismatch",
  "refund_amount_mismatch",
  "settlement_deadline_too_far",
  "manifest_type_mismatch",
];
const CONTEXT = obj(
  {
    manifest: MANIFEST_V2,
    now: { type: "integer" },
    quote: obj(
      {
        from_chain_id: { type: "integer" },
        min_sale_proceeds: obj({
          chain_id: { type: "integer" },
          asset_id: ADDR,
          decimals: { type: "integer" },
          amount: UINT,
        }),
      },
      ["min_sale_proceeds"],
    ),
  },
  ["now"],
);
const schemaV2 = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://xochi.fi/spec/conformance/shielded-terms-v2.schema.json",
  title:
    "Shielded settlement V2 terms, preview and manifest vectors: solver-funded sources (APPROVED)",
  description:
    "ShieldedTermsV2, ShieldedPreviewV2 and CorridorManifestV2 (revision 3 on): the V1 types of " +
    "shielded-terms.json plus sourceKind, sourceFunder, originChainId, originRef, refundToken and " +
    "refundTokenDecimals (terms) or sourceKind and sourceFunder (manifest). Generated with ethers " +
    "primitives, independently of @xochi/signer and Riddler. uint values are decimal strings; " +
    "bytes/addresses lowercase hex.",
  ...obj({
    version: { const: 1 },
    status: { const: "APPROVED" },
    decidedBy: STR,
    generator: STR,
    source: STR,
    baseline: { const: "./shielded-terms.json" },
    constants: obj({
      termsProtocolVersion: { const: TERMS_V2_PROTOCOL_VERSION },
      previewProtocolVersion: { const: PREVIEW_V2_PROTOCOL_VERSION },
      termsDomainName: { const: TERMS_DOMAIN_NAME },
      previewDomainName: { const: PREVIEW_DOMAIN_NAME },
      bindingDomainName: { const: BINDING_DOMAIN_NAME },
      domainVersion: { const: DOMAIN_VERSION },
      domainChainId: { const: "originChainId" },
      sourceKinds: { type: "array", items: { enum: SOURCE_KINDS } },
      manifestV2FirstRevision: UINT,
      executionMembers: { type: "array", items: STR },
      originRef: STR,
    }),
    types: obj({ terms: TYPE_ENTRY, preview: TYPE_ENTRY, manifest: TYPE_ENTRY }),
    signerIsTestKey: { const: true },
    manifest: obj({
      vectors: arr(obj({ name: STR, message: MANIFEST_V2, manifestDigest: HEX32 })),
      refusals: REFUSAL(CODES_V2),
    }),
    manifestV1: obj({ refusals: REFUSAL(CODES_V2) }),
    preview: obj({
      vectors: arr(
        obj({
          name: STR,
          inputs: obj({ manifest: MANIFEST_V2, policy: LOOSE, caller: LOOSE, origin: LOOSE }),
          recipientBinding: obj({ message: LOOSE, domain: DOMAIN, digest: HEX32 }),
          message: typed(PREVIEW_V2_TYPES.ShieldedPreviewV2, NESTED),
          domain: DOMAIN,
          domainSeparator: HEX32,
          structHash: HEX32,
          digest: HEX32,
        }),
      ),
    }),
    terms: obj({
      vectors: arr(
        obj({
          name: STR,
          previewVector: STR,
          originRefInputs: obj({
            sourceAuthorizationDigest: HEX32,
            saleId: { type: "string" },
            originSalt: HEX32,
          }),
          message: typed(TERMS_V2_TYPES.ShieldedTermsV2, NESTED),
          domain: DOMAIN,
          domainSeparator: HEX32,
          destinationHash: HEX32,
          structHash: HEX32,
          digest: HEX32,
          signer: ADDR,
          signature: SIG_ECDSA,
        }),
      ),
      refusals: arr(
        obj({
          name: STR,
          context: CONTEXT,
          message: LOOSE,
          error: obj({ code: { enum: CODES_V2 }, field: STR }),
        }),
      ),
      accepts: arr(obj({ name: STR, context: CONTEXT, message: LOOSE })),
    }),
    decided: arr(obj({ item: STR, reason: STR })),
  }),
};

writeVectors("shielded-terms-v2.json", outV2, {
  schema: schemaV2,
  summary:
    `wrote shielded-terms-v2.json: ${manifestV2Vectors.length} manifests, ` +
    `${previewV2Vectors.length} previews, ${termsV2Vectors.length} terms, ` +
    `${manifestV2Refusals.length + manifestV1Refusals.length + termsV2Refusals.length} refusals`,
});
