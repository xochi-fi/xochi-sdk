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
 * - IDKit's nonce is `hashToField` of 32 random bytes; this issuer's nonces
 *   are field elements too, but carry their own creation time and MAC so
 *   they can be checked without state (`RpNonceBook`).
 * - A signal given as `0x`-hex is hashed as its bytes: the holder's address
 *   is hashed as its 20 bytes, so letter case does not change the hash.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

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

  /**
   * Sign a context for `action` with a nonce from `nonces` (the nonce's own
   * creation time and `nonces.ttlSeconds` give `created_at` and `expires_at`).
   */
  async sign(action: string, nonces: RpNonceBook, nowSeconds: number): Promise<RpContext> {
    const { nonce, createdAt, expiresAt } = nonces.issue(nowSeconds);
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

/** How far ahead of the issuer's clock a nonce's creation time may be. */
const RP_NONCE_MAX_SKEW_SECONDS = 60;

export type RpNonceStatus = "ok" | "unknown" | "expired" | "spent";

/**
 * Stateless RP nonces: the issuer keeps no record of the contexts it hands
 * out, only of the nonces a credential request has spent, so no number of
 * clients can fill a table of outstanding contexts.
 *
 * A nonce is 32 bytes, `0x00 || created_at (u64 BE) || random (7) ||
 * HMAC-SHA256(key, created_at || random)[0..16]`: a field element (top byte
 * zero, as IDKit's `hashToField` nonces are), checkable with the key alone,
 * expiring `ttlSeconds` after `created_at`. The key is random per process, so
 * contexts from before a restart are unknown after it (the holder fetches a
 * new one). Spent nonces are kept until they expire (by a monotonic clock).
 */
export class RpNonceBook {
  readonly ttlSeconds: number;
  private readonly key: Buffer;
  /** Spent nonces, by nonce, with when they may be forgotten (monotonic ms). */
  private readonly spent = new Map<Hex, number>();
  /** Nonces refunded once already (World or the queue did not take them), same lifetime. */
  private readonly refunded = new Map<Hex, number>();
  private readonly monotonicMs: () => number;

  /**
   * Spent nonces are forgotten by a monotonic clock (`performance.now`), never
   * by the wall clock: a wall clock stepped back cannot prune and so reopen a
   * spent nonce (it is kept for its whole lifetime plus the skew allowance,
   * however the wall clock moves), and a wall clock stepped forward locks
   * nothing beyond the contexts issued while it was ahead (they read as
   * created in the future once it is back, and new contexts work at once).
   */
  constructor(
    ttlSeconds = RP_CONTEXT_TTL_SECONDS,
    key: Buffer = randomBytes(32),
    monotonicMs: () => number = () => performance.now(),
  ) {
    this.ttlSeconds = ttlSeconds;
    this.key = key;
    this.monotonicMs = monotonicMs;
  }

  private tag(body: Uint8Array): Buffer {
    return createHmac("sha256", this.key).update(body).digest().subarray(0, 16);
  }

  issue(nowSeconds: number): { nonce: Hex; createdAt: number; expiresAt: number } {
    const body = concatBytes([numberToBytes(BigInt(nowSeconds), { size: 8 }), randomBytes(7)]);
    const nonce = bytesToHex(concatBytes([Uint8Array.of(0), body, this.tag(body)]));
    return { nonce, createdAt: nowSeconds, expiresAt: nowSeconds + this.ttlSeconds };
  }

  /** Whether `nonce` is one this book issued, unexpired at `nowSeconds` (wall clock) and unspent. */
  check(nonce: Hex, nowSeconds: number): RpNonceStatus {
    return this.checkAt(nonce, nowSeconds);
  }

  private checkAt(nonce: Hex, nowSeconds: number): RpNonceStatus {
    if (!/^0x00[0-9a-f]{62}$/.test(nonce)) return "unknown";
    const bytes = hexToBytes(nonce);
    const body = bytes.subarray(1, 16);
    if (!timingSafeEqual(this.tag(body), Buffer.from(bytes.subarray(16)))) return "unknown";
    const createdAt = Number(BigInt(bytesToHex(bytes.subarray(1, 9))));
    if (createdAt > nowSeconds + RP_NONCE_MAX_SKEW_SECONDS) return "unknown";
    if (nowSeconds > createdAt + this.ttlSeconds) return "expired";
    return this.spent.has(nonce) ? "spent" : "ok";
  }

  /** Spend `nonce` if it checks `ok`; returns its status before spending. */
  spend(nonce: Hex, nowSeconds: number): RpNonceStatus {
    const mono = this.monotonicMs();
    for (const map of [this.spent, this.refunded]) {
      for (const [entry, forgetAt] of map) {
        if (forgetAt < mono) map.delete(entry);
      }
    }
    const status = this.checkAt(nonce, nowSeconds);
    if (status === "ok") {
      // Kept for the nonce's whole lifetime by the monotonic clock: at most
      // ttl + skew from now, whatever the wall clock says later.
      this.spent.set(nonce, mono + (this.ttlSeconds + RP_NONCE_MAX_SKEW_SECONDS) * 1_000);
    }
    return status;
  }

  /** Undo a spend whose request was refused before anything else was spent (a budget). */
  unspend(nonce: Hex): void {
    this.spent.delete(nonce);
  }

  /**
   * Make a spent nonce usable again, once (World did not answer, or the
   * issuer was busy). Returns false, leaving it spent, when it was refunded
   * before: a holder cannot retry one context without end.
   */
  refund(nonce: Hex): boolean {
    const forgetAt = this.spent.get(nonce);
    if (forgetAt === undefined || this.refunded.has(nonce)) return false;
    this.spent.delete(nonce);
    this.refunded.set(nonce, forgetAt);
    return true;
  }

  /** Spent nonces held (they leave as they expire). */
  get spentCount(): number {
    return this.spent.size;
  }
}
