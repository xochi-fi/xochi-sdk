/**
 * PKCS#11 `DigestSigner` adapter for a non-exportable secp256k1 key held in
 * an HSM (production) or SoftHSM (CI and local testing).
 *
 * The provider builds every protocol digest locally; this adapter hands the
 * device only those 32 bytes under `CKM_ECDSA` and normalizes the returned
 * `(r, s)` to canonical low-S compact form. `validatedSignDigest` then checks
 * length, low-S, the signature against the declared public key, and derives
 * the Ethereum recovery bit before anything leaves the package.
 *
 * `pkcs11js` is an optional peer dependency, loaded on first use, so
 * consumers that never open an HSM do not build its native addon.
 *
 * Calls run synchronously on the calling thread over one session. A PKCS#11
 * session runs one signing operation at a time; synchronous `C_SignInit` +
 * `C_Sign` cannot interleave, so concurrent `signDigest` calls are serialized
 * by the event loop. (The worker-thread variants crash some vendor modules at
 * process exit, SoftHSM with OpenSSL among them.)
 */

import { createRequire } from "node:module";

import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak256, toBytes } from "viem";
import { z } from "zod";

import { copyBytes } from "./bytes.js";
import { validatedSignDigest, type DestroyableDigestSigner } from "./keystore.js";

type Pkcs11Js = typeof import("pkcs11js");
type Pkcs11Module = InstanceType<Pkcs11Js["PKCS11"]>;
type Handle = Buffer;

/** DER encoding of the secp256k1 OID 1.3.132.0.10, the `CKA_EC_PARAMS` value. */
const SECP256K1_EC_PARAMS = Uint8Array.from([0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x0a]);

/**
 * Digest signed once at open to prove the private key matches the public key
 * object. A keccak256 of a fixed tag: no protocol digest (Pedersen or EIP-712)
 * can equal it.
 */
const SELF_TEST_DIGEST = toBytes(keccak256(toBytes("xochi-provider/pkcs11-self-test/v1")));

const KEY_ID_RE = /^(0x)?([0-9a-fA-F]{2})+$/;

/** Runtime schema for `openPkcs11Signer` options. */
export const Pkcs11SignerOptionsSchema = z
  .object({
    /** Absolute path to the vendor PKCS#11 module (`.so` / `.dylib`). */
    modulePath: z.string().min(1),
    /** Token label (`CK_TOKEN_INFO.label`, at most 32 bytes, trailing blanks ignored). */
    tokenLabel: z.string().min(1).max(32),
    /** User PIN. Read it from a secret file or manager; never log it. */
    pin: z.string().min(1),
    /** `CKA_LABEL` of the private key (and its public key object). */
    keyLabel: z.string().min(1).optional(),
    /** `CKA_ID` of the private key (and its public key object), hex. */
    keyId: z.string().regex(KEY_ID_RE, "keyId must be hex bytes").optional(),
    /** Non-secret diagnostic label surfaced as `DigestSigner.label`. */
    label: z.string().min(1),
    /**
     * Accept a key that was imported rather than generated on the device
     * (`CKA_NEVER_EXTRACTABLE` or `CKA_ALWAYS_SENSITIVE` false). Default
     * false. Keys must still be sensitive and non-extractable now.
     */
    allowImportedKey: z.boolean().default(false),
  })
  .strict()
  .refine((options) => options.keyLabel !== undefined || options.keyId !== undefined, {
    message: "keyLabel or keyId is required",
  });

export type Pkcs11SignerOptions = z.input<typeof Pkcs11SignerOptionsSchema>;

let cachedPkcs11Js: Pkcs11Js | undefined;

function loadPkcs11Js(): Pkcs11Js {
  if (cachedPkcs11Js) return cachedPkcs11Js;
  const require = createRequire(import.meta.url);
  try {
    cachedPkcs11Js = require("pkcs11js") as Pkcs11Js;
  } catch (cause) {
    throw new Error(
      "openPkcs11Signer needs the optional peer dependency pkcs11js (npm install pkcs11js)",
      { cause },
    );
  }
  return cachedPkcs11Js;
}

interface LoadedModule {
  readonly module: Pkcs11Module;
  refs: number;
}

/**
 * One initialized module per path, shared by every signer in the process:
 * `C_Initialize` / `C_Finalize` are per application, so two signers on one
 * module (rotation overlap) must not finalize each other.
 */
const loadedModules = new Map<string, LoadedModule>();

function acquireModule(pkcs11: Pkcs11Js, modulePath: string): Pkcs11Module {
  const existing = loadedModules.get(modulePath);
  if (existing) {
    existing.refs += 1;
    return existing.module;
  }
  const module = new pkcs11.PKCS11();
  module.load(modulePath);
  try {
    module.C_Initialize();
  } catch (cause) {
    module.close();
    throw cause;
  }
  loadedModules.set(modulePath, { module, refs: 1 });
  return module;
}

function releaseModule(modulePath: string): void {
  const entry = loadedModules.get(modulePath);
  if (!entry) {
    throw new Error(`PKCS#11 module ${modulePath} is not loaded`);
  }
  entry.refs -= 1;
  if (entry.refs > 0) return;
  loadedModules.delete(modulePath);
  try {
    entry.module.C_Finalize();
  } finally {
    entry.module.close();
  }
}

function isPkcs11Code(err: unknown, code: number): boolean {
  return err instanceof Error && "code" in err && (err as Error & { code: unknown }).code === code;
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function attributeBytes(value: unknown, name: string): Uint8Array {
  if (!Buffer.isBuffer(value)) {
    throw new Error(`PKCS#11 attribute ${name} is missing`);
  }
  return copyBytes(value);
}

function attributeBool(value: unknown, name: string): boolean {
  const bytes = attributeBytes(value, name);
  if (bytes.length !== 1) {
    throw new Error(`PKCS#11 attribute ${name} is not a CK_BBOOL`);
  }
  return bytes[0] !== 0;
}

/**
 * Decode `CKA_EC_POINT`: a DER OCTET STRING around the uncompressed point
 * (PKCS#11 v2.40), or the raw point some modules return.
 */
export function decodeEcPoint(value: Uint8Array): { x: Uint8Array; y: Uint8Array } {
  let point = value;
  if (value.length === 67 && value[0] === 0x04 && value[1] === 0x41) {
    point = value.subarray(2);
  }
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error("CKA_EC_POINT is not an uncompressed secp256k1 point");
  }
  try {
    secp256k1.ProjectivePoint.fromHex(point);
  } catch (cause) {
    throw new Error("CKA_EC_POINT is not on secp256k1", { cause });
  }
  return { x: point.slice(1, 33), y: point.slice(33, 65) };
}

/**
 * Normalize a `CKM_ECDSA` result to canonical low-S compact `r || s`.
 * PKCS#11 specifies fixed-width `r || s`; DER is accepted for modules that
 * return it.
 */
export function normalizeEcdsaSignature(raw: Uint8Array): Uint8Array {
  let signature;
  try {
    signature =
      raw.length === 64 ? secp256k1.Signature.fromCompact(raw) : secp256k1.Signature.fromDER(raw);
  } catch (cause) {
    throw new Error(
      `PKCS#11 returned an undecodable ECDSA signature (${String(raw.length)} bytes)`,
      {
        cause,
      },
    );
  }
  return signature.normalizeS().toCompactRawBytes();
}

class Pkcs11DigestSigner implements DestroyableDigestSigner {
  readonly label: string;
  readonly #pkcs11: Pkcs11Js;
  readonly #module: Pkcs11Module;
  readonly #modulePath: string;
  readonly #session: Handle;
  readonly #privateKey: Handle;
  readonly #publicKeyX: Uint8Array;
  readonly #publicKeyY: Uint8Array;
  #destroyed = false;

  constructor(init: {
    pkcs11: Pkcs11Js;
    module: Pkcs11Module;
    modulePath: string;
    session: Handle;
    privateKey: Handle;
    publicKeyX: Uint8Array;
    publicKeyY: Uint8Array;
    label: string;
  }) {
    this.#pkcs11 = init.pkcs11;
    this.#module = init.module;
    this.#modulePath = init.modulePath;
    this.#session = init.session;
    this.#privateKey = init.privateKey;
    this.#publicKeyX = copyBytes(init.publicKeyX);
    this.#publicKeyY = copyBytes(init.publicKeyY);
    this.label = init.label;
  }

  get publicKeyX(): Uint8Array {
    return copyBytes(this.#publicKeyX);
  }

  get publicKeyY(): Uint8Array {
    return copyBytes(this.#publicKeyY);
  }

  async signDigest(digest: Uint8Array): Promise<Uint8Array> {
    if (this.#destroyed) {
      throw new Error(`PKCS#11 signer ${this.label} was destroyed`);
    }
    if (digest.length !== 32) {
      throw new Error(`digest must be 32 bytes; got ${String(digest.length)}`);
    }
    this.#module.C_SignInit(this.#session, { mechanism: this.#pkcs11.CKM_ECDSA }, this.#privateKey);
    const raw = this.#module.C_Sign(this.#session, Buffer.from(digest), Buffer.alloc(80));
    return normalizeEcdsaSignature(copyBytes(raw));
  }

  /** Close the session and release the module. Idempotent; failures propagate. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    const failures: unknown[] = [];
    try {
      // Closing the application's last session on the token also ends its login.
      this.#module.C_CloseSession(this.#session);
    } catch (err) {
      failures.push(err);
    }
    try {
      releaseModule(this.#modulePath);
    } catch (err) {
      failures.push(err);
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `PKCS#11 signer ${this.label} did not close cleanly`);
    }
  }
}

/** `CK_TOKEN_INFO.label` is blank-padded; some writers pad with NUL instead. */
function trimTokenLabel(label: string): string {
  return label.replace(/[ \u0000]+$/, "");
}

function findSlot(module: Pkcs11Module, tokenLabel: string): Handle {
  const matches = module
    .C_GetSlotList(true)
    .filter((slot) => trimTokenLabel(module.C_GetTokenInfo(slot).label) === tokenLabel);
  if (matches.length !== 1) {
    throw new Error(
      `expected exactly one PKCS#11 token labelled ${tokenLabel}; found ${String(matches.length)}`,
    );
  }
  return matches[0];
}

function findOne(
  module: Pkcs11Module,
  session: Handle,
  template: Array<{ type: number; value: number | boolean | string | Buffer }>,
  what: string,
): Handle {
  module.C_FindObjectsInit(session, template);
  let handles: Handle[];
  try {
    handles = module.C_FindObjects(session, 2);
  } finally {
    module.C_FindObjectsFinal(session);
  }
  if (handles.length !== 1) {
    throw new Error(`expected exactly one ${what}; found ${String(handles.length)}`);
  }
  return handles[0];
}

function failWithCleanup(err: unknown, cleanup: Array<() => void>, message: string): never {
  const failures: unknown[] = [];
  for (const step of cleanup) {
    try {
      step();
    } catch (cleanupErr) {
      failures.push(cleanupErr);
    }
  }
  if (failures.length > 0) throw new AggregateError([err, ...failures], message);
  throw err;
}

interface OpenedKey {
  session: Handle;
  privateKey: Handle;
  publicKeyX: Uint8Array;
  publicKeyY: Uint8Array;
}

type Pkcs11SignerConfig = z.output<typeof Pkcs11SignerOptionsSchema>;

/** Open a logged-in session, then locate and vet the key pair. Closes the session on failure. */
function openKey(pkcs11: Pkcs11Js, module: Pkcs11Module, config: Pkcs11SignerConfig): OpenedKey {
  const slot = findSlot(module, config.tokenLabel);
  const session = module.C_OpenSession(slot, pkcs11.CKF_SERIAL_SESSION);
  try {
    try {
      module.C_Login(session, pkcs11.CKU_USER, config.pin);
    } catch (err) {
      // Another session of this process (a rotation overlap) already logged in.
      if (!isPkcs11Code(err, pkcs11.CKR_USER_ALREADY_LOGGED_IN)) throw err;
    }

    const selector: Array<{ type: number; value: string | Buffer }> = [];
    if (config.keyLabel !== undefined) {
      selector.push({ type: pkcs11.CKA_LABEL, value: config.keyLabel });
    }
    if (config.keyId !== undefined) {
      const hex = config.keyId.startsWith("0x") ? config.keyId.slice(2) : config.keyId;
      selector.push({ type: pkcs11.CKA_ID, value: Buffer.from(hex, "hex") });
    }
    const privateKey = findOne(
      module,
      session,
      [
        { type: pkcs11.CKA_CLASS, value: pkcs11.CKO_PRIVATE_KEY },
        { type: pkcs11.CKA_KEY_TYPE, value: pkcs11.CKK_EC },
        ...selector,
      ],
      `EC private key on token ${config.tokenLabel}`,
    );
    const publicKey = findOne(
      module,
      session,
      [
        { type: pkcs11.CKA_CLASS, value: pkcs11.CKO_PUBLIC_KEY },
        { type: pkcs11.CKA_KEY_TYPE, value: pkcs11.CKK_EC },
        ...selector,
      ],
      `EC public key on token ${config.tokenLabel}`,
    );

    const [params, sign, sensitive, extractable, alwaysSensitive, neverExtractable] =
      module.C_GetAttributeValue(session, privateKey, [
        { type: pkcs11.CKA_EC_PARAMS },
        { type: pkcs11.CKA_SIGN },
        { type: pkcs11.CKA_SENSITIVE },
        { type: pkcs11.CKA_EXTRACTABLE },
        { type: pkcs11.CKA_ALWAYS_SENSITIVE },
        { type: pkcs11.CKA_NEVER_EXTRACTABLE },
      ]);
    if (!bytesEqual(attributeBytes(params?.value, "CKA_EC_PARAMS"), SECP256K1_EC_PARAMS)) {
      throw new Error(`PKCS#11 key ${config.label} is not a secp256k1 key`);
    }
    if (!attributeBool(sign?.value, "CKA_SIGN")) {
      throw new Error(`PKCS#11 key ${config.label} does not permit signing`);
    }
    if (
      !attributeBool(sensitive?.value, "CKA_SENSITIVE") ||
      attributeBool(extractable?.value, "CKA_EXTRACTABLE")
    ) {
      throw new Error(`PKCS#11 key ${config.label} is extractable or not sensitive`);
    }
    if (
      !config.allowImportedKey &&
      (!attributeBool(alwaysSensitive?.value, "CKA_ALWAYS_SENSITIVE") ||
        !attributeBool(neverExtractable?.value, "CKA_NEVER_EXTRACTABLE"))
    ) {
      throw new Error(
        `PKCS#11 key ${config.label} was not generated on the device (set allowImportedKey to accept it)`,
      );
    }

    const [publicParams, ecPoint] = module.C_GetAttributeValue(session, publicKey, [
      { type: pkcs11.CKA_EC_PARAMS },
      { type: pkcs11.CKA_EC_POINT },
    ]);
    if (!bytesEqual(attributeBytes(publicParams?.value, "CKA_EC_PARAMS"), SECP256K1_EC_PARAMS)) {
      throw new Error(`PKCS#11 public key ${config.label} is not a secp256k1 key`);
    }
    const { x, y } = decodeEcPoint(attributeBytes(ecPoint?.value, "CKA_EC_POINT"));
    return { session, privateKey, publicKeyX: x, publicKeyY: y };
  } catch (err) {
    return failWithCleanup(
      err,
      [() => module.C_CloseSession(session)],
      "PKCS#11 key lookup failed and its session did not close",
    );
  }
}

/**
 * Open a `DigestSigner` over a secp256k1 key held in a PKCS#11 token.
 *
 * Refuses keys that are not secp256k1, not `CKA_SIGN`, extractable or not
 * sensitive, and (unless `allowImportedKey`) keys that ever left the device.
 * Signs a fixed self-test digest through `validatedSignDigest` before
 * returning, so a public key object that does not match the private key fails
 * here rather than on the first request. `destroy()` closes the session and
 * releases the module.
 */
export async function openPkcs11Signer(
  options: Pkcs11SignerOptions,
): Promise<DestroyableDigestSigner> {
  const parsed = Pkcs11SignerOptionsSchema.safeParse(options);
  if (!parsed.success) {
    // Name the fields only: the input carries the PIN.
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || issue.message);
    throw new Error(`invalid PKCS#11 signer options: ${fields.join(", ")}`);
  }
  const config = parsed.data;
  const pkcs11 = loadPkcs11Js();
  const module = acquireModule(pkcs11, config.modulePath);

  let key: OpenedKey;
  try {
    key = openKey(pkcs11, module, config);
  } catch (err) {
    return failWithCleanup(
      err,
      [() => releaseModule(config.modulePath)],
      "PKCS#11 signer open failed and the module did not release",
    );
  }

  const signer = new Pkcs11DigestSigner({
    pkcs11,
    module,
    modulePath: config.modulePath,
    session: key.session,
    privateKey: key.privateKey,
    publicKeyX: key.publicKeyX,
    publicKeyY: key.publicKeyY,
    label: config.label,
  });
  try {
    await validatedSignDigest(signer, SELF_TEST_DIGEST);
  } catch (cause) {
    return failWithCleanup(
      new Error(`PKCS#11 key ${config.label} failed its signing self-test`, { cause }),
      [() => signer.destroy()],
      "PKCS#11 signer self-test failed and the signer did not close",
    );
  }
  return signer;
}
