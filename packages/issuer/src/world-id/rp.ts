/**
 * World ID 4.0 relying-party (RP) signatures and signal hashing, as IDKit 4.x
 * computes them (`@worldcoin/idkit-server` `signRequest` and
 * `computeRpSignatureMessage`, `@worldcoin/idkit-core/hashing` `hashSignal`),
 * reimplemented on viem so the issuer takes no new runtime dependency.
 * `test/world-id-rp.test.ts` holds both to those packages (dev dependencies).
 *
 * - `hashToField(bytes)` is `keccak256(bytes) >> 8`, a BN254 field element.
 * - The RP signature message is `0x01 || nonce(32) || created_at u64 BE ||
 *   expires_at u64 BE || hashToField(utf8(action))(32)`, 81 bytes, signed
 *   EIP-191 (`personal_sign` over the raw bytes) with the portal's
 *   `signing_key`; the signature is `r || s || v` with v 27 or 28.
 * - The nonce is `hashToField` of 32 random bytes, so it is a field element.
 * - A signal given as `0x`-hex is hashed as its bytes: the holder's address
 *   is hashed as its 20 bytes, so letter case does not change the hash.
 */

import { randomBytes } from "node:crypto";

import {
  bytesToHex,
  concatBytes,
  getAddress,
  hexToBytes,
  keccak256,
  numberToBytes,
  stringToBytes,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

/** The RP signature message version IDKit 4.x signs. */
const RP_SIGNATURE_MSG_VERSION = 1;
/** IDKit's default `signRequest` ttl. */
export const RP_CONTEXT_TTL_SECONDS = 300;

/** `keccak256(input) >> 8` as 32 bytes (World ID's hash to a field element). */
export function hashToField(input: Uint8Array): Uint8Array {
  const value = BigInt(keccak256(input)) >> 8n;
  return numberToBytes(value, { size: 32 });
}

/** The `signal_hash` World ID binds for a wallet signal (`hashSignal(address)`). */
export function walletSignalHash(holder: Address): Hex {
  return bytesToHex(hashToField(hexToBytes(holder)));
}

/** The 81-byte message an RP signs for a uniqueness request (`computeRpSignatureMessage`). */
export function rpSignatureMessage(
  nonce: Hex,
  createdAt: number,
  expiresAt: number,
  action: string,
): Uint8Array {
  const nonceBytes = hexToBytes(nonce);
  if (nonceBytes.length !== 32) throw new Error("RP nonce must be 32 bytes");
  return concatBytes([
    Uint8Array.of(RP_SIGNATURE_MSG_VERSION),
    nonceBytes,
    numberToBytes(BigInt(createdAt), { size: 8 }),
    numberToBytes(BigInt(expiresAt), { size: 8 }),
    hashToField(stringToBytes(action)),
  ]);
}

/** The `rp_context` IDKit takes (`IDKit.request({ rp_context })`). */
export interface RpContext {
  rp_id: string;
  nonce: Hex;
  created_at: number;
  expires_at: number;
  signature: Hex;
}

/**
 * The RP signer for a World ID instance: `signingKeyHex` (read from
 * `ISSUER_WORLD_ID_SIGNING_KEY_FILE`), refused when `expectedAddress`
 * (`ISSUER_WORLD_ID_SIGNER_ADDRESS`, the address the portal shows) is set and
 * differs. A wrong key would sign contexts World App refuses.
 */
export function loadRpSigner(
  signingKeyHex: string,
  rpId: string,
  expectedAddress: Address | undefined,
): RpSigner {
  const signer = new RpSigner(signingKeyHex, rpId);
  if (expectedAddress !== undefined && signer.address !== getAddress(expectedAddress)) {
    throw new Error(
      `the World ID signing key signs as ${signer.address}, not ISSUER_WORLD_ID_SIGNER_ADDRESS ${getAddress(expectedAddress)}`,
    );
  }
  return signer;
}

/** Holds the portal `signing_key` and signs RP contexts; never leaves the issuer. */
export class RpSigner {
  private readonly account: PrivateKeyAccount;
  private readonly rpId: string;

  constructor(signingKeyHex: string, rpId: string) {
    const digits = signingKeyHex.startsWith("0x") ? signingKeyHex.slice(2) : signingKeyHex;
    if (!/^[0-9a-fA-F]{64}$/.test(digits)) {
      throw new Error("World ID signing key must be 32 bytes of hex");
    }
    this.account = privateKeyToAccount(`0x${digits.toLowerCase()}`);
    this.rpId = rpId;
  }

  /** The address the signing key signs as (public; the portal registers it). */
  get address(): Address {
    return this.account.address;
  }

  /** Sign a fresh context for `action`, valid `ttlSeconds` from `nowSeconds` (wall clock). */
  async sign(
    action: string,
    nowSeconds: number,
    ttlSeconds = RP_CONTEXT_TTL_SECONDS,
  ): Promise<RpContext> {
    const nonce = bytesToHex(hashToField(randomBytes(32)));
    const createdAt = nowSeconds;
    const expiresAt = nowSeconds + ttlSeconds;
    const signature = await this.account.signMessage({
      message: { raw: rpSignatureMessage(nonce, createdAt, expiresAt, action) },
    });
    return {
      rp_id: this.rpId,
      nonce,
      created_at: createdAt,
      expires_at: expiresAt,
      signature,
    };
  }
}
