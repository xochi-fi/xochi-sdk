// Stealth seed store: the identity v2 master secret (`stealth-identity.ts`) sealed under a
// passkey or a recovery code, with a versioned envelope that doubles as the export and backup
// format.
//
// It generalizes `passkey-recipient.ts` (WebAuthn PRF -> HKDF-SHA-256 -> AES-256-GCM). There the
// passkey derives the keys, so a lost passkey is a lost account. Here the seed is random and the
// passkey only wraps it, so a second envelope under a recovery code restores the identity
// without the passkey. Its own labels (`xochi.stealth.seed-store.v1`) keep it apart from the
// passkey recipient's: one passkey evaluated for both never yields related keys.
//
// Envelope v1, 110 bytes, sent as text `xss1.` + base64url (no padding):
//
//   offset  size  field
//   0       1     version      = 1
//   1       1     kind         1 = passkey, 2 = recovery code
//   2       16    identity_id  stealthIdentityId(master)
//   18      32    salt         CSPRNG, per envelope
//   50      12    iv           CSPRNG, per envelope
//   62      48    ciphertext   AES-256-GCM(master secret, 32 B) || tag (16 B)
//
//   wrap_key = HKDF-SHA-256(IKM = secret, salt = salt,
//                           info = UTF8("xochi.stealth.seed-store.v1/" + kind_name + "-wrap"), 32)
//   AAD      = envelope bytes 0..62 (version, kind, identity_id, salt, iv)
//
// where `secret` is the passkey's PRF output (32 B, eval input `stealthSeedPrfInputBytes()`) or
// the 32 random bytes of a recovery code, and kind_name is `passkey` or `recovery-code`. Opening
// checks the tag (a wrong secret and a tampered byte both refuse as `unwrap_failed`; GCM cannot
// tell them apart), then that the master secret's identity id equals the header's.
//
// A recovery code is 32 CSPRNG bytes and a 3-byte checksum,
// SHA-256(UTF8("xochi.stealth.seed-store.v1/recovery-code") || bytes)[0..3], as 56 Crockford
// base32 characters in groups of four. 256 bits, so no password stretching is needed and Grover
// leaves 128 bits. Users never choose it.
//
// A backup document (`STEALTH_SEED_BACKUP_FORMAT`) is JSON: the format id, the identity id and
// one or two envelopes of distinct kinds for that identity. Restoring takes the envelope of the
// kind the caller can open.
//
// AES-GCM runs on WebCrypto (`globalThis.crypto.subtle`: browsers, Node 22+), so sealing and
// opening are async. The wrap key is imported non-extractable and its bytes zeroed; erasure is
// best effort as in the other passkey modules. No error message carries a secret byte.

import { base32crockford, base64urlnopad } from "@scure/base";
import { expand, extract } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";

import { copyPrfOutput } from "./passkey-prf";
import { RefusalError, refuser } from "./shielded-values";
import { STEALTH_MASTER_SECRET_BYTES, stealthIdentityId } from "./stealth-identity";
import type { Hex } from "./types";

/** Envelope version this module writes and reads. */
export const STEALTH_SEED_STORE_V1 = 1;

/** Text prefix of a v1 envelope. */
export const STEALTH_SEED_ENVELOPE_PREFIX = "xss1.";

/** `format` of a v1 backup document. */
export const STEALTH_SEED_BACKUP_FORMAT = "xochi.stealth.seed-backup.v1";

/** Length of a v1 envelope in bytes. */
export const STEALTH_SEED_ENVELOPE_BYTES = 110;

const LABEL = "xochi.stealth.seed-store.v1";
const PRF_OUTPUT_BYTES = 32;
const RECOVERY_SECRET_BYTES = 32;
const RECOVERY_CHECKSUM_BYTES = 3;
const HEADER_BYTES = 62;
const IDENTITY_ID_BYTES = 16;

const KIND_CODES = { passkey: 1, "recovery-code": 2 } as const;
export type StealthSeedWrapKind = keyof typeof KIND_CODES;

/** What opens an envelope: the passkey's PRF output, or a recovery code as text. */
export type StealthSeedUnwrap =
  | { kind: "passkey"; prf: ArrayBuffer | ArrayBufferView }
  | { kind: "recovery-code"; code: string };

export type StealthSeedStoreRefusal =
  | "envelope_malformed"
  | "unsupported_version"
  | "wrong_kind"
  | "unwrap_failed"
  | "identity_mismatch"
  | "recovery_code_invalid"
  | "prf_output_invalid"
  | "master_secret_invalid"
  | "backup_malformed";

/** A refused seal or open. `field` names the input; no message carries key material. */
export class StealthSeedStoreError extends RefusalError<StealthSeedStoreRefusal> {
  override name = "StealthSeedStoreError";
}

const refuseStore = refuser(StealthSeedStoreError);

/**
 * The page's `extensions.prf.eval.first` for the seed store, as the 32 raw bytes WebAuthn takes:
 * `SHA-256(UTF8("xochi.stealth.seed-store.v1/prf/wrap"))`. A fresh array per call. Pass these
 * bytes, never their hex text.
 */
export function stealthSeedPrfInputBytes(): Uint8Array {
  return sha256(utf8ToBytes(`${LABEL}/prf/wrap`));
}

/** The parsed, still sealed, fields of an envelope. */
export interface StealthSeedEnvelopeInfo {
  version: typeof STEALTH_SEED_STORE_V1;
  kind: StealthSeedWrapKind;
  identityId: Hex;
}

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("WebCrypto (crypto.subtle) is unavailable");
  return s;
}

function kindName(code: number): StealthSeedWrapKind | undefined {
  return (Object.keys(KIND_CODES) as StealthSeedWrapKind[]).find((k) => KIND_CODES[k] === code);
}

function recoveryChecksum(secret: Uint8Array): Uint8Array {
  const label = utf8ToBytes(`${LABEL}/recovery-code`);
  const tagged = new Uint8Array(label.length + secret.length);
  tagged.set(label);
  tagged.set(secret, label.length);
  const digest = sha256(tagged);
  tagged.fill(0);
  const checksum = digest.slice(0, RECOVERY_CHECKSUM_BYTES);
  digest.fill(0);
  return checksum;
}

/** A fresh recovery code: 56 Crockford base32 characters in 14 groups of four. */
export function generateStealthRecoveryCode(): string {
  const secret = randomBytes(RECOVERY_SECRET_BYTES);
  const raw = new Uint8Array(RECOVERY_SECRET_BYTES + RECOVERY_CHECKSUM_BYTES);
  raw.set(secret);
  raw.set(recoveryChecksum(secret), RECOVERY_SECRET_BYTES);
  secret.fill(0);
  const text = base32crockford.encode(raw);
  raw.fill(0);
  return text.match(/.{4}/g)!.join("-");
}

/**
 * The 32 secret bytes of a recovery code. Accepts any case, spaces and hyphens, and Crockford's
 * look-alikes (O for 0, I and L for 1). Refuses (`recovery_code_invalid`) a wrong length, a
 * character outside the alphabet or a checksum mismatch (a typo), without echoing the code.
 */
export function parseStealthRecoveryCode(code: string): Uint8Array {
  if (typeof code !== "string") {
    return refuseStore("recovery_code_invalid", "recoveryCode", "expected a string");
  }
  const compact = code.replace(/[\s-]/g, "").toUpperCase();
  let raw: Uint8Array;
  try {
    raw = base32crockford.decode(compact);
  } catch {
    return refuseStore("recovery_code_invalid", "recoveryCode", "not a recovery code");
  }
  if (raw.length !== RECOVERY_SECRET_BYTES + RECOVERY_CHECKSUM_BYTES || compact.length !== 56) {
    raw.fill(0);
    return refuseStore("recovery_code_invalid", "recoveryCode", "wrong length");
  }
  const secret = raw.slice(0, RECOVERY_SECRET_BYTES);
  const expected = recoveryChecksum(secret);
  let difference = 0;
  for (let i = 0; i < RECOVERY_CHECKSUM_BYTES; i++) {
    difference |= expected[i]! ^ raw[RECOVERY_SECRET_BYTES + i]!;
  }
  raw.fill(0);
  if (difference !== 0) {
    secret.fill(0);
    return refuseStore("recovery_code_invalid", "recoveryCode", "checksum mismatch");
  }
  return secret;
}

function unwrapSecret(unwrap: StealthSeedUnwrap): {
  kind: StealthSeedWrapKind;
  secret: Uint8Array;
} {
  if (typeof unwrap !== "object" || unwrap === null) {
    return refuseStore("wrong_kind", "unwrap", "expected { kind, prf } or { kind, code }");
  }
  if (unwrap.kind === "passkey") {
    const secret = copyPrfOutput(unwrap.prf, PRF_OUTPUT_BYTES, (detail) =>
      refuseStore("prf_output_invalid", "prf.first", detail),
    );
    return { kind: "passkey", secret };
  }
  if (unwrap.kind === "recovery-code") {
    return { kind: "recovery-code", secret: parseStealthRecoveryCode(unwrap.code) };
  }
  return refuseStore("wrong_kind", "unwrap.kind", "expected passkey or recovery-code");
}

async function wrapKey(
  secret: Uint8Array,
  salt: Uint8Array,
  kind: StealthSeedWrapKind,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  const prk = extract(sha256, secret, salt);
  const okm = expand(sha256, prk, utf8ToBytes(`${LABEL}/${kind}-wrap`), 32);
  prk.fill(0);
  // WebCrypto takes an ArrayBuffer-backed view; the copy is zeroed with the original.
  const raw = new Uint8Array(okm);
  okm.fill(0);
  try {
    return await subtle().importKey("raw", raw, { name: "AES-GCM" }, false, [usage]);
  } finally {
    raw.fill(0);
  }
}

function decodeEnvelope(envelope: string): Uint8Array {
  if (typeof envelope !== "string" || !envelope.startsWith(STEALTH_SEED_ENVELOPE_PREFIX)) {
    if (typeof envelope === "string" && /^xss\d+\./.test(envelope)) {
      return refuseStore(
        "unsupported_version",
        "envelope",
        `expected ${STEALTH_SEED_ENVELOPE_PREFIX}`,
      );
    }
    return refuseStore(
      "envelope_malformed",
      "envelope",
      `expected ${STEALTH_SEED_ENVELOPE_PREFIX}…`,
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = base64urlnopad.decode(envelope.slice(STEALTH_SEED_ENVELOPE_PREFIX.length));
  } catch {
    return refuseStore("envelope_malformed", "envelope", "not base64url");
  }
  if (bytes.length !== STEALTH_SEED_ENVELOPE_BYTES) {
    return refuseStore(
      "envelope_malformed",
      "envelope",
      `expected ${STEALTH_SEED_ENVELOPE_BYTES} bytes, got ${bytes.length}`,
    );
  }
  if (bytes[0] !== STEALTH_SEED_STORE_V1) {
    return refuseStore(
      "unsupported_version",
      "envelope.version",
      `expected ${STEALTH_SEED_STORE_V1}`,
    );
  }
  if (kindName(bytes[1]!) === undefined) {
    return refuseStore("envelope_malformed", "envelope.kind", "expected 1 or 2");
  }
  return bytes;
}

/** An envelope's version, kind and identity id, without opening it. */
export function parseStealthSeedEnvelope(envelope: string): StealthSeedEnvelopeInfo {
  const bytes = decodeEnvelope(envelope);
  return {
    version: STEALTH_SEED_STORE_V1,
    kind: kindName(bytes[1]!)!,
    identityId: `0x${bytesToHex(bytes.subarray(2, 2 + IDENTITY_ID_BYTES))}` as Hex,
  };
}

/**
 * Seals a 32-byte master secret under a passkey PRF output or a recovery code, as a text
 * envelope. Fresh salt and IV per call, so two seals of one secret differ. Refuses a master
 * secret that is not 32 bytes (`master_secret_invalid`) and a malformed unwrap secret.
 */
export async function sealStealthSeed(
  masterSecret: Uint8Array,
  wrap: StealthSeedUnwrap,
): Promise<string> {
  if (
    !(masterSecret instanceof Uint8Array) ||
    masterSecret.length !== STEALTH_MASTER_SECRET_BYTES
  ) {
    return refuseStore(
      "master_secret_invalid",
      "masterSecret",
      `expected ${STEALTH_MASTER_SECRET_BYTES} bytes`,
    );
  }
  const { kind, secret } = unwrapSecret(wrap);
  const plaintext = new Uint8Array(new ArrayBuffer(STEALTH_MASTER_SECRET_BYTES));
  plaintext.set(masterSecret);
  try {
    const bytes = new Uint8Array(STEALTH_SEED_ENVELOPE_BYTES);
    bytes[0] = STEALTH_SEED_STORE_V1;
    bytes[1] = KIND_CODES[kind];
    bytes.set(hexToBytes(stealthIdentityId(masterSecret).slice(2)), 2);
    const salt = randomBytes(32);
    const iv = randomBytes(12);
    bytes.set(salt, 18);
    bytes.set(iv, 50);
    const key = await wrapKey(secret, salt, kind, "encrypt");
    const sealed = new Uint8Array(
      await subtle().encrypt(
        {
          name: "AES-GCM",
          iv: bytes.slice(50, 62),
          additionalData: bytes.slice(0, HEADER_BYTES),
          tagLength: 128,
        },
        key,
        plaintext,
      ),
    );
    bytes.set(sealed, HEADER_BYTES);
    return STEALTH_SEED_ENVELOPE_PREFIX + base64urlnopad.encode(bytes);
  } finally {
    secret.fill(0);
    plaintext.fill(0);
  }
}

/**
 * Opens an envelope: the 32-byte master secret, a fresh array the caller zeroes. Refuses
 * (`StealthSeedStoreError`): a malformed envelope (`envelope_malformed`), another version
 * (`unsupported_version`), an unwrap of the other kind (`wrong_kind`), a wrong secret or any
 * altered byte (`unwrap_failed`), and a sealed secret whose identity id is not the header's
 * (`identity_mismatch`).
 */
export async function openStealthSeed(
  envelope: string,
  unwrap: StealthSeedUnwrap,
): Promise<Uint8Array> {
  const bytes = decodeEnvelope(envelope);
  const kind = kindName(bytes[1]!)!;
  const { kind: offered, secret } = unwrapSecret(unwrap);
  let master: Uint8Array;
  try {
    if (offered !== kind) {
      return refuseStore("wrong_kind", "unwrap.kind", `this envelope opens with ${kind}`);
    }
    const key = await wrapKey(secret, bytes.subarray(18, 50), kind, "decrypt");
    try {
      master = new Uint8Array(
        await subtle().decrypt(
          {
            name: "AES-GCM",
            iv: bytes.slice(50, 62),
            additionalData: bytes.slice(0, HEADER_BYTES),
            tagLength: 128,
          },
          key,
          bytes.slice(HEADER_BYTES),
        ),
      );
    } catch {
      return refuseStore("unwrap_failed", "envelope", "wrong key or altered envelope");
    }
  } finally {
    secret.fill(0);
  }
  if (master.length !== STEALTH_MASTER_SECRET_BYTES) {
    master.fill(0);
    return refuseStore("envelope_malformed", "envelope", "sealed secret has the wrong length");
  }
  const id = `0x${bytesToHex(bytes.subarray(2, 2 + IDENTITY_ID_BYTES))}`;
  if (stealthIdentityId(master) !== id) {
    master.fill(0);
    return refuseStore("identity_mismatch", "envelope.identity_id", "does not match the secret");
  }
  return master;
}

/** A v1 backup document: one or two envelopes of distinct kinds for one identity. */
export interface StealthSeedBackup {
  format: typeof STEALTH_SEED_BACKUP_FORMAT;
  identityId: Hex;
  envelopes: string[];
}

/**
 * A backup document for `envelopes` (one per kind, all for one identity), as the JSON text to
 * save. Refuses (`backup_malformed`) an empty list, two envelopes of one kind or of different
 * identities.
 */
export function exportStealthSeedBackup(envelopes: readonly string[]): string {
  return JSON.stringify(checkBackup({ envelopes: [...envelopes] }));
}

function checkBackup(doc: { identityId?: unknown; envelopes?: unknown }): StealthSeedBackup {
  if (!Array.isArray(doc.envelopes) || doc.envelopes.length < 1 || doc.envelopes.length > 2) {
    return refuseStore("backup_malformed", "envelopes", "expected one or two envelopes");
  }
  const infos = doc.envelopes.map((e: unknown) => parseStealthSeedEnvelope(e as string));
  const identityId = infos[0]!.identityId;
  if (infos.some((info) => info.identityId !== identityId)) {
    return refuseStore("backup_malformed", "envelopes", "envelopes of different identities");
  }
  if (new Set(infos.map((info) => info.kind)).size !== infos.length) {
    return refuseStore("backup_malformed", "envelopes", "two envelopes of one kind");
  }
  if (doc.identityId !== undefined && doc.identityId !== identityId) {
    return refuseStore("backup_malformed", "identityId", "does not match the envelopes");
  }
  return {
    format: STEALTH_SEED_BACKUP_FORMAT,
    identityId,
    envelopes: doc.envelopes as string[],
  };
}

/** Parses and checks a backup document's JSON text. */
export function parseStealthSeedBackup(text: string): StealthSeedBackup {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return refuseStore("backup_malformed", "backup", "not JSON");
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    return refuseStore("backup_malformed", "backup", "expected an object");
  }
  const record = doc as Record<string, unknown>;
  if (record.format !== STEALTH_SEED_BACKUP_FORMAT) {
    return refuseStore(
      "unsupported_version",
      "backup.format",
      `expected ${STEALTH_SEED_BACKUP_FORMAT}`,
    );
  }
  const extra = Object.keys(record).filter(
    (k) => !["format", "identityId", "envelopes"].includes(k),
  );
  if (extra.length > 0) {
    return refuseStore("backup_malformed", "backup", "unknown fields");
  }
  if (typeof record.identityId !== "string") {
    return refuseStore("backup_malformed", "backup.identityId", "expected a string");
  }
  return checkBackup(record);
}

/**
 * Recovery: the master secret from a backup document, with whichever secret the caller holds.
 * Refuses (`wrong_kind`) when the backup has no envelope of that kind, then as `openStealthSeed`.
 */
export async function restoreStealthSeed(
  backupText: string,
  unwrap: StealthSeedUnwrap,
): Promise<Uint8Array> {
  const backup = parseStealthSeedBackup(backupText);
  const envelope = backup.envelopes.find((e) => parseStealthSeedEnvelope(e).kind === unwrap?.kind);
  if (!envelope) {
    return refuseStore("wrong_kind", "unwrap.kind", "the backup has no envelope of this kind");
  }
  return openStealthSeed(envelope, unwrap);
}
