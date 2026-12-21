/**
 * Wire format between the widget and a credential issuer (a provider's test
 * issuer on the testnets): the holder's wallet signs EIP-712 typed data
 * naming the issuer, holder, a single-use nonce and the chain time, under a
 * domain naming the chain and Oracle (`credentialIssuerDomain`); the
 * issuer answers with the holder's issued 0x04 credential (tree index, path
 * and the root it has published).
 *
 * The signature proves the holder controls the address the credential binds
 * to; the attestation circuit binds the credential to that address too, so a
 * credential issued to anyone else cannot be proved from this wallet.
 *
 * Issuer rules (the test issuer, `src/test/credentialIssuer.ts`, follows them):
 * - refuse a request whose `issuer` is not its own origin, whose chain or
 *   Oracle is not its deployment, or whose `issuedAt` is more than
 *   `CREDENTIAL_REQUEST_MAX_AGE_SECONDS` old or
 *   `CREDENTIAL_REQUEST_MAX_SKEW_SECONDS` ahead of chain time;
 * - accept each `nonce` once: remember it at least until its request would be
 *   stale, and refuse it again (409);
 * - answer every refusal with the version-1 refusal body below.
 */

import {
  bytesToHex,
  getAddress,
  hexToBytes,
  keccak256,
  numberToHex,
  stringToHex,
  type Address,
  type Hex,
  type TypedData,
  type TypedDataDefinition,
  type TypedDataDomain,
} from "viem";
import { z } from "zod";

/** A request older than this (chain seconds) is refused by the issuer. */
export const CREDENTIAL_REQUEST_MAX_AGE_SECONDS = 300;
/** A request dated further ahead of the chain than this is refused by the issuer. */
export const CREDENTIAL_REQUEST_MAX_SKEW_SECONDS = 60;

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "expected an address")
  .transform((value) => getAddress(value));
const bytes32 = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/, "expected lowercase bytes32")
  .transform((value) => value as Hex);
const decimal = z.string().regex(/^(0|[1-9][0-9]*)$/, "expected a decimal string");

/** The issuer's identity in a request: the origin (scheme, host, port) of its URL. */
export function issuerOrigin(issuerUrl: string): string {
  return new URL(issuerUrl).origin;
}

const origin = z
  .string()
  .refine((value) => URL.canParse(value) && issuerOrigin(value) === value, "expected an origin");

/**
 * How the holder signed a request. `"eip712"`: typed data under
 * `credentialIssuerDomain` (what this widget sends). Absent: the legacy
 * EIP-191 text (`credentialRequestMessage` and its siblings), which an issuer
 * accepts for one more release so widgets already deployed keep working.
 */
const signatureFormat = z.literal("eip712").optional();

/** The EIP-712 domain name every holder request is signed under. */
export const CREDENTIAL_ISSUER_DOMAIN_NAME = "Xochi Credential Issuer";
export const CREDENTIAL_ISSUER_DOMAIN_VERSION = "1";

/**
 * The domain binds the chain and the Oracle, so a wallet shows both, refuses
 * a request for another chain than the one it is on, and names the Oracle
 * once that contract is verified.
 */
export function credentialIssuerDomain(request: {
  chainId: number;
  oracle: Address;
}): TypedDataDomain & { chainId: number; verifyingContract: Address } {
  return {
    name: CREDENTIAL_ISSUER_DOMAIN_NAME,
    version: CREDENTIAL_ISSUER_DOMAIN_VERSION,
    chainId: request.chainId,
    verifyingContract: getAddress(request.oracle),
  };
}

/**
 * Typed data a holder signs. Each request kind has its own primary type, so a
 * signature for one is never accepted as another.
 */
export type CredentialSignable = TypedDataDefinition<TypedData, string> & {
  domain: ReturnType<typeof credentialIssuerDomain>;
};

export const CREDENTIAL_REQUEST_TYPES = {
  CredentialRequest: [
    { name: "issuer", type: "string" },
    { name: "holder", type: "address" },
    { name: "nonce", type: "bytes32" },
    { name: "issuedAt", type: "uint256" },
  ],
} as const;

export const COMPLIANCE_SIGNALS_REQUEST_TYPES = {
  ComplianceSignalsRequest: [
    { name: "issuer", type: "string" },
    { name: "holder", type: "address" },
    { name: "jurisdictionId", type: "uint8" },
    { name: "nonce", type: "bytes32" },
    { name: "issuedAt", type: "uint256" },
  ],
} as const;

export const WORLD_ID_CREDENTIAL_REQUEST_TYPES = {
  WorldIdCredentialRequest: [
    { name: "issuer", type: "string" },
    { name: "holder", type: "address" },
    { name: "worldIdAction", type: "string" },
    { name: "worldIdNonce", type: "bytes32" },
    { name: "nonce", type: "bytes32" },
    { name: "issuedAt", type: "uint256" },
  ],
} as const;

/** The typed credential request (0x04) the holder signs. */
export function credentialRequestTypedData(request: UnsignedCredentialRequest): CredentialSignable {
  return {
    domain: credentialIssuerDomain(request),
    types: CREDENTIAL_REQUEST_TYPES,
    primaryType: "CredentialRequest",
    message: {
      issuer: request.issuer,
      holder: getAddress(request.holder),
      nonce: request.nonce,
      issuedAt: BigInt(request.issuedAt),
    },
  };
}

export const CredentialRequestSchema = z
  .object({
    issuer: origin,
    chainId: z.number().int().positive(),
    oracle: address,
    holder: address,
    nonce: bytes32,
    issuedAt: z.number().int().positive(),
    signature: z
      .string()
      .regex(/^0x[0-9a-fA-F]+$/, "expected hex")
      .transform((v) => v as Hex),
    format: signatureFormat,
  })
  .strict();

export type CredentialRequest = z.output<typeof CredentialRequestSchema>;
export type UnsignedCredentialRequest = Omit<CredentialRequest, "signature" | "format">;

/** A fresh single-use request nonce (32 random bytes, lowercase hex). */
export function newCredentialRequestNonce(): Hex {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** Legacy (accepted for one release): the EIP-191 credential request message. */
export function credentialRequestMessage(request: UnsignedCredentialRequest): string {
  return [
    "Xochi credential request",
    `Issuer: ${request.issuer}`,
    `Chain: ${String(request.chainId)}`,
    `Oracle: ${getAddress(request.oracle)}`,
    `Holder: ${getAddress(request.holder)}`,
    `Nonce: ${request.nonce}`,
    `Issued at: ${String(request.issuedAt)}`,
  ].join("\n");
}

/** The issuer's answer: an `IssuedCredential` with integers as decimal strings. */
export const IssuedCredentialResponseSchema = z
  .object({
    providerId: decimal,
    submitter: address,
    credentialType: z.number().int().min(1).max(4),
    credentialAttribute: decimal,
    expiryTimestamp: decimal,
    credentialRoot: bytes32,
    merkleIndex: decimal,
    merklePath: z.array(bytes32).length(20),
  })
  .strict();

export type IssuedCredentialResponse = z.output<typeof IssuedCredentialResponseSchema>;

/**
 * Compliance signals (proof type 0x09, `COMPLIANCE_MULTI_SIGNED`): the holder
 * signs a request like the credential request, also naming the jurisdiction;
 * the issuer has each configured provider's signing daemon sign one slot of
 * the same signals for that holder and answers with every slot that signed,
 * at least `thresholdM` (the jurisdiction's floor on M,
 * `MIN_MULTI_PROVIDER_THRESHOLDS`). Fewer is a `PROVIDER_UNAVAILABLE`
 * refusal. The holder proves and submits the bundle itself.
 *
 * The message's first line differs from the credential request's, so a
 * signature for one is never accepted as the other.
 */
export const COMPLIANCE_SIGNALS_PATH = "compliance-signals";

export const ComplianceSignalsRequestSchema = z
  .object({
    issuer: origin,
    chainId: z.number().int().positive(),
    oracle: address,
    holder: address,
    jurisdictionId: z.number().int().min(0).max(4),
    nonce: bytes32,
    issuedAt: z.number().int().positive(),
    signature: z
      .string()
      .regex(/^0x[0-9a-fA-F]+$/, "expected hex")
      .transform((v) => v as Hex),
    format: signatureFormat,
  })
  .strict();

export type ComplianceSignalsRequest = z.output<typeof ComplianceSignalsRequestSchema>;
export type UnsignedComplianceSignalsRequest = Omit<
  ComplianceSignalsRequest,
  "signature" | "format"
>;

/** The typed compliance-signals request (0x09) the holder signs. */
export function complianceSignalsRequestTypedData(
  request: UnsignedComplianceSignalsRequest,
): CredentialSignable {
  return {
    domain: credentialIssuerDomain(request),
    types: COMPLIANCE_SIGNALS_REQUEST_TYPES,
    primaryType: "ComplianceSignalsRequest",
    message: {
      issuer: request.issuer,
      holder: getAddress(request.holder),
      jurisdictionId: request.jurisdictionId,
      nonce: request.nonce,
      issuedAt: BigInt(request.issuedAt),
    },
  };
}

/** Legacy (accepted for one release): the EIP-191 message for compliance signals. */
export function complianceSignalsRequestMessage(request: UnsignedComplianceSignalsRequest): string {
  return [
    "Xochi compliance signals request",
    `Issuer: ${request.issuer}`,
    `Chain: ${String(request.chainId)}`,
    `Oracle: ${getAddress(request.oracle)}`,
    `Holder: ${getAddress(request.holder)}`,
    `Jurisdiction: ${String(request.jurisdictionId)}`,
    `Nonce: ${request.nonce}`,
    `Issued at: ${String(request.issuedAt)}`,
  ].join("\n");
}

const hexBytes = (length: number) =>
  z
    .string()
    .regex(new RegExp(`^0x[0-9a-f]{${String(length * 2)}}$`), `expected ${String(length)} bytes`)
    .transform((value) => value as Hex);

/** One provider's signed slot, as its daemon's `POST /sign-multi` returned it. */
export const SignedSlotSchema = z
  .object({
    providerId: decimal,
    slotIndex: z.number().int().min(0).max(4),
    signals: z.array(z.number().int().min(0).max(100)).length(8),
    weights: z.array(z.number().int().min(0).max(10_000)).length(8),
    pubkeyX: hexBytes(32),
    pubkeyY: hexBytes(32),
    signature: hexBytes(64),
    signerPubkeyHash: bytes32,
  })
  .strict();

export type SignedSlot = z.output<typeof SignedSlotSchema>;

/** The issuer's answer: everything `ProofBundler.complianceMultiSigned` takes. */
export const ComplianceSignalsResponseSchema = z
  .object({
    submitter: address,
    jurisdictionId: z.number().int().min(0).max(4),
    thresholdM: z.number().int().min(1).max(5),
    /** Providers the issuer asked (N). */
    providerCount: z.number().int().min(1).max(5),
    providerSetHash: bytes32,
    configHash: bytes32,
    /** The signed timestamp, chain seconds: the proof's timestamp. */
    timestamp: decimal,
    slots: z.array(SignedSlotSchema).min(1).max(5),
  })
  .strict();

export type ComplianceSignalsResponse = z.output<typeof ComplianceSignalsResponseSchema>;

/**
 * The `credentialAttribute` of every credential the Xochi testnet issuer
 * (`packages/issuer`) hands out: the field element of ASCII "XOCHI_TEST". The
 * attribute is a private circuit input that neither the 0x04 circuit nor the
 * Oracle constrains, so it marks a credential issued without any KYC. The
 * public `credentialType` stays 1: the circuit accepts only types 1 to 4 and
 * ERC-8262 defines no test type, so the on-chain record still reads type 1.
 */
export const TEST_CREDENTIAL_ATTRIBUTE = BigInt(stringToHex("XOCHI_TEST")).toString();

/** True for a credential the Xochi testnet issuer made (no KYC behind it). */
export function isTestCredential(credentialAttribute: bigint | string): boolean {
  return BigInt(credentialAttribute).toString() === TEST_CREDENTIAL_ATTRIBUTE;
}

/**
 * Refusal body, version 1. Every non-200 answer from `POST /credentials` is
 *
 *     { "version": 1, "code": "<CredentialRefusalCode>", "message": "<reason>",
 *       "retryAfterSeconds"?: <int>, "error": "<reason>" }
 *
 * `code` is stable and machine-readable; `message` is a short English reason
 * for logs and support, never shown as the user's copy. `retryAfterSeconds` is
 * set exactly when a `Retry-After` header is (rate limits, a busy queue).
 * `error` repeats `message` for widgets released before version 1, which read
 * only that field. Nothing in a refusal names a client address, holder,
 * nonce, limit value or internal state.
 *
 * A reader must tolerate older and newer bodies: a body without a known
 * `version` and `code` (`{ "error": "..." }` from an older issuer, or a code
 * this widget does not know) is read by its HTTP status
 * (`readCredentialRefusal`).
 */
export const CREDENTIAL_REFUSAL_VERSION = 1;

export const CREDENTIAL_REFUSAL_CODES = [
  /** 400/413: body is not JSON, not a credential request, or too large. */
  "MALFORMED",
  /** 400: the proxy's client-address header is missing (deployment fault). */
  "CLIENT_ADDRESS_MISSING",
  /** 403: the request's `Origin` is not a configured widget origin. */
  "ORIGIN_NOT_ALLOWED",
  /** 403: the request names another issuer origin. */
  "WRONG_ISSUER",
  /** 403: the request names another chain or Oracle. */
  "WRONG_DEPLOYMENT",
  /** 403: `issuedAt` is outside the freshness window of chain time. */
  "REQUEST_EXPIRED",
  /** 403: the signature does not recover to (or validate for) the holder. */
  "BAD_SIGNATURE",
  /** 409: the nonce was used before. */
  "NONCE_REPLAYED",
  /** 429: the client address spent its budget of refused requests. */
  "RATE_LIMITED_REJECTS",
  /** 429: the client address spent its budget of signed requests. */
  "RATE_LIMITED_IP",
  /** 429: the client address spent its budget of new holders per day. */
  "RATE_LIMITED_IP_DAILY_NEW_HOLDER",
  /** 429: the holder spent its budget of signed requests. */
  "RATE_LIMITED_HOLDER",
  /** 429: the issuer spent its global budget of publications. */
  "RATE_LIMITED_GLOBAL",
  /** 503: the issuing queue is full. */
  "ISSUER_BUSY",
  /** 503: the tree is full; new holders are refused until slots are reclaimed. */
  "ISSUER_FULL",
  /** 503: the issuer cannot sign for its provider right now. */
  "UNAVAILABLE",
  /** 503: fewer providers signed the compliance signals than the jurisdiction needs (0x09). */
  "PROVIDER_UNAVAILABLE",
  /** 500: issuing failed (the nonce is spent; a new request may succeed). */
  "INTERNAL",
  /** 404: no such endpoint (a misconfigured issuer URL). */
  "NOT_FOUND",
  // World ID issuer only (`WORLD_ID_REFUSAL_CODES`).
  "WORLD_ID_INVALID",
  "WORLD_ID_EXPIRED",
  "WORLD_ID_ALREADY_USED",
  "WORLD_ID_REQUIRED",
  "WORLD_ID_UNAVAILABLE",
] as const;

export type CredentialRefusalCode = (typeof CREDENTIAL_REFUSAL_CODES)[number];

export interface CredentialRefusalBody {
  version: typeof CREDENTIAL_REFUSAL_VERSION;
  code: CredentialRefusalCode;
  message: string;
  retryAfterSeconds?: number;
  /** `message` again, for readers older than version 1. */
  error: string;
}

/** The body an issuer sends with a refusal (`Retry-After` carries the same seconds). */
export function credentialRefusalBody(
  code: CredentialRefusalCode,
  message: string,
  retryAfterSeconds?: number,
): CredentialRefusalBody {
  return {
    version: CREDENTIAL_REFUSAL_VERSION,
    code,
    message,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    error: message,
  };
}

/** A refusal as the widget reads it, whatever the issuer's version. */
export interface CredentialRefusal {
  status: number;
  /**
   * The issuer's code. From an issuer older than version 1 it is read from
   * the known reason strings, else the status: `RATE_LIMITED` is a 429 whose
   * budget is unknown, `UNKNOWN` anything else the widget cannot place.
   */
  code: CredentialRefusalCode | "RATE_LIMITED" | "UNKNOWN";
  /** The issuer's code verbatim when the widget does not know it (support detail). */
  rawCode: string | null;
  message: string;
  retryAfterSeconds: number | null;
}

const RefusalBodyV1Schema = z.object({
  version: z.literal(CREDENTIAL_REFUSAL_VERSION),
  code: z.string().min(1).max(64),
  message: z.string().max(512).optional(),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
  error: z.string().max(512).optional(),
});

const LegacyRefusalBodySchema = z.object({ error: z.string().max(512) });

/** The reasons issuers sent before version 1 (`{ "error": "<reason>" }`), by meaning. */
const LEGACY_REASONS: Record<string, CredentialRefusalCode> = {
  "body is not JSON": "MALFORMED",
  "malformed credential request": "MALFORMED",
  "request too large": "MALFORMED",
  "missing client address": "CLIENT_ADDRESS_MISSING",
  "origin not allowed": "ORIGIN_NOT_ALLOWED",
  "request is for another issuer": "WRONG_ISSUER",
  "request is for another deployment": "WRONG_DEPLOYMENT",
  "request is stale or from the future": "REQUEST_EXPIRED",
  "signature does not match the holder": "BAD_SIGNATURE",
  "nonce already used": "NONCE_REPLAYED",
  "issuer is busy": "ISSUER_BUSY",
  "issuer is full": "ISSUER_FULL",
  "issuer unavailable": "UNAVAILABLE",
  "issuing failed": "INTERNAL",
  "internal error": "INTERNAL",
  "not found": "NOT_FOUND",
};

/** Failing a known reason, the status of an older refusal still says what kind it was. */
const LEGACY_STATUS_CODES: Record<number, CredentialRefusal["code"]> = {
  400: "MALFORMED",
  404: "NOT_FOUND",
  409: "NONCE_REPLAYED",
  413: "MALFORMED",
  429: "RATE_LIMITED",
  500: "INTERNAL",
  502: "UNAVAILABLE",
  503: "UNAVAILABLE",
  504: "UNAVAILABLE",
};

const isKnownCode = (code: string): code is CredentialRefusalCode =>
  (CREDENTIAL_REFUSAL_CODES as readonly string[]).includes(code);

/** Seconds from a `Retry-After` header (delta-seconds or an HTTP date), or null. */
export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null || value.trim() === "") return null;
  const trimmed = value.trim();
  if (/^[0-9]+$/.test(trimmed)) return Number(trimmed);
  // An HTTP date always names its weekday and month; `Date.parse` alone would read "-3" as a year.
  if (!/^[A-Za-z]{3}, /.test(trimmed)) return null;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - nowMs) / 1_000));
}

/**
 * Read a refusal from an issuer of any version: a version-1 body by its code,
 * an older `{ error }` body (or anything else) by its HTTP status. The retry
 * time comes from `Retry-After`, else from the body.
 */
export function readCredentialRefusal(params: {
  status: number;
  body: unknown;
  retryAfterHeader: string | null;
  nowMs: number;
}): CredentialRefusal {
  const { status, body } = params;
  const header = parseRetryAfter(params.retryAfterHeader, params.nowMs);
  const v1 = RefusalBodyV1Schema.safeParse(body);
  if (v1.success) {
    const { code } = v1.data;
    return {
      status,
      code: isKnownCode(code) ? code : "UNKNOWN",
      rawCode: isKnownCode(code) ? null : code,
      message: v1.data.message ?? v1.data.error ?? "",
      retryAfterSeconds: header ?? v1.data.retryAfterSeconds ?? null,
    };
  }
  const legacy = LegacyRefusalBodySchema.safeParse(body);
  const reason = legacy.success ? legacy.data.error : "";
  return {
    status,
    code:
      (Object.hasOwn(LEGACY_REASONS, reason) ? LEGACY_REASONS[reason] : undefined) ??
      LEGACY_STATUS_CODES[status] ??
      "UNKNOWN",
    rawCode: null,
    message: reason,
    retryAfterSeconds: header,
  };
}

/**
 * World ID (provider 4 on staging). A second issuer instance per chain issues
 * a credential only to a wallet whose holder proved, through World ID 4.0
 * (IDKit 4.x, the `orbLegacy` preset), to be an Orb-verified human, at most
 * one wallet per human and action (`packages/issuer` README "World ID"):
 *
 * 1. `POST /world-id/rp-context` with `{ action }` answers the public portal
 *    values and an `rp_context` the issuer signed (the signing key never
 *    reaches the browser);
 * 2. the widget runs `IDKit.request({ app_id, action, rp_context,
 *    allow_legacy_proofs: true, environment }).preset(orbLegacy({ signal:
 *    holder }))`;
 * 3. `POST /world-id/credentials` is the wallet-signed credential request
 *    plus `idkitResult`, the IDKit result unchanged. The holder's message
 *    starts with its own first line, so it never passes as a 0x04 or 0x09
 *    request (or back), and names the result's action and RP nonce, so it
 *    commits to one IDKit session. The answer is an issued credential.
 *
 * Renewals for a wallet the instance already verified take the plain
 * `POST /credentials`, no World round trip.
 */
export const WORLD_ID_RP_CONTEXT_PATH = "world-id/rp-context";
export const WORLD_ID_CREDENTIALS_PATH = "world-id/credentials";

/**
 * The `credentialAttribute` of every credential the World ID instance issues:
 * the field element of ASCII "XOCHI_WORLD_ORB". Private to the circuit, like
 * the test attribute: on chain the credential still reads type 1.
 */
export const WORLD_ORB_CREDENTIAL_ATTRIBUTE = BigInt(stringToHex("XOCHI_WORLD_ORB")).toString();

/** `POST /world-id/rp-context` body. */
export const RpContextRequestSchema = z.object({ action: z.string().min(1).max(128) }).strict();

const rpNonce = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/, "expected the RP nonce")
  .transform((value) => value as Hex);

/** `POST /world-id/rp-context` answer: the public portal values and a fresh `rp_context`. */
export const RpContextResponseSchema = z.object({
  app_id: z.string().regex(/^app_[0-9A-Za-z_]+$/),
  action: z.string().min(1).max(128),
  environment: z.string().min(1).max(32),
  rp_context: z.object({
    rp_id: z.string().regex(/^rp_[0-9A-Za-z_]+$/),
    nonce: rpNonce,
    created_at: z.number().int().positive(),
    expires_at: z.number().int().positive(),
    signature: z
      .string()
      .regex(/^0x[0-9a-fA-F]+$/, "expected hex")
      .transform((value) => value as Hex),
  }),
});

export type RpContextResponse = z.output<typeof RpContextResponseSchema>;

const fieldHex = z
  .string()
  .regex(/^0x[0-9a-fA-F]{1,64}$/, "expected a hex field element")
  .transform((value) => value as Hex);

/**
 * One World ID 3.0 Orb response (`orbLegacy`). World ID 4.0's `proofOfHuman`
 * responses carry RP-scoped nullifiers, a different space from the legacy
 * app-and-action nullifiers: accepting both would let one human hold two
 * wallets per action, so only one kind is taken.
 */
const OrbResponseSchema = z.looseObject({
  identifier: z.literal("orb"),
  signal_hash: fieldHex,
  proof: z.string().regex(/^0x[0-9a-fA-F]+$/),
  merkle_root: fieldHex,
  nullifier: fieldHex,
});

/** The fields of an IDKit result (`IDKitResultV3`) the issuer reads; others pass through. */
export const IdkitResultSchema = z.looseObject({
  protocol_version: z.literal("3.0"),
  nonce: rpNonce,
  action: z.string().min(1).max(128),
  environment: z.string().min(1).max(32),
  responses: z.array(OrbResponseSchema).length(1),
});

export type IdkitResult = z.output<typeof IdkitResultSchema>;

/**
 * The `signal_hash` World ID binds for a wallet signal: IDKit's
 * `hashSignal(address)`, which hashes `0x`-hex as its bytes, so the 20-byte
 * address gives `keccak256(address) >> 8` whatever its letter case
 * (`request.test.ts` holds it to `@worldcoin/idkit-core/hashing`).
 */
export function walletSignalHash(holder: Address): Hex {
  return numberToHex(BigInt(keccak256(hexToBytes(holder))) >> 8n, { size: 32 });
}

/** `POST /world-id/credentials` body: a credential request plus the IDKit result. */
export const WorldIdCredentialRequestSchema = CredentialRequestSchema.extend({
  idkitResult: z.unknown(),
}).strict();

export type WorldIdCredentialRequest = z.output<typeof WorldIdCredentialRequestSchema>;

/** The typed World ID credential request, naming the IDKit result's action and RP nonce. */
export function worldIdCredentialRequestTypedData(
  request: UnsignedCredentialRequest & { worldIdAction: string; worldIdNonce: Hex },
): CredentialSignable {
  return {
    domain: credentialIssuerDomain(request),
    types: WORLD_ID_CREDENTIAL_REQUEST_TYPES,
    primaryType: "WorldIdCredentialRequest",
    message: {
      issuer: request.issuer,
      holder: getAddress(request.holder),
      worldIdAction: request.worldIdAction,
      worldIdNonce: request.worldIdNonce,
      nonce: request.nonce,
      issuedAt: BigInt(request.issuedAt),
    },
  };
}

/** Legacy (accepted for one release): the EIP-191 World ID request message. */
export function worldIdCredentialRequestMessage(
  request: UnsignedCredentialRequest & { worldIdAction: string; worldIdNonce: Hex },
): string {
  return [
    "Xochi World ID credential request",
    `Issuer: ${request.issuer}`,
    `Chain: ${String(request.chainId)}`,
    `Oracle: ${getAddress(request.oracle)}`,
    `Holder: ${getAddress(request.holder)}`,
    `World ID action: ${request.worldIdAction}`,
    `World ID nonce: ${request.worldIdNonce}`,
    `Nonce: ${request.nonce}`,
    `Issued at: ${String(request.issuedAt)}`,
  ].join("\n");
}

/** Refusal codes only the World ID instance sends (all in `CREDENTIAL_REFUSAL_CODES`). */
export const WORLD_ID_REFUSAL_CODES = [
  /** 403: World refused the proof, or it is for another wallet, action or environment. */
  "WORLD_ID_INVALID",
  /** 403: the RP context is unknown to this issuer, used, or expired; fetch a new one. */
  "WORLD_ID_EXPIRED",
  /** 409: this human already holds a credential for another wallet (same action). */
  "WORLD_ID_ALREADY_USED",
  /** 403: `POST /credentials` renews World ID holders only; verify with World ID first. */
  "WORLD_ID_REQUIRED",
  /** 503: World's verify API did not answer (`Retry-After`). */
  "WORLD_ID_UNAVAILABLE",
] as const satisfies readonly CredentialRefusalCode[];

export type WorldIdRefusalCode = (typeof WORLD_ID_REFUSAL_CODES)[number];
