/**
 * Real SoftHSM fixture for the PKCS#11 tests (no mocks).
 *
 * Creates a throwaway token directory, points `SOFTHSM2_CONF` at it,
 * initializes one token and provisions keys through pkcs11js, then finalizes
 * so the adapter under test loads the module fresh.
 *
 * The module path comes from `SOFTHSM2_MODULE` or the usual install paths.
 * CI sets `XOCHI_REQUIRE_SOFTHSM=1`, which turns a missing module into a
 * failure instead of a skip.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Pkcs11Js = typeof import("pkcs11js");
type Pkcs11Module = InstanceType<Pkcs11Js["PKCS11"]>;

const CANDIDATE_MODULES = [
  "/usr/lib/softhsm/libsofthsm2.so",
  "/usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so",
  "/usr/lib/aarch64-linux-gnu/softhsm/libsofthsm2.so",
  "/usr/local/lib/softhsm/libsofthsm2.so",
  "/opt/homebrew/lib/softhsm/libsofthsm2.so",
];

export const SOFTHSM_REQUIRED = process.env.XOCHI_REQUIRE_SOFTHSM === "1";

export const SOFTHSM_MODULE: string | undefined =
  process.env.SOFTHSM2_MODULE !== undefined && process.env.SOFTHSM2_MODULE !== ""
    ? process.env.SOFTHSM2_MODULE
    : CANDIDATE_MODULES.find((path) => existsSync(path));

/** DER of the named-curve OIDs, as `CKA_EC_PARAMS`. */
export const EC_PARAMS = {
  secp256k1: Buffer.from("06052b8104000a", "hex"),
  p256: Buffer.from("06082a8648ce3d030107", "hex"),
} as const;

export type KeySpec =
  | {
      kind: "generate";
      label: string;
      id: string;
      curve?: keyof typeof EC_PARAMS;
      extractable?: boolean;
    }
  | {
      kind: "import";
      label: string;
      id: string;
      /** 32-byte private scalar stored as a sensitive, non-extractable object. */
      privateKey: Uint8Array;
      /** Uncompressed 65-byte point stored on the public key object. */
      publicPoint: Uint8Array;
    };

export interface SoftHsmToken {
  modulePath: string;
  tokenLabel: string;
  pin: string;
  directory: string;
  cleanup(): void;
}

function loadPkcs11Js(): Pkcs11Js {
  return createRequire(import.meta.url)("pkcs11js") as Pkcs11Js;
}

function provisionKey(
  pkcs11: Pkcs11Js,
  module: Pkcs11Module,
  session: Buffer,
  spec: KeySpec,
): void {
  const id = Buffer.from(spec.id, "hex");
  if (spec.kind === "generate") {
    module.C_GenerateKeyPair(
      session,
      { mechanism: pkcs11.CKM_EC_KEY_PAIR_GEN },
      [
        { type: pkcs11.CKA_TOKEN, value: true },
        { type: pkcs11.CKA_EC_PARAMS, value: EC_PARAMS[spec.curve ?? "secp256k1"] },
        { type: pkcs11.CKA_LABEL, value: spec.label },
        { type: pkcs11.CKA_ID, value: id },
        { type: pkcs11.CKA_VERIFY, value: true },
      ],
      [
        { type: pkcs11.CKA_TOKEN, value: true },
        { type: pkcs11.CKA_LABEL, value: spec.label },
        { type: pkcs11.CKA_ID, value: id },
        { type: pkcs11.CKA_PRIVATE, value: true },
        { type: pkcs11.CKA_SIGN, value: true },
        { type: pkcs11.CKA_SENSITIVE, value: spec.extractable !== true },
        { type: pkcs11.CKA_EXTRACTABLE, value: spec.extractable === true },
      ],
    );
    return;
  }
  module.C_CreateObject(session, [
    { type: pkcs11.CKA_CLASS, value: pkcs11.CKO_PRIVATE_KEY },
    { type: pkcs11.CKA_KEY_TYPE, value: pkcs11.CKK_EC },
    { type: pkcs11.CKA_TOKEN, value: true },
    { type: pkcs11.CKA_PRIVATE, value: true },
    { type: pkcs11.CKA_LABEL, value: spec.label },
    { type: pkcs11.CKA_ID, value: id },
    { type: pkcs11.CKA_SIGN, value: true },
    { type: pkcs11.CKA_SENSITIVE, value: true },
    { type: pkcs11.CKA_EXTRACTABLE, value: false },
    { type: pkcs11.CKA_EC_PARAMS, value: EC_PARAMS.secp256k1 },
    { type: pkcs11.CKA_VALUE, value: Buffer.from(spec.privateKey) },
  ]);
  module.C_CreateObject(session, [
    { type: pkcs11.CKA_CLASS, value: pkcs11.CKO_PUBLIC_KEY },
    { type: pkcs11.CKA_KEY_TYPE, value: pkcs11.CKK_EC },
    { type: pkcs11.CKA_TOKEN, value: true },
    { type: pkcs11.CKA_LABEL, value: spec.label },
    { type: pkcs11.CKA_ID, value: id },
    { type: pkcs11.CKA_VERIFY, value: true },
    { type: pkcs11.CKA_EC_PARAMS, value: EC_PARAMS.secp256k1 },
    {
      type: pkcs11.CKA_EC_POINT,
      value: Buffer.concat([Buffer.from([0x04, 0x41]), Buffer.from(spec.publicPoint)]),
    },
  ]);
}

/** Initialize a fresh SoftHSM token holding `keys`. */
export function createSoftHsmToken(modulePath: string, keys: KeySpec[]): SoftHsmToken {
  const directory = mkdtempSync(join(tmpdir(), "xochi-softhsm-"));
  const tokens = join(directory, "tokens");
  mkdirSync(tokens);
  const conf = join(directory, "softhsm2.conf");
  writeFileSync(
    conf,
    `directories.tokendir = ${tokens}\nobjectstore.backend = file\nlog.level = ERROR\n`,
  );
  process.env.SOFTHSM2_CONF = conf;

  const tokenLabel = "xochi-provider-test";
  const pin = "246810";
  const pkcs11 = loadPkcs11Js();
  const module = new pkcs11.PKCS11();
  module.load(modulePath);
  module.C_Initialize();
  try {
    const free = module
      .C_GetSlotList(true)
      .find((slot) => (module.C_GetTokenInfo(slot).flags & pkcs11.CKF_TOKEN_INITIALIZED) === 0);
    if (free === undefined) throw new Error("SoftHSM exposed no uninitialized slot");
    module.C_InitToken(free, "13579", tokenLabel.padEnd(32, " "));

    const slot = module
      .C_GetSlotList(true)
      .find((candidate) => module.C_GetTokenInfo(candidate).label.trimEnd() === tokenLabel);
    if (slot === undefined) throw new Error("initialized SoftHSM token not found");
    const soSession = module.C_OpenSession(slot, pkcs11.CKF_SERIAL_SESSION | pkcs11.CKF_RW_SESSION);
    module.C_Login(soSession, pkcs11.CKU_SO, "13579");
    module.C_InitPIN(soSession, pin);
    module.C_Logout(soSession);
    module.C_CloseSession(soSession);

    const session = module.C_OpenSession(slot, pkcs11.CKF_SERIAL_SESSION | pkcs11.CKF_RW_SESSION);
    module.C_Login(session, pkcs11.CKU_USER, pin);
    for (const key of keys) provisionKey(pkcs11, module, session, key);
    module.C_Logout(session);
    module.C_CloseSession(session);
  } finally {
    module.C_Finalize();
    module.close();
  }

  return {
    modulePath,
    tokenLabel,
    pin,
    directory,
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

/**
 * Act on a token from outside the adapter, in the same process, the way a
 * token reset, failover or operator would: a second handle on the already
 * initialized module. It is never finalized (that would finalize the
 * adapter's module too), only unloaded.
 */
export function withSideChannel<T>(
  token: SoftHsmToken,
  run: (side: { pkcs11: Pkcs11Js; module: Pkcs11Module; slot: Buffer }) => T,
): T {
  const pkcs11 = loadPkcs11Js();
  const module = new pkcs11.PKCS11();
  module.load(token.modulePath);
  try {
    try {
      module.C_Initialize();
    } catch (err) {
      if ((err as { code?: unknown }).code !== pkcs11.CKR_CRYPTOKI_ALREADY_INITIALIZED) throw err;
    }
    const slot = module
      .C_GetSlotList(true)
      .find((candidate) => module.C_GetTokenInfo(candidate).label.trimEnd() === token.tokenLabel);
    if (slot === undefined) throw new Error(`token ${token.tokenLabel} not found`);
    return run({ pkcs11, module, slot });
  } finally {
    module.close();
  }
}

/** Close every session of this process on the token (ends its login too). */
export function closeAllSessions(token: SoftHsmToken): void {
  withSideChannel(token, ({ module, slot }) => module.C_CloseAllSessions(slot));
}

/** Log this process out of the token, leaving its sessions open but public. */
export function logOut(token: SoftHsmToken): void {
  withSideChannel(token, ({ pkcs11, module, slot }) => {
    const session = module.C_OpenSession(slot, pkcs11.CKF_SERIAL_SESSION);
    try {
      module.C_Logout(session);
    } finally {
      module.C_CloseSession(session);
    }
  });
}

/**
 * Close every session, then replace the key pair labelled `label`: destroy it
 * and, when `regenerate`, generate a new one under the same label and id.
 */
export function replaceKey(token: SoftHsmToken, label: string, regenerate: boolean): void {
  withSideChannel(token, ({ pkcs11, module, slot }) => {
    module.C_CloseAllSessions(slot);
    const session = module.C_OpenSession(slot, pkcs11.CKF_SERIAL_SESSION | pkcs11.CKF_RW_SESSION);
    try {
      module.C_Login(session, pkcs11.CKU_USER, token.pin);
      module.C_FindObjectsInit(session, [{ type: pkcs11.CKA_LABEL, value: label }]);
      const handles = module.C_FindObjects(session, 16);
      module.C_FindObjectsFinal(session);
      for (const handle of handles) module.C_DestroyObject(session, handle);
      if (regenerate) {
        provisionKey(pkcs11, module, session, { kind: "generate", label, id: "7e" });
      }
      module.C_Logout(session);
    } finally {
      module.C_CloseSession(session);
    }
  });
}
