/**
 * Foundry (Web3 Secret Storage v3) keystore decryption for the publisher EOA.
 *
 * The publisher only pays gas for `publishCredentialRoot`; the Oracle also
 * requires the credential signer's EIP-712 signature, which only the signing
 * daemon's HSM key can make. `cast wallet new` writes scrypt keystores;
 * pbkdf2 (hmac-sha256) is accepted too. The MAC is checked before the key is
 * used, so a wrong password is refused rather than yielding a wrong key.
 */

import { createDecipheriv, pbkdf2Sync, scryptSync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

import { getAddress, keccak256, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { z } from "zod";

const hex = z.string().regex(/^(0x)?[0-9a-fA-F]*$/, "expected hex");

const KdfSchema = z.discriminatedUnion("kdf", [
  z.object({
    kdf: z.literal("scrypt"),
    kdfparams: z.object({
      dklen: z.literal(32),
      n: z.number().int().positive(),
      r: z.number().int().positive(),
      p: z.number().int().positive(),
      salt: hex,
    }),
  }),
  z.object({
    kdf: z.literal("pbkdf2"),
    kdfparams: z.object({
      dklen: z.literal(32),
      c: z.number().int().positive(),
      prf: z.literal("hmac-sha256"),
      salt: hex,
    }),
  }),
]);

const KeystoreSchema = z.object({
  version: z.literal(3),
  address: z.string().optional(),
  crypto: z
    .object({
      cipher: z.literal("aes-128-ctr"),
      cipherparams: z.object({ iv: hex }),
      ciphertext: hex,
      mac: hex,
    })
    .and(KdfSchema),
});

function bytes(value: string): Buffer {
  return Buffer.from(value.replace(/^0x/, ""), "hex");
}

/** Decrypt the keystore at `path` with `password` into a viem account. */
export function loadPublisherAccount(path: string, password: string): PrivateKeyAccount {
  const json: unknown = JSON.parse(readFileSync(path, "utf8"));
  const keystore = KeystoreSchema.parse(json);
  const { crypto } = keystore;
  const derived =
    crypto.kdf === "scrypt"
      ? scryptSync(password, bytes(crypto.kdfparams.salt), 32, {
          N: crypto.kdfparams.n,
          r: crypto.kdfparams.r,
          p: crypto.kdfparams.p,
          maxmem: 256 * crypto.kdfparams.n * crypto.kdfparams.r + 1024 * 1024,
        })
      : pbkdf2Sync(password, bytes(crypto.kdfparams.salt), crypto.kdfparams.c, 32, "sha256");
  const ciphertext = bytes(crypto.ciphertext);
  const mac = bytes(keccak256(Buffer.concat([derived.subarray(16, 32), ciphertext])));
  const expected = bytes(crypto.mac);
  if (expected.length !== mac.length || !timingSafeEqual(expected, mac)) {
    throw new Error("publisher keystore: wrong password or corrupt keystore (MAC mismatch)");
  }
  const decipher = createDecipheriv(
    "aes-128-ctr",
    derived.subarray(0, 16),
    bytes(crypto.cipherparams.iv),
  );
  const privateKey = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  if (privateKey.length !== 32) throw new Error("publisher keystore: key is not 32 bytes");
  const account = privateKeyToAccount(`0x${privateKey.toString("hex")}` as Hex);
  privateKey.fill(0);
  derived.fill(0);
  if (
    keystore.address !== undefined &&
    keystore.address !== "" &&
    getAddress(`0x${keystore.address.replace(/^0x/, "")}`) !== account.address
  ) {
    throw new Error("publisher keystore: decrypted key does not match the keystore address");
  }
  return account;
}
