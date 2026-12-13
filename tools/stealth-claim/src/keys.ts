// Key recovery: the stealth keys are a pure function of one wallet signature over
// `STEALTH_DERIVE_MESSAGE` (the same derivation the Xochi app, widget and scanner use).
//
// Secrets are read from the environment or a file, never from argv (argv is visible to
// every local process) and never written anywhere. Only public keys are printed.

import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import {
  STEALTH_DERIVE_MESSAGE,
  computeMetaAddressFromKeys,
  deriveStealthKeys,
  encodeMetaAddress,
  type StealthKeys,
} from "@xochi/signer";

export { STEALTH_DERIVE_MESSAGE };

export interface KeySource {
  /** Name of an env var holding the 65-byte signature over STEALTH_DERIVE_MESSAGE. */
  signatureEnv?: string;
  /** Path of a file holding that signature. */
  signatureFile?: string;
  /** Name of an env var holding the wallet's private key; the signature is made locally. */
  walletKeyEnv?: string;
}

export const DEFAULT_SIGNATURE_ENV = "XOCHI_STEALTH_SIGNATURE";

function readEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) throw new Error(`env ${name} is empty`);
  return value.trim();
}

/** The wallet signature the stealth keys derive from. */
export async function loadSignature(source: KeySource): Promise<string> {
  if (source.walletKeyEnv) {
    const wallet = new ethers.Wallet(readEnv(source.walletKeyEnv));
    // personal_sign: what the Xochi app asks the wallet for.
    return wallet.signMessage(STEALTH_DERIVE_MESSAGE);
  }
  if (source.signatureFile) return readFileSync(source.signatureFile, "utf8").trim();
  return readEnv(source.signatureEnv ?? DEFAULT_SIGNATURE_ENV);
}

export async function loadKeys(source: KeySource): Promise<StealthKeys> {
  return deriveStealthKeys(await loadSignature(source));
}

/** Public half only: safe to print and share. */
export function describeKeys(keys: StealthKeys): {
  spendingPubKey: string;
  viewingPubKey: string;
  metaAddress: string;
} {
  return {
    spendingPubKey: keys.spendingPubKey,
    viewingPubKey: keys.viewingPubKey,
    metaAddress: encodeMetaAddress(computeMetaAddressFromKeys(keys, 1)),
  };
}
