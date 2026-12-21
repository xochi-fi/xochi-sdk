// Stealth identity v2: stealth keys from a random master secret, never from a wallet signature.
//
// Identity v1 (`deriveStealthKeys` in `stealth-receive.ts`) is a pure function of one wallet
// signature over a fixed public message, so anyone who obtains or re-creates that signature holds
// the spending and viewing keys, and they cannot be rotated. v1 stays for scanning and claiming
// payments already made to it; new identities come from here.
//
// A 32-byte CSPRNG master yields separate ERC-5564 scheme 1 and ERC-8441 scheme 3
// keys. Scheme 1 retains the original labels so existing v2 backups restore the same
// payment keys. Scheme 3 keygen uses the independent "scheme-3/" labels and takes
// spending || viewing || d || z (ERC-8441 §2.1).
//
// HKDF-SHA-256 extracts with salt "xochi.stealth.identity.v2". Expand uses
// UTF8("xochi.stealth.identity.v2/" || name); for each scalar it appends the first
// u8(i) in 0..255 whose output lies in [1, n-1]. All key components are 32 bytes.
// The identity ID stays on its original 16-byte "identity-id" label.
//
// ERC-8441 leaves master-to-seed derivation to the implementation. ML-KEM-768
// and ML-KEM-1024 use the same (d, z). See STEALTH_V2_ML_KEM for the default.
//
// Erasure is best effort, as in `passkey-recipient.ts`: intermediate byte arrays are zeroed,
// but JavaScript cannot erase engine copies, hex strings or bigints.
//
// @see https://eips.ethereum.org/EIPS/eip-8441

import { secp256k1 } from "@noble/curves/secp256k1";
import { expand, extract } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_kem1024, ml_kem768 } from "@noble/post-quantum/ml-kem.js";

import { RefusalError, refuser } from "./shielded-values";
import type { StealthKeys } from "./stealth-receive";
import type { Hex } from "./types";

/** The identity version this module produces. v1 is the signature derivation. */
export const STEALTH_IDENTITY_V2 = 2;

/** ERC-5564 scheme id ERC-8441 assigns to the hybrid ML-KEM + secp256k1 scheme. */
export const STEALTH_PQ_SCHEME_ID = 3;

/** Length of the master secret. */
export const STEALTH_MASTER_SECRET_BYTES = 32;

/** Length of the ERC-8441 keygen seed: spending(32) || viewing(32) || d(32) || z(32). */
export const ERC8441_KEYGEN_SEED_BYTES = 128;

/** Length of the ERC-8441 tracking key: viewing_ec(32) || d(32) || z(32). */
export const ERC8441_TRACKING_KEY_BYTES = 96;

/** Length of a compressed secp256k1 point. */
const POINT_BYTES = 33;

/**
 * The ERC-8441 text these keys follow (ethereum/ERCs commit). Its `assets/erc-8441/vectors`
 * were last changed at 4878022015ce5cbaed9ad6c4c8afe4cca95b1983, and `test/vectors/erc8441-keygen.json`
 * vendors the keygen rows of that revision.
 */
export const ERC8441_REVISION = "b7d20ab3bded22f22b838d1720e8f373a2ce690e";

/** FIPS 203 parameter sets ERC-8441 may name. */
export type MlKemParameterSet = "ML-KEM-768" | "ML-KEM-1024";

/** FIPS 203 Table 3 sizes, in bytes. */
export const ML_KEM_SIZES: Readonly<
  Record<
    MlKemParameterSet,
    Readonly<{ encapsulationKey: number; decapsulationKey: number; ciphertext: number }>
  >
> = Object.freeze({
  "ML-KEM-768": Object.freeze({ encapsulationKey: 1184, decapsulationKey: 2400, ciphertext: 1088 }),
  "ML-KEM-1024": Object.freeze({
    encapsulationKey: 1568,
    decapsulationKey: 3168,
    ciphertext: 1568,
  }),
});

/**
 * The ML-KEM parameter set of identity v2: whatever ERC-8441 specifies at `ERC8441_REVISION`
 * (ML-KEM-768 today). The ERC's author has said it will move to ML-KEM-1024; this constant
 * moves with it and nothing else hardcodes the choice.
 */
export const STEALTH_V2_ML_KEM: MlKemParameterSet = "ML-KEM-768";

/** ERC-8441 meta-address length for a parameter set: spending_pk(33) || viewing_pk(33) || ek. */
export function erc8441MetaAddressBytes(
  parameterSet: MlKemParameterSet = STEALTH_V2_ML_KEM,
): number {
  return 2 * POINT_BYTES + mlKemSizes(parameterSet).encapsulationKey;
}

export type StealthIdentityRefusal =
  | "master_secret_invalid"
  | "seed_length"
  | "scalar_out_of_range"
  | "component_reuse"
  | "unsupported_parameter_set";

/** A refused identity derivation. No message carries key material. */
export class StealthIdentityError extends RefusalError<StealthIdentityRefusal> {
  override name = "StealthIdentityError";
}

const refuseIdentity = refuser(StealthIdentityError);

const LABEL = "xochi.stealth.identity.v2";
const HKDF_SALT = utf8ToBytes(LABEL);
const N = secp256k1.CURVE.n;

const ML_KEM = { "ML-KEM-768": ml_kem768, "ML-KEM-1024": ml_kem1024 } as const;

function mlKemSizes(parameterSet: MlKemParameterSet) {
  const sizes = Object.hasOwn(ML_KEM_SIZES, parameterSet) ? ML_KEM_SIZES[parameterSet] : undefined;
  if (!sizes) {
    return refuseIdentity(
      "unsupported_parameter_set",
      "parameterSet",
      "expected ML-KEM-768 or ML-KEM-1024",
    );
  }
  return sizes;
}

function u256be(bytes: Uint8Array): bigint {
  return BigInt(`0x${bytesToHex(bytes)}`);
}

function isValidScalar(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  const k = u256be(bytes);
  return k > 0n && k < N;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}

function checkMasterSecret(master: unknown): asserts master is Uint8Array {
  if (!(master instanceof Uint8Array) || master.length !== STEALTH_MASTER_SECRET_BYTES) {
    refuseIdentity(
      "master_secret_invalid",
      "masterSecret",
      `expected ${STEALTH_MASTER_SECRET_BYTES} bytes`,
    );
  }
}

/** A fresh 32-byte master secret from the platform CSPRNG (`crypto.getRandomValues`). */
export function generateStealthMasterSecret(): Uint8Array {
  return randomBytes(STEALTH_MASTER_SECRET_BYTES);
}

function withPrk<T>(master: Uint8Array, use: (prk: Uint8Array) => T): T {
  checkMasterSecret(master);
  const prk = extract(sha256, master, HKDF_SALT);
  try {
    return use(prk);
  } finally {
    prk.fill(0);
  }
}

function scalarComponent(
  prk: Uint8Array,
  name: "spending" | "viewing" | "scheme-3/spending" | "scheme-3/viewing",
): Uint8Array {
  const prefix = utf8ToBytes(`${LABEL}/${name}`);
  const info = new Uint8Array(prefix.length + 1);
  info.set(prefix);
  for (let i = 0; i < 256; i++) {
    info[prefix.length] = i;
    const okm = expand(sha256, prk, info, 32);
    if (isValidScalar(okm)) return okm;
    okm.fill(0);
  }
  return refuseIdentity("scalar_out_of_range", name, "no candidate in range");
}

/**
 * The ERC-8441 128-byte keygen seed of a master secret (the derivation in this file's header).
 * Refuses (`StealthIdentityError`) a master secret that is not 32 bytes. The caller zeroes the
 * returned seed when done.
 */
export function deriveErc8441KeygenSeed(masterSecret: Uint8Array): Uint8Array {
  return withPrk(masterSecret, (prk) => {
    const seed = new Uint8Array(ERC8441_KEYGEN_SEED_BYTES);
    const parts = [
      scalarComponent(prk, "scheme-3/spending"),
      scalarComponent(prk, "scheme-3/viewing"),
      expand(sha256, prk, utf8ToBytes(`${LABEL}/scheme-3/mlkem-d`), 32),
      expand(sha256, prk, utf8ToBytes(`${LABEL}/scheme-3/mlkem-z`), 32),
    ];
    parts.forEach((part, i) => {
      seed.set(part, 32 * i);
      part.fill(0);
    });
    return seed;
  });
}

/**
 * A 16-byte label of the identity, `0x` hex. It names the identity in a seed store or backup
 * without revealing a public key; it is not a key and derives nothing.
 */
export function stealthIdentityId(masterSecret: Uint8Array): Hex {
  return withPrk(masterSecret, (prk) => {
    const id = expand(sha256, prk, utf8ToBytes(`${LABEL}/identity-id`), 16);
    return `0x${bytesToHex(id)}` as Hex;
  });
}

/** The three outputs of ERC-8441 keygen (§2.1), plus the public keys as hex. */
export interface Erc8441Keys {
  parameterSet: MlKemParameterSet;
  /** `spending_sk`, the master key: never leaves the owner. */
  spendingKey: Uint8Array;
  /** `viewing_ec`. */
  viewingKey: Uint8Array;
  /** `spending_pk`, compressed SEC1, `0x` hex. */
  spendingPubKey: Hex;
  /** `viewing_pk_ec`, compressed SEC1, `0x` hex. */
  viewingPubKey: Hex;
  /** ML-KEM `(d, z)`, 64 bytes; `dk` expands from it when a scanner needs it. */
  kemSeed: Uint8Array;
  /** ML-KEM encapsulation key `ek`. */
  encapsulationKey: Uint8Array;
  /** Tracking key `viewing_ec || d || z` (96 bytes): MAY be delegated to a scanning service. */
  trackingKey: Uint8Array;
  /** Meta-address `spending_pk || viewing_pk_ec || ek` (ERC-8441 §2.2). */
  metaAddress: Uint8Array;
}

function compressed(scalar: Uint8Array): Uint8Array {
  return secp256k1.getPublicKey(scalar, true);
}

/**
 * ERC-8441 §2.1 keygen from a 128-byte seed, deterministic in the seed. Refuses
 * (`StealthIdentityError`): a seed of any other length (`seed_length`; never padded or cut), a
 * spending or viewing seed that is not a valid scalar (`scalar_out_of_range`; never reduced),
 * and a spending seed equal to the viewing seed, `d` or `z` (`component_reuse`). ML-KEM keygen is
 * FIPS 203 `ML-KEM.KeyGen_internal(d, z)`; `dk` is not kept.
 */
export function erc8441Keygen(
  seed: Uint8Array,
  parameterSet: MlKemParameterSet = STEALTH_V2_ML_KEM,
): Erc8441Keys {
  const sizes = mlKemSizes(parameterSet);
  if (!(seed instanceof Uint8Array) || seed.length !== ERC8441_KEYGEN_SEED_BYTES) {
    return refuseIdentity("seed_length", "seed", `expected ${ERC8441_KEYGEN_SEED_BYTES} bytes`);
  }
  const spendingKey = Uint8Array.from(seed.subarray(0, 32));
  const viewingKey = Uint8Array.from(seed.subarray(32, 64));
  const kemSeed = Uint8Array.from(seed.subarray(64, 128));
  const fail = (code: StealthIdentityRefusal, field: string, detail: string): never => {
    spendingKey.fill(0);
    viewingKey.fill(0);
    kemSeed.fill(0);
    return refuseIdentity(code, field, detail);
  };
  if (!isValidScalar(spendingKey)) fail("scalar_out_of_range", "spending_seed", "not in [1, n-1]");
  if (!isValidScalar(viewingKey)) fail("scalar_out_of_range", "viewing_ec_seed", "not in [1, n-1]");
  if (equalBytes(spendingKey, viewingKey)) {
    fail("component_reuse", "spending_seed", "equals viewing_ec_seed");
  }
  if (equalBytes(spendingKey, kemSeed.subarray(0, 32))) {
    fail("component_reuse", "spending_seed", "equals d");
  }
  if (equalBytes(spendingKey, kemSeed.subarray(32, 64))) {
    fail("component_reuse", "spending_seed", "equals z");
  }

  const { publicKey: ek, secretKey: dk } = ML_KEM[parameterSet].keygen(kemSeed);
  dk.fill(0);
  if (ek.length !== sizes.encapsulationKey) {
    throw new Error(`ML-KEM keygen returned ${ek.length} bytes for ${parameterSet}`);
  }
  const spendingPub = compressed(spendingKey);
  const viewingPub = compressed(viewingKey);
  const metaAddress = new Uint8Array(2 * POINT_BYTES + ek.length);
  metaAddress.set(spendingPub, 0);
  metaAddress.set(viewingPub, POINT_BYTES);
  metaAddress.set(ek, 2 * POINT_BYTES);
  const trackingKey = new Uint8Array(ERC8441_TRACKING_KEY_BYTES);
  trackingKey.set(viewingKey, 0);
  trackingKey.set(kemSeed, 32);
  return {
    parameterSet,
    spendingKey,
    viewingKey,
    spendingPubKey: `0x${bytesToHex(spendingPub)}` as Hex,
    viewingPubKey: `0x${bytesToHex(viewingPub)}` as Hex,
    kemSeed,
    encapsulationKey: Uint8Array.from(ek),
    trackingKey,
    metaAddress,
  };
}

/** ERC-5564 text form of an ERC-8441 meta-address: `st:eth:0x` and its hex. */
export function encodeErc8441MetaAddress(metaAddress: Uint8Array): string {
  return `st:eth:0x${bytesToHex(metaAddress)}`;
}

/** Scheme 1 payment keys from a v2 master, including masters in existing backups. */
export function deriveStealthScheme1Keys(masterSecret: Uint8Array): StealthKeys {
  return withPrk(masterSecret, (prk) => {
    const spendingKey = scalarComponent(prk, "spending");
    let viewingKey: Uint8Array | undefined;
    try {
      viewingKey = scalarComponent(prk, "viewing");
      return {
        spendingKey,
        viewingKey,
        spendingPubKey: `0x${bytesToHex(compressed(spendingKey))}` as Hex,
        viewingPubKey: `0x${bytesToHex(compressed(viewingKey))}` as Hex,
      };
    } catch (error) {
      spendingKey.fill(0);
      viewingKey?.fill(0);
      throw error;
    }
  });
}

/** A v2 identity with independently derived scheme 1 and scheme 3 keys. */
export interface StealthIdentityV2 {
  version: typeof STEALTH_IDENTITY_V2;
  identityId: Hex;
  keys: StealthKeys;
  pq: Erc8441Keys;
}

export function deriveStealthIdentityV2(
  masterSecret: Uint8Array,
  parameterSet: MlKemParameterSet = STEALTH_V2_ML_KEM,
): StealthIdentityV2 {
  mlKemSizes(parameterSet);
  const identityId = stealthIdentityId(masterSecret);
  const seed = deriveErc8441KeygenSeed(masterSecret);
  try {
    const keys = deriveStealthScheme1Keys(masterSecret);
    try {
      return {
        version: STEALTH_IDENTITY_V2,
        identityId,
        keys,
        pq: erc8441Keygen(seed, parameterSet),
      };
    } catch (error) {
      keys.spendingKey.fill(0);
      keys.viewingKey.fill(0);
      throw error;
    }
  } finally {
    seed.fill(0);
  }
}

/** Zeroes every secret array of a v2 identity (best effort; see the header). */
export function zeroStealthIdentity(identity: StealthIdentityV2): void {
  identity.keys.spendingKey.fill(0);
  identity.keys.viewingKey.fill(0);
  identity.pq.spendingKey.fill(0);
  identity.pq.viewingKey.fill(0);
  identity.pq.kemSeed.fill(0);
  identity.pq.trackingKey.fill(0);
}
