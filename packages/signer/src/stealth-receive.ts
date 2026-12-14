// ERC-5564 / ERC-6538 receive-side stealth crypto: deriving a wallet's stealth
// keys from a signature, its meta-address, the sender's one-time address, and
// the receiver's view-tag filter and owner derivation.
//
// Moved from the Xochi widget (`src/lib/stealth.ts`) and `@xochi/shared`
// byte-for-byte. `computeStealthAddress` is the reference two Elixir conformance
// suites check themselves against (raxol `stealth_vectors.json`, forward; the
// reverse fixture in `test/vectors/`), so its output is frozen.
//
// Network-free. A standard payment to `address(P')` matches by comparing
// `deriveStealthOwner(...).stealthEOA` with the announced address; matching a
// legacy counterfactual account (`getAddress(owner, salt)` on the factory) and
// reading balances are on-chain reads and stay with the caller, which also owns
// the factory allowlist.
//
// @see https://eips.ethereum.org/EIPS/eip-5564
// @see https://eips.ethereum.org/EIPS/eip-6538

import { secp256k1 } from "@noble/curves/secp256k1";
import { ethers } from "ethers";
import { deriveStealthPrivateKey, stealthAddressFromPrivateKey } from "./stealth.js";
import { modOrder, sharedSecretHash, strip0x } from "./stealth-ecdh.js";

/** ERC-5564 Announcer contract address. */
export const ERC5564_ANNOUNCER = "0x55649E01B5Df198D18D95b5cc5051630cfD45564";

/** ERC-6538 Registry contract address. */
export const ERC6538_REGISTRY = "0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538";

/** Scheme ID for secp256k1 with view tags (ERC-5564). */
export const STEALTH_SCHEME_ID = 1;

/**
 * The message a wallet signs to derive its LEGACY (identity v1) stealth keys. Only for
 * recovering v1 keys to scan and claim existing payments; never prompt it for a new setup.
 *
 * `deriveStealthKeys` is a pure function of this signature, so the string IS the
 * key namespace: change a character and the same wallet derives a different
 * spending/viewing pair, a different meta-address, and matches none of the
 * announcements its payments were actually sent to (xochi#471). The bytes are
 * pinned by `test/stealth-derive-namespace.test.ts`.
 *
 * Changing this string strands every existing stealth payment. Do not edit it.
 */
export const STEALTH_DERIVE_MESSAGE =
  "Sign this message to derive your Xochi stealth keys.\n\nThis signature will be used to create receiving addresses that only you can spend from.";

/**
 * Why `deriveStealthKeys` refused a signature. Worded for the user (the Xochi
 * app and widget show it verbatim) and identical to the Xochi app's
 * `STEALTH_SIGNER_UNSUPPORTED`.
 */
export const STEALTH_SIGNER_UNSUPPORTED =
  "Stealth needs a standard wallet. Smart wallets (Safe, Base Account) can't hold stealth keys yet -- send this one public.";

/**
 * Stealth spending public keys whose PRIVATE keys are public (xochi#679).
 *
 * The Safe Apps provider answers `personal_sign` with `0x` for on-chain message
 * signing, and `0x` derives one fixed key pair, the same for every such wallet
 * and computable by anyone. A payout to it can be found and swept by anyone.
 * Same list as `@xochi/shared`'s.
 */
export const COMPROMISED_STEALTH_SPENDING_PUB_KEYS: readonly string[] = [
  "0x027826f41c98a177d441184f2324bbb274db6306cd2e7d54b242f8a399e7eba795",
];

/**
 * Whether a spending public key is on `COMPROMISED_STEALTH_SPENDING_PUB_KEYS`.
 * Use it on a meta-address that did not come from `deriveStealthKeys` (a cached
 * or registered one), which may predate the refusal.
 */
export function isCompromisedStealthSpendingPubKey(spendingPubKey: string): boolean {
  const normalized = "0x" + strip0x(spendingPubKey).toLowerCase();
  return COMPROMISED_STEALTH_SPENDING_PUB_KEYS.includes(normalized);
}

/** A private scalar as bytes or `0x` hex. */
export type StealthScalar = Uint8Array | string;

/**
 * Stealth meta-address: the spending and viewing public keys a wallet registers
 * on ERC-6538 and shares publicly. `C` narrows `chainId` for callers with their
 * own chain-id union.
 */
export interface StealthMetaAddress<C extends number = number> {
  /** Compressed secp256k1 spending public key (33 bytes hex). */
  spendingPubKey: string;
  /** Compressed secp256k1 viewing public key (33 bytes hex). */
  viewingPubKey: string;
  /** Chain the meta-address is registered on. */
  chainId: C;
}

/** Scheme 1 stealth keys: from a v2 identity, or (legacy) a wallet signature. Never shared or stored. */
export interface StealthKeys {
  /** Private spending key (32 bytes), in [1, n-1]. */
  spendingKey: Uint8Array;
  /** Private viewing/scanning key (32 bytes), in [1, n-1]. */
  viewingKey: Uint8Array;
  /** Compressed public spending key (33 bytes hex). */
  spendingPubKey: string;
  /** Compressed public viewing key (33 bytes hex). */
  viewingPubKey: string;
}

/** What a sender derives for one stealth payment. */
export interface StealthSettlement {
  /** One-time stealth address, lowercase hex. */
  stealthAddress: string;
  /** Ephemeral public key for ECDH (33 bytes hex). */
  ephemeralPubKey: string;
  /** View tag for fast scanning (0-255). */
  viewTag: number;
}

/** ERC-5564 `Announcement` event data. */
export interface StealthAnnouncement {
  /** Scheme ID (1 for secp256k1 with view tags). */
  schemeId: number;
  /** Address that received the funds. */
  stealthAddress: string;
  /** Caller that made the announcement. */
  caller: string;
  /** Ephemeral public key (33 bytes hex). */
  ephemeralPubKey: string;
  /** Metadata, view tag in the first byte. */
  metadata: string;
  blockNumber: number;
  txHash: string;
  logIndex: number;
}

/**
 * Where a scheme-1 payment's funds sit, which decides how it is matched, decoded and
 * claimed.
 *
 * - `simple_account`: the legacy Xochi payout. The announced address is the
 *   counterfactual SimpleAccount `factory.getAddress(address(P'), 0)` and the
 *   metadata is the 109-byte Xochi layout ({@link decodeAnnouncementMetadata}).
 * - `eip7702`: the standard ERC-5564 payout. The announced address is `address(P')`
 *   itself and the metadata is the 57-byte ERC-5564 layout
 *   ({@link decodeStandardAnnouncementMetadata}). Spent as an EOA, or gaslessly by
 *   delegating `P'` to Simple7702Account under EIP-7702.
 */
export type StealthAccountScheme = "simple_account" | "eip7702";

/** A payment a scan matched to the receiver. */
export interface StealthPayment {
  /** The announcement that matched. */
  announcement: StealthAnnouncement;
  /**
   * Which address the announcement matched, set by the scan. Absent reads as
   * `simple_account`, the only scheme scans produced before `eip7702`.
   */
  accountScheme?: StealthAccountScheme;
  /** Private key that controls the stealth owner. */
  stealthPrivKey: Uint8Array;
  /** Token address, from the metadata or a separate lookup. */
  tokenAddress?: string;
  /** Amount received, from chain state. */
  amount?: string;
}

/** The per-payment stealth key and owner for an announcement. */
export interface StealthDerivation {
  /**
   * Per-payment stealth spending private key. It controls the stealth owner EOA
   * and, through it, the counterfactual SimpleAccount it owns.
   */
  stealthPrivKey: Uint8Array;
  /** The stealth owner EOA, address(P'), checksummed. */
  stealthEOA: string;
}

/**
 * Everything the ERC-5564 metadata blob carries beyond the view tag.
 *
 * Riddler packs the full settlement description in, so the recipient can
 * reconstruct a payment from the announcement alone; only the owner EOA (which
 * needs the viewing key) is absent.
 */
export interface AnnouncementMetadata {
  /** ERC-5564 view tag: the first byte of `keccak(sharedSecret)`. */
  viewTag: number;
  /** ERC-20 the payment settled in. */
  token: string;
  /** 4-byte transfer selector. */
  selector: string;
  /** Payout in token base units. */
  amount: bigint;
  /** SimpleAccountFactory that owns the counterfactual. */
  factory: string;
  /** CREATE2 salt (0 in every announcement to date). */
  salt: bigint;
}

/**
 * Byte layout of the metadata blob:
 * `[viewTag(1)][token(20)][selector(4)][amount(32)][factory(20)][salt(32)]`.
 */
const METADATA_BYTES = 1 + 20 + 4 + 32 + 20 + 32;

/**
 * Length of the ERC-5564 token-transfer metadata:
 * `[viewTag(1)][selector(4)][token(20)][amount(32)]`. Note the selector comes before
 * the token, the reverse of the 109-byte Xochi layout.
 */
export const STANDARD_METADATA_BYTES = 1 + 4 + 20 + 32;

/** ERC-5564's selector for a native ETH payment (`0xeeeeeeee`). */
export const ERC5564_NATIVE_SELECTOR = "0xeeeeeeee";

/** ERC-5564's token address for a native ETH payment. */
export const ERC5564_NATIVE_TOKEN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

/** The ERC-5564 metadata of a standard scheme-1 token or ETH payment. */
export interface StandardAnnouncementMetadata {
  /** ERC-5564 view tag: the first byte of `keccak(sharedSecret)`. */
  viewTag: number;
  /** 4-byte function selector; {@link ERC5564_NATIVE_SELECTOR} for native ETH. */
  selector: string;
  /** Token contract, lowercase; {@link ERC5564_NATIVE_TOKEN} for native ETH. */
  token: string;
  /** Amount in base units (wei for ETH; a token id under an ERC-721 selector). */
  amount: bigint;
}

// ethers accepts bytes only if they pass `instanceof Uint8Array`, which a
// Uint8Array from another realm (an iframe, a jsdom test environment) fails, so
// those are copied into this realm.
function toBytes(value: StealthScalar): Uint8Array {
  if (typeof value === "string") return ethers.getBytes("0x" + strip0x(value));
  return value instanceof Uint8Array ? value : Uint8Array.from(value);
}

/** Compressed (33-byte) public key of a private scalar, `0x` hex. */
function compressedPublicKey(privateKey: Uint8Array): string {
  return ethers.hexlify(
    secp256k1.ProjectivePoint.BASE.multiply(modOrder(privateKey)).toRawBytes(true),
  );
}

/**
 * Validate a compressed secp256k1 public key (33 bytes): `02` or `03` followed by
 * the 32-byte X coordinate.
 */
function isValidCompressedPubKey(hex: string): boolean {
  const clean = strip0x(hex);
  if (clean.length !== 66) return false;
  const prefix = clean.slice(0, 2);
  return prefix === "02" || prefix === "03";
}

/**
 * LEGACY (identity v1): read-only. Use it to scan and claim payments already made to a v1
 * meta-address; a new identity comes from `deriveStealthIdentityV2` (`stealth-identity.ts`),
 * never from a signature. Anyone who obtains or re-creates this signature holds both keys, and
 * they cannot be rotated.
 *
 * Derive stealth keys from the wallet's signature over `STEALTH_DERIVE_MESSAGE`:
 * `keccak256(utf8("stealth:spending:" + sigHex))` and
 * `keccak256(utf8("stealth:viewing:" + sigHex))`, `sigHex` without `0x`.
 *
 * Only a 65-byte (r, s, v) ECDSA signature, as hex with or without `0x`, is a
 * stable seed; anything else throws `STEALTH_SIGNER_UNSUPPORTED`. The other
 * answers are smart-account ones: an ERC-6492 envelope, an ERC-1271 blob, or `0x`
 * from the Safe Apps provider, which derives the same publicly computable keys
 * for every wallet. A result on `COMPROMISED_STEALTH_SPENDING_PUB_KEYS` throws
 * the same error.
 *
 * Both private keys are returned reduced into [1, n-1], the range
 * `deriveStealthPrivateKey` accepts. The reduction cannot change a public key, a
 * stealth address or a view tag: k*G == (k mod n)*G.
 */
export function deriveStealthKeys(signature: string): StealthKeys {
  if (typeof signature !== "string" || !/^(0x)?[0-9a-fA-F]{130}$/.test(signature)) {
    throw new Error(STEALTH_SIGNER_UNSUPPORTED);
  }
  const cleanSig = strip0x(signature);

  // keccak256 of the UTF-8 domain-tagged signature hex, reduced mod n, as 32 bytes.
  const deriveKey = (domain: string): Uint8Array => {
    const preimage = toBytes(new TextEncoder().encode(domain + ":" + cleanSig));
    const hash = ethers.keccak256(preimage);
    return ethers.getBytes("0x" + modOrder(ethers.getBytes(hash)).toString(16).padStart(64, "0"));
  };

  const spendingKey = deriveKey("stealth:spending");
  const viewingKey = deriveKey("stealth:viewing");

  // A zero scalar (mod n) has no public key and cannot spend. Impossible from
  // keccak256 in practice; guarded so a bad key surfaces here, not in a multiply.
  if (modOrder(spendingKey) === 0n || modOrder(viewingKey) === 0n) {
    throw new Error("Derived stealth key is out of range; re-sign to derive keys");
  }

  const spendingPubKey = compressedPublicKey(spendingKey);
  if (isCompromisedStealthSpendingPubKey(spendingPubKey)) {
    throw new Error(STEALTH_SIGNER_UNSUPPORTED);
  }

  return {
    spendingKey,
    viewingKey,
    spendingPubKey,
    viewingPubKey: compressedPublicKey(viewingKey),
  };
}

/** The stealth meta-address for a pair of public keys; what gets registered on ERC-6538. */
export function computeMetaAddress<C extends number>(
  spendingPubKey: string,
  viewingPubKey: string,
  chainId: C,
): StealthMetaAddress<C> {
  return { spendingPubKey, viewingPubKey, chainId };
}

/** The stealth meta-address for derived stealth keys. */
export function computeMetaAddressFromKeys<C extends number>(
  keys: Pick<StealthKeys, "spendingPubKey" | "viewingPubKey">,
  chainId: C,
): StealthMetaAddress<C> {
  return computeMetaAddress(keys.spendingPubKey, keys.viewingPubKey, chainId);
}

/**
 * Encode a meta-address as `st:eth:0x{spendingPubKey}{viewingPubKey}`. Throws
 * unless both keys are compressed secp256k1 public keys.
 */
export function encodeMetaAddress(metaAddress: StealthMetaAddress): string {
  if (!isValidCompressedPubKey(metaAddress.spendingPubKey)) {
    throw new Error("Invalid spending public key");
  }
  if (!isValidCompressedPubKey(metaAddress.viewingPubKey)) {
    throw new Error("Invalid viewing public key");
  }
  return `st:eth:0x${strip0x(metaAddress.spendingPubKey)}${strip0x(metaAddress.viewingPubKey)}`;
}

/**
 * Sender side: the one-time stealth address for a recipient's meta-address and
 * an ephemeral private key (ERC-5564):
 *
 * 1. shared secret S = r * V
 * 2. view tag = first byte of keccak256(compressed(S))
 * 3. stealth public key P' = P + keccak256(compressed(S)) * G
 * 4. stealth address = address(P'), lowercase
 *
 * Frozen: the reference for the raxol forward and reverse conformance suites.
 */
export function computeStealthAddress(
  metaAddress: StealthMetaAddress,
  ephemeralPrivKey: StealthScalar,
): StealthSettlement {
  const ephemeral = toBytes(ephemeralPrivKey);
  const hashBytes = ethers.getBytes(sharedSecretHash(metaAddress.viewingPubKey, ephemeral));

  const tweakPoint = secp256k1.ProjectivePoint.BASE.multiply(modOrder(hashBytes));
  const stealthPubKey = secp256k1.ProjectivePoint.fromHex(
    ethers.getBytes("0x" + strip0x(metaAddress.spendingPubKey)),
  )
    .add(tweakPoint)
    .toRawBytes(false);

  return {
    stealthAddress: "0x" + ethers.keccak256(stealthPubKey.slice(1)).slice(-40),
    ephemeralPubKey: compressedPublicKey(ephemeral),
    viewTag: hashBytes[0]!,
  };
}

/**
 * The ERC-5564 view tag: the first metadata byte. Returns 0 for empty or short
 * metadata; throws on non-hex.
 */
export function extractViewTag(metadata: string): number {
  const clean = strip0x(metadata);
  if (clean.length < 2) return 0;
  const parsed = parseInt(clean.slice(0, 2), 16);
  if (isNaN(parsed)) {
    throw new Error(`Invalid view tag hex: ${clean.slice(0, 2)}`);
  }
  return parsed;
}

/**
 * Decode the full metadata blob. `null`, not a throw, when it is shorter than
 * the layout or not hex: ERC-5564 mandates only the view-tag byte, so a
 * third-party (or older) announcer may carry nothing else.
 */
export function decodeAnnouncementMetadata(metadata: string): AnnouncementMetadata | null {
  const clean = strip0x(metadata);
  if (clean.length < METADATA_BYTES * 2) return null;
  if (!/^[0-9a-fA-F]+$/.test(clean.slice(0, METADATA_BYTES * 2))) return null;

  // Cursor in hex characters, two per byte.
  let at = 0;
  const take = (bytes: number): string => {
    const slice = clean.slice(at, at + bytes * 2);
    at += bytes * 2;
    return slice;
  };

  const viewTag = parseInt(take(1), 16);
  const token = "0x" + take(20);
  const selector = "0x" + take(4);
  const amount = BigInt("0x" + take(32));
  const factory = "0x" + take(20);
  const salt = BigInt("0x" + take(32));

  return { viewTag, token, selector, amount, factory, salt };
}

/**
 * Decode ERC-5564 standard metadata, `[viewTag][selector][token][amount]`, the layout
 * standard scheme-1 senders (ScopeLift's `buildMetadataForERC20` / `ForETH`) write.
 * Bytes past the 57 are ignored, since ERC-5564 lets a sender append more. `null`, not
 * a throw, when it is shorter or not hex.
 *
 * Length alone does not tell the two layouts apart (a 109-byte blob parses under both),
 * so which decoder applies follows from which address the announcement matched: see
 * {@link StealthAccountScheme}.
 */
export function decodeStandardAnnouncementMetadata(
  metadata: string,
): StandardAnnouncementMetadata | null {
  const clean = strip0x(metadata);
  if (clean.length < STANDARD_METADATA_BYTES * 2) return null;
  if (!/^[0-9a-fA-F]+$/.test(clean.slice(0, STANDARD_METADATA_BYTES * 2))) return null;
  return {
    viewTag: parseInt(clean.slice(0, 2), 16),
    selector: "0x" + clean.slice(2, 10).toLowerCase(),
    token: "0x" + clean.slice(10, 50).toLowerCase(),
    amount: BigInt("0x" + clean.slice(50, 114)),
  };
}

/**
 * Encode 57-byte ERC-5564 scheme-1 metadata, `[viewTag][selector][token][amount]`: the
 * layout of an `eip7702` payout. The selector is `transfer(address,uint256)` for an
 * ERC-20 and {@link ERC5564_NATIVE_SELECTOR} for {@link ERC5564_NATIVE_TOKEN}. Pinned by
 * `@xochi/spec` `conformance/stealth-7702.json` (`metadata`).
 */
export function encodeStandardAnnouncementMetadata(params: {
  viewTag: number;
  token: string;
  amount: bigint;
}): string {
  const { viewTag, token, amount } = params;
  if (!Number.isInteger(viewTag) || viewTag < 0 || viewTag > 255) {
    throw new Error(`viewTag ${viewTag} is not a byte`);
  }
  if (!ethers.isAddress(token)) throw new Error(`token ${token} is not an address`);
  if (typeof amount !== "bigint" || amount < 0n || amount >= 1n << 256n) {
    throw new Error("amount is not a uint256");
  }
  const lower = token.toLowerCase();
  return ethers.hexlify(
    ethers.concat([
      new Uint8Array([viewTag]),
      lower === ERC5564_NATIVE_TOKEN ? ERC5564_NATIVE_SELECTOR : "0xa9059cbb",
      lower,
      ethers.toBeHex(amount, 32),
    ]),
  );
}

/** What a matched payment's metadata says it paid, under its own scheme's layout. */
export interface AnnouncedPayout {
  /** Token contract, lowercase; {@link ERC5564_NATIVE_TOKEN} for native ETH. */
  token: string;
  /** Amount in base units. */
  amount: bigint;
}

/**
 * The token and amount a matched payment's announcement names, read with the layout
 * its {@link StealthAccountScheme} implies. `null` when the metadata is too short for
 * that layout. Absent scheme is `simple_account`.
 */
export function announcedPayout(
  payment: Pick<StealthPayment, "announcement" | "accountScheme">,
): AnnouncedPayout | null {
  const decoded =
    payment.accountScheme === "eip7702"
      ? decodeStandardAnnouncementMetadata(payment.announcement.metadata)
      : decodeAnnouncementMetadata(payment.announcement.metadata);
  return decoded ? { token: decoded.token.toLowerCase(), amount: decoded.amount } : null;
}

/**
 * Receiver side, fast filter: whether the announcement's view tag matches
 * `viewingPriv * ephemeralPub`. A mismatch means the payment is not ours; a match
 * only means it might be. Rows without a valid tag are skipped.
 */
export function checkViewTag(
  announcement: Pick<StealthAnnouncement, "ephemeralPubKey" | "metadata">,
  viewingPrivKey: StealthScalar,
): boolean {
  const viewTag = strip0x(announcement.metadata).slice(0, 2).toLowerCase();
  if (!/^[0-9a-f]{2}$/.test(viewTag)) return false;

  const hash = sharedSecretHash(announcement.ephemeralPubKey, toBytes(viewingPrivKey));
  return hash.slice(2, 4) === viewTag;
}

/**
 * The per-payment stealth spending key and owner EOA for an announcement, via
 * `deriveStealthPrivateKey`. Whether the announcement is actually ours is decided
 * by matching the announced address: this EOA itself for a standard payment, or
 * the counterfactual account it owns for a legacy one (an on-chain read left to
 * the caller).
 *
 * Throws on a private key outside [1, n-1]; `deriveStealthKeys` returns keys in
 * that range.
 */
export function deriveStealthOwner(
  announcement: Pick<StealthAnnouncement, "ephemeralPubKey">,
  spendingPrivKey: StealthScalar,
  viewingPrivKey: StealthScalar,
): StealthDerivation {
  const stealthPrivHex = deriveStealthPrivateKey(
    ethers.hexlify(toBytes(spendingPrivKey)),
    ethers.hexlify(toBytes(viewingPrivKey)),
    announcement.ephemeralPubKey,
  );
  return {
    stealthPrivKey: ethers.getBytes(stealthPrivHex),
    stealthEOA: stealthAddressFromPrivateKey(stealthPrivHex),
  };
}

/**
 * Domain tag of the restealth ephemeral. Part of the key namespace: changing it strands
 * every payment already claimed to a restealth destination. Do not edit it.
 */
export const RESTEALTH_TAG = "xochi-restealth-v1";

/** A claim's private default destination: a fresh stealth address of the receiver's own keys. */
export interface RestealthDestination extends StealthSettlement {
  /** The deterministic ephemeral `r`, 32 bytes hex. Recomputable from the keys; never stored. */
  ephemeralPrivKey: string;
}

/** Canonical viewing or spending scalar: exactly 32 big-endian bytes in [1, n-1]. */
function canonicalScalar(value: StealthScalar, label: string): Uint8Array {
  const bytes = toBytes(value);
  if (bytes.length !== 32) throw new Error(`${label} must be 32 bytes`);
  const k = BigInt(ethers.hexlify(bytes));
  if (k === 0n || k >= secp256k1.CURVE.n) {
    throw new Error(`${label} is not a canonical secp256k1 scalar in [1, n-1]`);
  }
  return bytes;
}

/**
 * The deterministic ephemeral for the restealth destination of the payout at `sourceAddress`
 * (`address(P')`): `keccak256(viewingPriv(32) || address(P')(20) || utf8(RESTEALTH_TAG)) mod n`
 * (`@xochi/spec` SPEC §2.4). The address spelling does not matter. `viewingPrivKey` must be
 * the canonical 32-byte scalar in [1, n-1], as {@link deriveStealthKeys} returns it.
 */
export function restealthEphemeralKey(
  viewingPrivKey: StealthScalar,
  sourceAddress: string,
): string {
  if (!ethers.isAddress(sourceAddress)) throw new Error(`${sourceAddress} is not an address`);
  const viewing = canonicalScalar(viewingPrivKey, "viewing key");
  const r = modOrder(
    ethers.getBytes(
      ethers.keccak256(
        ethers.concat([
          viewing,
          ethers.getAddress(sourceAddress),
          ethers.toUtf8Bytes(RESTEALTH_TAG),
        ]),
      ),
    ),
  );
  if (r === 0n) throw new Error("restealth ephemeral reduces to 0");
  return "0x" + r.toString(16).padStart(64, "0");
}

/**
 * The restealth destination `P''` for claiming the payout at `sourceAddress`: ERC-5564
 * generation to the receiver's OWN meta-address from {@link restealthEphemeralKey}. The
 * receiver finds it again (and its key, via {@link deriveStealthOwner} with
 * `ephemeralPubKey`) from their keys and the claim history alone, with no announcement.
 * Pinned by `@xochi/spec` `conformance/stealth-7702.json` (`restealth`).
 *
 * Fail-closed: `R''` is never announced, so a `P''` the receiver's own keys do not recover
 * is lost for everyone. This refuses unless both public keys are those of the private keys
 * passed, and unless `deriveStealthOwner(R'', spendingKey, viewingKey)` gives back `P''`.
 * Call it before anything signs a transfer to `P''`.
 */
export function restealthDestination(
  keys: Pick<StealthKeys, "spendingKey" | "viewingKey" | "spendingPubKey" | "viewingPubKey">,
  sourceAddress: string,
): RestealthDestination {
  const spending = canonicalScalar(keys.spendingKey, "spending key");
  const viewing = canonicalScalar(keys.viewingKey, "viewing key");
  if (compressedPublicKey(spending).toLowerCase() !== keys.spendingPubKey.toLowerCase()) {
    throw new Error(
      "spendingPubKey is not the spending key's public key; refusing a P'' nobody can recover",
    );
  }
  if (compressedPublicKey(viewing).toLowerCase() !== keys.viewingPubKey.toLowerCase()) {
    throw new Error(
      "viewingPubKey is not the viewing key's public key; refusing a P'' nobody can recover",
    );
  }
  const ephemeralPrivKey = restealthEphemeralKey(viewing, sourceAddress);
  const settlement = computeStealthAddress(
    { spendingPubKey: keys.spendingPubKey, viewingPubKey: keys.viewingPubKey, chainId: 0 },
    ephemeralPrivKey,
  );
  const recovered = deriveStealthOwner(
    { ephemeralPubKey: settlement.ephemeralPubKey },
    spending,
    viewing,
  );
  if (recovered.stealthEOA.toLowerCase() !== settlement.stealthAddress.toLowerCase()) {
    throw new Error("restealth destination does not round-trip to the receiver's keys");
  }
  return { ...settlement, ephemeralPrivKey };
}
