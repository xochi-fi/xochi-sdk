/**
 * Wire format between the widget and a credential issuer (a provider's test
 * issuer on the testnets): the holder's wallet signs a request naming the
 * issuer, chain, Oracle, holder, a single-use nonce and the chain time; the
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
 *   stale, and refuse it again (409).
 */

import { bytesToHex, getAddress, stringToHex, type Hex } from "viem";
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
  })
  .strict();

export type CredentialRequest = z.output<typeof CredentialRequestSchema>;
export type UnsignedCredentialRequest = Omit<CredentialRequest, "signature">;

/** A fresh single-use request nonce (32 random bytes, lowercase hex). */
export function newCredentialRequestNonce(): Hex {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** The EIP-191 message the holder signs. */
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
