/**
 * Wire format between the widget and a credential issuer (a provider's test
 * issuer on the testnets): the holder's wallet signs a request naming the
 * chain, Oracle and holder; the issuer answers with the holder's issued 0x04
 * credential (tree index, path and the root it has published).
 *
 * The signature proves the holder controls the address the credential binds
 * to; the attestation circuit binds the credential to that address too, so a
 * credential issued to anyone else cannot be proved from this wallet.
 */

import { getAddress, type Address, type Hex } from "viem";
import { z } from "zod";

/** A request older than this (or this far in the future) is refused by the issuer. */
export const CREDENTIAL_REQUEST_MAX_AGE_SECONDS = 300;

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "expected an address")
  .transform((value) => getAddress(value));
const bytes32 = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/, "expected lowercase bytes32")
  .transform((value) => value as Hex);
const decimal = z.string().regex(/^(0|[1-9][0-9]*)$/, "expected a decimal string");

export const CredentialRequestSchema = z
  .object({
    chainId: z.number().int().positive(),
    oracle: address,
    holder: address,
    issuedAt: z.number().int().positive(),
    signature: z
      .string()
      .regex(/^0x[0-9a-fA-F]+$/, "expected hex")
      .transform((v) => v as Hex),
  })
  .strict();

export type CredentialRequest = z.output<typeof CredentialRequestSchema>;

/** The EIP-191 message the holder signs. */
export function credentialRequestMessage(request: {
  chainId: number;
  oracle: Address;
  holder: Address;
  issuedAt: number;
}): string {
  return [
    "Xochi credential request",
    `Chain: ${String(request.chainId)}`,
    `Oracle: ${getAddress(request.oracle)}`,
    `Holder: ${getAddress(request.holder)}`,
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
