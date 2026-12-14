#!/usr/bin/env node
// Generates `stealth-identity.json`: Stealth identity v2 (xochi-sdk `@xochi/signer`
// `stealth-identity.ts`). A 32-byte master secret yields the ERC-8441 128-byte keygen seed
// (spending || viewing || d || z), the scheme 1 keys and meta-address, and the ERC-8441 scheme 3
// encapsulation key and meta-address for ML-KEM-768 and ML-KEM-1024 from the same `(d, z)`.
//
// The master-secret-to-seed derivation is Xochi's own: ERC-8441 §2.1 allows any PRF that gives
// each component an independent output and its vectors start from the seed. ERC-8441 keygen
// itself is pinned to the ERC's official rows by `@xochi/signer`'s tests (vendored
// `erc8441-keygen.json`) and ML-KEM to NIST ACVP (`fips203-keygen-acvp.json`).
//
// INDEPENDENT OF @xochi/signer: HKDF and SHA-256 are @noble/hashes, the curve is @noble/curves,
// ML-KEM is @noble/post-quantum (FIPS 203 KeyGen_internal), all called directly here.
// Implementations meet only at the committed JSON. Every secret here is a TEST value and must
// never hold funds.
//
// Run: npm run generate:stealth-identity -w @xochi/spec   (SPEC_VECTORS_DIR overrides the dir)

import { secp256k1 } from "@noble/curves/secp256k1";
import { expand, extract } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_kem1024, ml_kem768 } from "@noble/post-quantum/ml-kem.js";

import { arr, HEX32, obj, STR, writeVectors } from "./_lib.js";

// --- Literals ----------------------------------------------------------------------------

const LABEL = "xochi.stealth.identity.v2";
/** ethereum/ERCs commit of ERC-8441 the keygen follows; its vectors last changed at 4878022. */
const ERC8441_REVISION = "b7d20ab3bded22f22b838d1720e8f373a2ce690e";
/** The parameter set ERC-8441 names at that revision (`STEALTH_V2_ML_KEM`). */
const ACTIVE_PARAMETER_SET = "ML-KEM-768";
const ML_KEM = { "ML-KEM-768": ml_kem768, "ML-KEM-1024": ml_kem1024 } as const;
const EK_BYTES = { "ML-KEM-768": 1184, "ML-KEM-1024": 1568 } as const;
const N = secp256k1.CURVE.n;

// --- Derivation ----------------------------------------------------------------------------

const hex = (b: Uint8Array) => "0x" + bytesToHex(b);
const u256 = (b: Uint8Array) => BigInt(hex(b));

function scalar(prk: Uint8Array, name: string): { bytes: Uint8Array; index: number } {
  for (let i = 0; i < 256; i++) {
    const info = new Uint8Array([...utf8ToBytes(`${LABEL}/${name}`), i]);
    const okm = expand(sha256, prk, info, 32);
    const k = u256(okm);
    if (k > 0n && k < N) return { bytes: okm, index: i };
  }
  throw new Error(`${name}: no scalar in range`);
}

function derive(name: string, masterHex: string) {
  const master = hexToBytes(masterHex.slice(2));
  if (master.length !== 32) throw new Error(`${name}: master secret is not 32 bytes`);
  const prk = extract(sha256, master, utf8ToBytes(LABEL));
  const spending = scalar(prk, "spending");
  const viewing = scalar(prk, "viewing");
  const pqSpending = scalar(prk, "scheme-3/spending");
  const pqViewing = scalar(prk, "scheme-3/viewing");
  const d = expand(sha256, prk, utf8ToBytes(`${LABEL}/scheme-3/mlkem-d`), 32);
  const z = expand(sha256, prk, utf8ToBytes(`${LABEL}/scheme-3/mlkem-z`), 32);
  const identityId = expand(sha256, prk, utf8ToBytes(`${LABEL}/identity-id`), 16);
  const seed = new Uint8Array([...pqSpending.bytes, ...pqViewing.bytes, ...d, ...z]);
  const spendingPub = secp256k1.getPublicKey(spending.bytes, true);
  const viewingPub = secp256k1.getPublicKey(viewing.bytes, true);
  const mlKem = Object.fromEntries(
    (["ML-KEM-768", "ML-KEM-1024"] as const).map((set) => {
      const { publicKey: ek } = ML_KEM[set].keygen(new Uint8Array([...d, ...z]));
      if (ek.length !== EK_BYTES[set]) throw new Error(`${name}: ${set} ek length`);
      const meta = new Uint8Array([
        ...secp256k1.getPublicKey(pqSpending.bytes, true),
        ...secp256k1.getPublicKey(pqViewing.bytes, true),
        ...ek,
      ]);
      return [
        set,
        {
          encapsulation_key: hex(ek),
          meta_address: hex(meta),
          meta_address_bytes: meta.length,
        },
      ];
    }),
  );
  return {
    name,
    master_secret: masterHex,
    identity_id: hex(identityId),
    keygen_seed: hex(seed),
    spending_index: spending.index,
    viewing_index: viewing.index,
    spending_key: hex(spending.bytes),
    viewing_key: hex(viewing.bytes),
    spending_pub_key: hex(spendingPub),
    viewing_pub_key: hex(viewingPub),
    mlkem_d: hex(d),
    mlkem_z: hex(z),
    tracking_key: hex(new Uint8Array([...pqViewing.bytes, ...d, ...z])),
    scheme1_meta_address: `st:eth:0x${bytesToHex(spendingPub)}${bytesToHex(viewingPub)}`,
    ml_kem: mlKem,
  };
}

const sequential =
  "0x" + Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join("");
const vectors = [
  derive("master-sequential", sequential),
  derive("master-all-ff", "0x" + "ff".repeat(32)),
  derive(
    "master-hashed-label",
    hex(sha256(utf8ToBytes("xochi stealth identity v2 test vector 3"))),
  ),
];

const refusals = [
  {
    name: "master-31-bytes",
    master_secret: sequential.slice(0, -2),
    expected_error: "master_secret_invalid",
  },
  {
    name: "master-33-bytes",
    master_secret: sequential + "20",
    expected_error: "master_secret_invalid",
  },
];

// --- Schema --------------------------------------------------------------------------------

const HEXN = (bytes: number) => ({ type: "string", pattern: `^0x[0-9a-f]{${bytes * 2}}$` });
const mlKemEntry = (ek: number) =>
  obj({
    encapsulation_key: HEXN(ek),
    meta_address: HEXN(66 + ek),
    meta_address_bytes: { const: 66 + ek },
  });

const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://xochi.fi/spec/conformance/stealth-identity.schema.json",
  title: "@xochi/spec stealth-identity.json (Stealth identity v2 key derivation)",
  type: "object",
  required: [
    "description",
    "erc8441_revision",
    "parameter_set",
    "derivation",
    "vectors",
    "refusals",
  ],
  additionalProperties: false,
  properties: {
    description: STR,
    erc8441_revision: { type: "string", pattern: "^[0-9a-f]{40}$" },
    parameter_set: { enum: ["ML-KEM-768", "ML-KEM-1024"] },
    derivation: { type: "object" },
    vectors: arr(
      obj({
        name: STR,
        master_secret: HEX32,
        identity_id: HEXN(16),
        keygen_seed: HEXN(128),
        spending_index: { type: "integer", minimum: 0, maximum: 255 },
        viewing_index: { type: "integer", minimum: 0, maximum: 255 },
        spending_key: HEX32,
        viewing_key: HEX32,
        spending_pub_key: { type: "string", pattern: "^0x0[23][0-9a-f]{64}$" },
        viewing_pub_key: { type: "string", pattern: "^0x0[23][0-9a-f]{64}$" },
        scheme3_spending: `${LABEL}/scheme-3/spending || u8(i), 32 B, first i with 0 < u256be < n`,
        scheme3_viewing: `${LABEL}/scheme-3/viewing || u8(i), 32 B, first i with 0 < u256be < n`,
        mlkem_d: HEX32,
        mlkem_z: HEX32,
        tracking_key: HEXN(96),
        scheme1_meta_address: { type: "string", pattern: "^st:eth:0x[0-9a-f]{132}$" },
        ml_kem: obj({ "ML-KEM-768": mlKemEntry(1184), "ML-KEM-1024": mlKemEntry(1568) }),
      }),
    ),
    refusals: arr(
      obj({
        name: STR,
        master_secret: { type: "string", pattern: "^0x[0-9a-f]*$" },
        expected_error: { const: "master_secret_invalid" },
      }),
    ),
  },
};

writeVectors(
  "stealth-identity.json",
  {
    description:
      "Stealth identity v2: a 32-byte master secret derives scheme 1 keys and a separate ERC-8441 128-byte keygen seed (HKDF-SHA-256, Xochi labels, scalar rejection sampling). Scheme 3 includes an encapsulation key for ML-KEM-768 and ML-KEM-1024 from the same (d, z). Generated by conformance/generate-stealth-identity.ts with @noble/hashes, @noble/curves and @noble/post-quantum; never edit by hand. TEST secrets only.",
    erc8441_revision: ERC8441_REVISION,
    parameter_set: ACTIVE_PARAMETER_SET,
    derivation: {
      hkdf: "HKDF-SHA-256 (RFC 5869)",
      extract_salt: LABEL,
      spending: `${LABEL}/spending || u8(i), 32 B, first i with 0 < u256be < n`,
      viewing: `${LABEL}/viewing || u8(i), 32 B, first i with 0 < u256be < n`,
      scheme3_spending: `${LABEL}/scheme-3/spending || u8(i), 32 B, first i with 0 < u256be < n`,
      scheme3_viewing: `${LABEL}/scheme-3/viewing || u8(i), 32 B, first i with 0 < u256be < n`,
      mlkem_d: `${LABEL}/scheme-3/mlkem-d, 32 B`,
      mlkem_z: `${LABEL}/scheme-3/mlkem-z, 32 B`,
      identity_id: `${LABEL}/identity-id, 16 B`,
      keygen_seed: "scheme3_spending || scheme3_viewing || mlkem_d || mlkem_z (ERC-8441 §2.1)",
      ml_kem: "FIPS 203 ML-KEM.KeyGen_internal(d, z)",
      meta_address: "scheme3_spending_pub_key || scheme3_viewing_pub_key || ek (ERC-8441 §2.2)",
    },
    vectors,
    refusals,
  },
  {
    schema,
    summary: `wrote ${vectors.length} stealth-identity vectors, ${refusals.length} refusals`,
  },
);
