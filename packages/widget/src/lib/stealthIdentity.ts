/**
 * Stealth identity v2 in the browser, behind `stealthIdentityV2Live` (off by default).
 *
 * A v2 identity is a random master secret (`@xochi/signer` `stealth-identity.ts`), sealed on
 * this device under a passkey's PRF output and, for recovery, under a one-time recovery code
 * (`stealth-seed-store.ts`). No wallet signature is involved, so a site that gets the wallet to
 * sign something learns nothing about the stealth keys, and a lost passkey is recoverable.
 *
 * Design and the create / unlock / migrate flows: `docs/stealth-identity-v2.md`.
 *
 * The device record is keyed by wallet address, like the v1 meta-address cache: one identity
 * per wallet, so two wallets on one device never send the same meta-address (which would let
 * the quote path link them). It holds the passkey's credential id and the passkey envelope,
 * nothing that opens without the passkey. The recovery code is returned once and never stored.
 *
 * The WebAuthn ceremony needs `navigator.credentials` and an RP ID the page may use
 * (`PASSKEY_RP_ID`, `xochi.fi`); an embed on another origin also needs the
 * `publickey-credentials-create` / `-get` permissions policy from its host.
 */

import {
  PASSKEY_RP_ID,
  PASSKEY_RP_NAME,
  deriveStealthScheme1Keys,
  computeMetaAddressFromKeys,
  encodeMetaAddress,
  exportStealthSeedBackup,
  generateStealthMasterSecret,
  generateStealthRecoveryCode,
  openStealthSeed,
  parseStealthSeedEnvelope,
  restoreStealthSeed,
  sealStealthSeed,
  stealthSeedPrfInputBytes,
  stealthIdentityId,
  type StealthKeys,
} from "@xochi/signer";
import { STEALTH_IDENTITY_COPY } from "./stealthIdentityCopy.js";

const base64urlnopad = {
  encode(bytes: Uint8Array): string {
    let binary = "";
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  decode(text: string): Uint8Array<ArrayBuffer> {
    const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  },
};

export const STEALTH_IDENTITY_STORAGE_PREFIX = "xochi:stealth-identity:v2:";

/** Why a v2 flow stopped. The hook maps each to `STEALTH_IDENTITY_COPY`. */
export type StealthIdentityFlowCode =
  | "webauthn_unavailable"
  | "prf_unsupported"
  | "prf_unstable"
  | "cancelled"
  | "no_identity"
  | "unlock_failed"
  | "identity_exists"
  | "enrollment_busy"
  | "enrollment_unavailable"
  | "recovery_mismatch"
  | "recovery_failed"
  | "backup_cancelled"
  | "identity_cancelled";

export class StealthIdentityFlowError extends Error {
  override name = "StealthIdentityFlowError";
  constructor(readonly code: StealthIdentityFlowCode) {
    super(code);
  }
}

/** What this device keeps for one wallet's v2 identity. Nothing in it opens without the passkey. */
export interface StealthIdentityRecord {
  version: 1;
  /** The passkey's credential id, base64url. */
  credentialId: string;
  /** `xss1.` envelope of the master secret under the passkey's PRF output. */
  envelope: string;
  /** Recovery proves key ownership, not authority to replace any wallet registration. */
  recovered?: true;
}

/** The subset of `navigator.credentials` the flows use; injectable for tests. */
export interface CredentialsApi {
  create(options: CredentialCreationOptions): Promise<Credential | null>;
  get(options: CredentialRequestOptions): Promise<Credential | null>;
}

export interface CeremonyOptions {
  credentials?: CredentialsApi;
  /** Defaults to `PASSKEY_RP_ID`. Tests may pass `localhost`. */
  rpId?: string;
  signal?: AbortSignal;
}

// ------------------------------------------------------------------------------------------
// Which path a setup takes
// ------------------------------------------------------------------------------------------

/**
 * - `legacy-signature`: the flag is off and the wallet has no v2 record.
 * - `unlock-v2`: this wallet has a v2 identity on this device; always keep it readable.
 * - `legacy-for-existing`: no v2 identity, but this device has a v1 meta-address for the wallet.
 *   Retain access to those payments without attempting a transition.
 * - `create-v2`: nothing on this device. Never ask for a signature: create a v2 identity.
 */
export type StealthSetupPath =
  | "legacy-signature"
  | "unlock-v2"
  | "legacy-for-existing"
  | "create-v2";

export function stealthSetupPath(state: {
  v2Live: boolean;
  v2OnDevice: boolean;
  v1OnDevice: boolean;
}): StealthSetupPath {
  if (state.v2OnDevice) return "unlock-v2";
  if (!state.v2Live) return "legacy-signature";
  return state.v1OnDevice ? "legacy-for-existing" : "create-v2";
}

// ------------------------------------------------------------------------------------------
// Device record
// ------------------------------------------------------------------------------------------

const storageKey = (address: string) =>
  `${STEALTH_IDENTITY_STORAGE_PREFIX}${address.toLowerCase()}`;

/** null is empty; undefined means storage could not be read. */
export function readStealthIdentitySnapshot(address: string): string | null | undefined {
  try {
    return localStorage.getItem(storageKey(address));
  } catch {
    return undefined;
  }
}

export function loadStealthIdentityRecord(address: string): StealthIdentityRecord | null {
  try {
    const raw = localStorage.getItem(storageKey(address));
    if (!raw) return null;
    const record = JSON.parse(raw) as Partial<StealthIdentityRecord>;
    if (
      record.version !== 1 ||
      typeof record.credentialId !== "string" ||
      typeof record.envelope !== "string" ||
      (record.recovered !== undefined && record.recovered !== true)
    ) {
      return null;
    }
    parseStealthSeedEnvelope(record.envelope);
    return record as StealthIdentityRecord;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------
// WebAuthn PRF ceremonies
// ------------------------------------------------------------------------------------------

function credentialsApi(options: CeremonyOptions): CredentialsApi {
  const api = options.credentials ?? globalThis.navigator?.credentials;
  if (!api) throw new StealthIdentityFlowError("webauthn_unavailable");
  return api;
}

function challenge(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(32));
}

/**
 * A private copy of the PRF `first` result of a ceremony, or null when the authenticator gave
 * none. Never `instanceof ArrayBuffer`: a buffer of another realm (an iframe) fails it, and the
 * signer's own intake does the brand check and the length check.
 */
function prfFirst(credential: Credential | null): ArrayBuffer | null {
  const result = (
    credential as {
      getClientExtensionResults?: () => { prf?: { results?: { first?: BufferSource } } };
    } | null
  )?.getClientExtensionResults?.()?.prf?.results?.first;
  if (!result) return null;
  const bytes = ArrayBuffer.isView(result)
    ? new Uint8Array(result.buffer, result.byteOffset, result.byteLength)
    : new Uint8Array(result);
  return bytes.slice().buffer;
}

async function ceremony<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof StealthIdentityFlowError) throw err;
    // WebAuthn can reject with a DOMException from another realm.
    if (
      err &&
      typeof err === "object" &&
      "name" in err &&
      (err.name === "NotAllowedError" || err.name === "AbortError")
    ) {
      throw new StealthIdentityFlowError("cancelled");
    }
    throw err;
  }
}

async function evaluatePrf(credentialId: string, options: CeremonyOptions): Promise<ArrayBuffer> {
  const api = credentialsApi(options);
  const credential = await ceremony(() =>
    api.get({
      signal: options.signal,
      publicKey: {
        rpId: options.rpId ?? PASSKEY_RP_ID,
        challenge: challenge(),
        allowCredentials: [
          { type: "public-key", id: base64urlnopad.decode(credentialId).slice().buffer },
        ],
        userVerification: "required",
        extensions: { prf: { eval: { first: stealthSeedPrfInputBytes().slice().buffer } } },
      },
    }),
  );
  const prf = prfFirst(credential);
  if (!prf) throw new StealthIdentityFlowError("prf_unsupported");
  return prf;
}

function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i]! ^ y[i]!;
  return d === 0;
}

// ------------------------------------------------------------------------------------------
// Flows
// ------------------------------------------------------------------------------------------

export interface StealthBackupHandoff {
  recoveryCode: string;
  backup: string;
}

interface EnrollmentOptions extends CeremonyOptions {
  /** Resolves true only after the user confirms both the backup and code are saved. */
  confirmBackupSaved: (handoff: StealthBackupHandoff, signal?: AbortSignal) => Promise<boolean>;
  canCommit?: () => boolean;
  onCommit?: (snapshot: string) => void;
}

function checkEnrollment(key: string, options: EnrollmentOptions, expected: string | null): void {
  if (options.signal?.aborted || options.canCommit?.() === false) {
    throw new StealthIdentityFlowError("cancelled");
  }
  // Compare the exact occupied state under the lock, including unrecognized records.
  if (localStorage.getItem(key) !== expected) {
    throw new StealthIdentityFlowError("identity_exists");
  }
}

async function confirmStep(signal: AbortSignal | undefined, confirm: () => Promise<boolean>) {
  if (signal?.aborted) return false;
  let abort: (() => void) | undefined;
  try {
    const cancelled = new Promise<false>((resolve) => {
      abort = () => resolve(false);
      signal?.addEventListener("abort", abort, { once: true });
    });
    return await Promise.race([confirm(), cancelled]);
  } finally {
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

/** Enroll once per wallet/storage origin, after the backup and code have been handed off. */
export async function createStealthIdentity(
  address: string,
  options: EnrollmentOptions,
): Promise<StealthKeys> {
  return enroll(address, options);
}

interface RecoveryOptions extends EnrollmentOptions {
  /** Confirm the complete derived public meta-address before rewrapping. */
  confirmIdentity: (metaAddress: string, signal?: AbortSignal) => Promise<boolean>;
}

/** Recover one identity. An occupied device record can be replaced only by the same seed. */
export async function recoverStealthIdentity(
  address: string,
  backup: string,
  recoveryCode: string,
  options: RecoveryOptions,
): Promise<StealthKeys> {
  const recover = async () => {
    try {
      return await restoreStealthSeed(backup, { kind: "recovery-code", code: recoveryCode });
    } catch {
      throw new StealthIdentityFlowError("recovery_failed");
    }
  };
  return enroll(address, options, { recover, confirmIdentity: options.confirmIdentity });
}

async function enroll(
  address: string,
  options: EnrollmentOptions,
  recovery?: {
    recover: () => Promise<Uint8Array>;
    confirmIdentity: RecoveryOptions["confirmIdentity"];
  },
): Promise<StealthKeys> {
  const key = storageKey(address);
  const locks = globalThis.navigator?.locks;
  // localStorage alone cannot exclude another tab between a read and a write.
  if (!locks) throw new StealthIdentityFlowError("enrollment_unavailable");
  return locks.request(key, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new StealthIdentityFlowError("enrollment_busy");
    const expected = recovery ? localStorage.getItem(key) : null;
    checkEnrollment(key, options, expected);
    if (recovery) {
      const existing = loadStealthIdentityRecord(address);
      if (expected !== null && !existing) throw new StealthIdentityFlowError("identity_exists");
      const master = await recovery.recover();
      let metaAddress: string;
      try {
        if (
          existing &&
          parseStealthSeedEnvelope(existing.envelope).identityId !== stealthIdentityId(master)
        ) {
          throw new StealthIdentityFlowError("recovery_mismatch");
        }
        const keys = deriveStealthScheme1Keys(master);
        try {
          metaAddress = encodeMetaAddress(computeMetaAddressFromKeys(keys, 1));
        } finally {
          keys.spendingKey.fill(0);
          keys.viewingKey.fill(0);
        }
      } finally {
        master.fill(0);
      }
      checkEnrollment(key, options, expected);
      if (
        (await confirmStep(options.signal, () =>
          recovery.confirmIdentity(metaAddress, options.signal),
        )) !== true
      ) {
        throw new StealthIdentityFlowError(
          options.signal?.aborted ? "cancelled" : "identity_cancelled",
        );
      }
    }
    checkEnrollment(key, options, expected);
    const { handoff, record } = await prepareEnrollment(options, recovery?.recover);
    checkEnrollment(key, options, expected);
    if (
      (await confirmStep(options.signal, () =>
        options.confirmBackupSaved(handoff, options.signal),
      )) !== true
    ) {
      throw new StealthIdentityFlowError(
        options.signal?.aborted ? "cancelled" : "backup_cancelled",
      );
    }
    checkEnrollment(key, options, expected);
    const keys = await unlockRecord(record, options);
    try {
      checkEnrollment(key, options, expected);
      const snapshot = JSON.stringify(record);
      localStorage.setItem(key, snapshot);
      options.onCommit?.(snapshot);
      return keys;
    } catch (error) {
      keys.spendingKey.fill(0);
      keys.viewingKey.fill(0);
      throw error;
    }
  });
}

async function prepareEnrollment(options: EnrollmentOptions, recover?: () => Promise<Uint8Array>) {
  const api = credentialsApi(options);
  const prfInput = stealthSeedPrfInputBytes().slice().buffer;
  const created = await ceremony(() =>
    api.create({
      signal: options.signal,
      publicKey: {
        rp: { id: options.rpId ?? PASSKEY_RP_ID, name: PASSKEY_RP_NAME },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: STEALTH_IDENTITY_COPY.passkeyUserName,
          displayName: STEALTH_IDENTITY_COPY.passkeyUserName,
        },
        challenge: challenge(),
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        extensions: { prf: { eval: { first: prfInput } } },
      },
    }),
  );
  const rawId = (created as PublicKeyCredential | null)?.rawId;
  if (!rawId) throw new StealthIdentityFlowError("cancelled");
  const credentialId = base64urlnopad.encode(new Uint8Array(rawId));

  // The PRF at creation is optional. Require two independent matching evaluations.
  let first: ArrayBuffer | null = null;
  let second: ArrayBuffer | null = null;
  let master: Uint8Array | undefined;
  try {
    first = prfFirst(created) ?? (await evaluatePrf(credentialId, options));
    if (options.signal?.aborted) throw new StealthIdentityFlowError("cancelled");
    second = await evaluatePrf(credentialId, options);
    if (!sameBytes(first, second)) throw new StealthIdentityFlowError("prf_unstable");
    if (options.signal?.aborted) throw new StealthIdentityFlowError("cancelled");

    master = recover ? await recover() : generateStealthMasterSecret();
    const recoveryCode = generateStealthRecoveryCode();
    const passkeyEnvelope = await sealStealthSeed(master, { kind: "passkey", prf: first });
    const recoveryEnvelope = await sealStealthSeed(master, {
      kind: "recovery-code",
      code: recoveryCode,
    });
    const record: StealthIdentityRecord = {
      version: 1,
      credentialId,
      envelope: passkeyEnvelope,
      ...(recover ? { recovered: true as const } : {}),
    };
    return {
      record,
      handoff: {
        recoveryCode,
        backup: exportStealthSeedBackup([passkeyEnvelope, recoveryEnvelope]),
      },
    };
  } finally {
    master?.fill(0);
    if (first) new Uint8Array(first).fill(0);
    if (second) new Uint8Array(second).fill(0);
  }
}

/** Unlocks `address`'s v2 identity on this device with its passkey: its scheme 1 keys. */
export async function unlockStealthIdentity(
  address: string,
  options: CeremonyOptions = {},
): Promise<StealthKeys> {
  const record = loadStealthIdentityRecord(address);
  if (!record) throw new StealthIdentityFlowError("no_identity");
  return unlockRecord(record, options);
}

async function unlockRecord(record: StealthIdentityRecord, options: CeremonyOptions) {
  const prf = await evaluatePrf(record.credentialId, options);
  let master: Uint8Array;
  try {
    master = await openStealthSeed(record.envelope, { kind: "passkey", prf });
  } catch {
    throw new StealthIdentityFlowError("unlock_failed");
  } finally {
    new Uint8Array(prf).fill(0);
  }
  try {
    return deriveStealthScheme1Keys(master);
  } finally {
    master.fill(0);
  }
}

/**
 * Recovery on a device without the passkey: the backup and its recovery code give the scheme 1
 * keys. Stores nothing; re-protecting the identity with a new passkey is a separate step.
 */
export async function restoreStealthIdentity(
  backup: string,
  recoveryCode: string,
): Promise<StealthKeys> {
  const master = await restoreStealthSeed(backup, { kind: "recovery-code", code: recoveryCode });
  try {
    return deriveStealthScheme1Keys(master);
  } finally {
    master.fill(0);
  }
}
