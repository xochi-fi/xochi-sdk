/**
 * Opens the daemon's signing key from its configured source.
 *
 * PKCS#11 is the production path: the key never leaves the token and only
 * 32-byte digests reach it. The raw-hex key is development-only (config
 * refuses it without `SIGNER_DEV_RAW_KEY=1`) and announces itself on stderr.
 */

import { constants } from "node:fs";
import { open } from "node:fs/promises";

import {
  HexPrivateKeyLoader,
  loadLocalSigner,
  openPkcs11Signer,
  type DestroyableDigestSigner,
} from "@xochi/provider";
import type { DaemonConfig } from "./config.ts";

/**
 * Read a PIN file, dropping one trailing newline. Refuses a symlink, a
 * non-regular file, or one with any group or other permission bits (it must be
 * `0600` or `0400`). The checks run on the opened descriptor, so the file
 * cannot be swapped between check and read.
 */
export async function readPin(pinFile: string): Promise<string> {
  const handle = await open(pinFile, constants.O_RDONLY | constants.O_NOFOLLOW);
  let raw: string;
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new Error(`PKCS#11 PIN file ${pinFile} is not a regular file`);
    }
    if ((stats.mode & 0o077) !== 0) {
      throw new Error(
        `PKCS#11 PIN file ${pinFile} is accessible by group or others ` +
          `(mode ${(stats.mode & 0o777).toString(8)}); chmod 600 it`,
      );
    }
    raw = await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
  const pin = raw.replace(/\r?\n$/, "");
  if (pin === "") throw new Error(`PKCS#11 PIN file ${pinFile} is empty`);
  return pin;
}

export async function openSigner(config: DaemonConfig): Promise<DestroyableDigestSigner> {
  const source = config.signer;
  if (source.kind === "pkcs11") {
    return openPkcs11Signer({
      modulePath: source.modulePath,
      tokenLabel: source.tokenLabel,
      pin: await readPin(source.pinFile),
      keyLabel: source.keyLabel,
      keyId: source.keyId,
      allowImportedKey: source.allowImportedKey,
      label: config.providerLabel,
    });
  }
  process.stderr.write(
    "[xochi-provider] WARNING: signing with SIGNER_PRIVATE_KEY_HEX (development only; use SIGNER_PKCS11_* in production)\n",
  );
  return loadLocalSigner(new HexPrivateKeyLoader(source.keyHex, config.providerLabel));
}
