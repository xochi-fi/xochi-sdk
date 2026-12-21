// Key recovery, from one of two identities:
//
//   - v2: a seed backup (`xochi.stealth.seed-backup.v1`, `@xochi/signer` `stealth-seed-store.ts`)
//     opened with its recovery code. The keys are `deriveStealthScheme1Keys(master)`.
//   - v1 (legacy): one wallet signature over `STEALTH_DERIVE_MESSAGE` (`deriveStealthKeys`),
//     for payments made to a v1 meta-address.
//
// There is no default source: a secret is read only where a flag names it (an env var, a file,
// stdin) or typed at a hidden prompt when the tool runs in a terminal. Never from argv (argv is
// visible to every local process), never written anywhere. Only public keys are printed.

import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import {
  STEALTH_DERIVE_MESSAGE,
  computeMetaAddressFromKeys,
  deriveStealthScheme1Keys,
  deriveStealthKeys,
  encodeMetaAddress,
  restoreStealthSeed,
  type StealthKeys,
} from "@xochi/signer";

export { STEALTH_DERIVE_MESSAGE };

/** Asks for a secret without echoing it. Absent when stdin is not a terminal. */
export type HiddenPrompt = (question: string) => Promise<string>;

export interface KeySource {
  /** v1: name of an env var holding the 65-byte signature over STEALTH_DERIVE_MESSAGE. */
  signatureEnv?: string;
  /** v1: path of a file holding that signature. */
  signatureFile?: string;
  /** v1: read the signature from stdin (one line). */
  signatureStdin?: boolean;
  /** v1: name of an env var holding the wallet's private key; the signature is made locally. */
  walletKeyEnv?: string;
  /** v2: path of a seed backup document. */
  backupFile?: string;
  /** v2: name of an env var holding the backup's recovery code; else it is prompted. */
  recoveryCodeEnv?: string;
}

/** The identity the keys came from. */
export type IdentityVersion = 1 | 2;

export interface LoadedKeys {
  version: IdentityVersion;
  keys: StealthKeys;
}

export interface KeyInput {
  /** Hidden prompt for a terminal; absent otherwise. */
  prompt?: HiddenPrompt;
  /** All of stdin as text, for `--signature-stdin`. */
  readStdin?: () => Promise<string>;
}

export class KeySourceError extends Error {}

function readEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) throw new KeySourceError(`env ${name} is empty`);
  return value.trim();
}

/** Ethers errors can embed the rejected value. Keep them inside the secret input boundary. */
export function readWalletKeyEnv(name: string): ethers.Wallet {
  const value = readEnv(name);
  try {
    return new ethers.Wallet(value);
  } catch {
    throw new KeySourceError(`env ${name} must hold a valid private key`);
  }
}

const V1_FLAGS = ["signatureEnv", "signatureFile", "signatureStdin", "walletKeyEnv"] as const;

/** Whether any flag names a key source. */
export function hasKeySource(source: KeySource): boolean {
  return V1_FLAGS.some((k) => Boolean(source[k])) || Boolean(source.backupFile);
}

function checkOneSource(source: KeySource): void {
  const named = V1_FLAGS.filter((k) => Boolean(source[k])).length + (source.backupFile ? 1 : 0);
  if (named > 1) {
    throw new KeySourceError(
      "name one key source: --backup-file, --signature-file, --signature-env, --signature-stdin or --wallet-key-env",
    );
  }
  if (source.recoveryCodeEnv && !source.backupFile) {
    throw new KeySourceError("--recovery-code-env needs --backup-file");
  }
}

/** The v1 wallet signature the legacy keys derive from. */
export async function loadSignature(source: KeySource, input: KeyInput = {}): Promise<string> {
  if (source.walletKeyEnv) {
    const wallet = readWalletKeyEnv(source.walletKeyEnv);
    try {
      // personal_sign: what the Xochi app asks the wallet for.
      return await wallet.signMessage(STEALTH_DERIVE_MESSAGE);
    } catch {
      throw new KeySourceError(
        "could not sign the legacy Stealth message with the named wallet key",
      );
    }
  }
  if (source.signatureFile) return readFileSync(source.signatureFile, "utf8").trim();
  if (source.signatureEnv) return readEnv(source.signatureEnv);
  if (source.signatureStdin) {
    if (!input.readStdin) throw new KeySourceError("--signature-stdin: stdin is not readable");
    const text = (await input.readStdin()).trim();
    if (!text) throw new KeySourceError("--signature-stdin: stdin is empty");
    return text.split(/\r?\n/)[0]!.trim();
  }
  if (input.prompt) return (await input.prompt("v1 signature (hidden): ")).trim();
  throw new KeySourceError(
    "no key source: pass --backup-file (v2) or --signature-file, --signature-env, --signature-stdin, --wallet-key-env (v1), or run in a terminal to type the signature",
  );
}

async function loadV2(source: KeySource & { backupFile: string }, input: KeyInput) {
  const backup = readFileSync(source.backupFile, "utf8");
  let code: string;
  if (source.recoveryCodeEnv) code = readEnv(source.recoveryCodeEnv);
  else if (input.prompt) code = await input.prompt("recovery code (hidden): ");
  else
    throw new KeySourceError("--backup-file needs --recovery-code-env, or a terminal to type it");
  const master = await restoreStealthSeed(backup, { kind: "recovery-code", code });
  try {
    return deriveStealthScheme1Keys(master);
  } finally {
    master.fill(0);
  }
}

/** The scheme 1 keys of the named (or prompted) identity. */
export async function loadKeys(source: KeySource, input: KeyInput = {}): Promise<LoadedKeys> {
  checkOneSource(source);
  if (source.backupFile) {
    const keys = await loadV2({ ...source, backupFile: source.backupFile }, input);
    return { version: 2, keys };
  }
  return { version: 1, keys: deriveStealthKeys(await loadSignature(source, input)) };
}

/** Public half only: safe to print and share. */
export function describeKeys({ version, keys }: LoadedKeys): {
  identity: string;
  spendingPubKey: string;
  viewingPubKey: string;
  metaAddress: string;
} {
  return {
    identity: version === 2 ? "v2" : "v1 (legacy)",
    spendingPubKey: keys.spendingPubKey,
    viewingPubKey: keys.viewingPubKey,
    metaAddress: encodeMetaAddress(computeMetaAddressFromKeys(keys, 1)),
  };
}
