/**
 * Wire format of the World ID issuer instance (provider 4 on staging): the
 * widget asks for a signed RP context, runs IDKit (`orbLegacy({ signal:
 * holder })`), then posts the IDKit result inside a wallet-signed request.
 *
 * The rest of the credential wire format is the widget's
 * (`packages/widget/src/credential/request.ts`: the request fields, the issued
 * credential answer and the version-1 refusal body), imported, not copied.
 * Until the widget's World ID step imports this file, it is the contract for
 * these two endpoints and their refusal codes; README "World ID".
 *
 * - The holder's message starts with its own first line, so a signature for a
 *   plain 0x04 request or a 0x09 request never passes as this one (or back),
 *   and it names the World ID action and RP nonce, so it commits to one IDKit
 *   session.
 * - The IDKit result is forwarded to World's verify API unchanged; only the
 *   fields the issuer checks are read here.
 */

import { getAddress, stringToHex, type Hex } from "viem";
import { z } from "zod";

import {
  CredentialRequestSchema,
  credentialRefusalBody,
  type CredentialRefusalBody,
  type CredentialRefusalCode,
} from "../../../widget/src/credential/request.ts";

export const WORLD_ID_RP_CONTEXT_PATH = "world-id/rp-context";
export const WORLD_ID_CREDENTIALS_PATH = "world-id/credentials";

/**
 * The `credentialAttribute` of every credential the World ID instance issues:
 * the field element of ASCII "XOCHI_WORLD_ORB". Private to the circuit, like
 * the test attribute: on chain the credential still reads type 1 (the circuit
 * takes types 1 to 4 and ERC-8262 has no personhood type).
 */
export const WORLD_ORB_CREDENTIAL_ATTRIBUTE = BigInt(stringToHex("XOCHI_WORLD_ORB")).toString();

/** `POST /world-id/rp-context` body. */
export const RpContextRequestSchema = z.object({ action: z.string().min(1).max(128) }).strict();

/** `POST /world-id/rp-context` answer: the public portal values and a fresh `rp_context`. */
export interface RpContextResponse {
  app_id: string;
  action: string;
  environment: string;
  rp_context: {
    rp_id: string;
    nonce: Hex;
    created_at: number;
    expires_at: number;
    signature: Hex;
  };
}

const fieldHex = z
  .string()
  .regex(/^0x[0-9a-fA-F]{1,64}$/, "expected a hex field element")
  .transform((value) => value as Hex);

/**
 * One World ID 3.0 Orb response (`orbLegacy`). World ID 4.0's `proofOfHuman`
 * responses (`proof_of_human`, issuer schema 1) carry RP-scoped nullifiers, a
 * different space from the legacy app-and-action nullifiers: accepting both
 * would let one human hold two wallets per action, so only one kind is taken.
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
  nonce: z
    .string()
    .regex(/^0x[0-9a-f]{64}$/, "expected the RP nonce")
    .transform((value) => value as Hex),
  action: z.string().min(1).max(128),
  environment: z.string().min(1).max(32),
  responses: z.array(OrbResponseSchema).length(1),
});

export type IdkitResult = z.output<typeof IdkitResultSchema>;

/** `POST /world-id/credentials` body: a credential request plus the IDKit result. */
export const WorldIdCredentialRequestSchema = CredentialRequestSchema.extend({
  idkitResult: z.unknown(),
}).strict();

export type WorldIdCredentialRequest = z.output<typeof WorldIdCredentialRequestSchema>;

/** The EIP-191 message the holder signs, naming the IDKit result's action and RP nonce. */
export function worldIdCredentialRequestMessage(request: {
  issuer: string;
  chainId: number;
  oracle: string;
  holder: string;
  nonce: Hex;
  issuedAt: number;
  worldIdAction: string;
  worldIdNonce: Hex;
}): string {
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

/**
 * Refusal codes only the World ID instance sends, in the version-1 refusal
 * body. A widget that does not know one reads it by status (`rawCode`).
 */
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
] as const;

export type WorldIdRefusalCode = (typeof WORLD_ID_REFUSAL_CODES)[number];

/** Every code an issuer refusal can carry. */
export type IssuerRefusalCode = CredentialRefusalCode | WorldIdRefusalCode;

/** The version-1 refusal body (`credentialRefusalBody`) for any issuer code. */
export function issuerRefusalBody(
  code: IssuerRefusalCode,
  message: string,
  retryAfterSeconds?: number,
): Omit<CredentialRefusalBody, "code"> & { code: IssuerRefusalCode } {
  // Same body, same key order; only the code's type is wider than the widget's list.
  return { ...credentialRefusalBody("INTERNAL", message, retryAfterSeconds), code };
}
