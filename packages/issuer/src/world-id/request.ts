/**
 * Wire format of the World ID issuer instance (provider 4 on staging): the
 * widget asks for a signed RP context, runs IDKit (`orbLegacy({ signal:
 * holder })`), then posts the IDKit result inside a wallet-signed request.
 *
 * The contract is the widget's (`packages/widget/src/credential/request.ts`,
 * "World ID"), imported, not copied: the paths, the RP context answer, the
 * IDKit result the issuer reads, the holder's message and the refusal codes.
 * The widget reads every `WORLD_ID_*` code by name.
 */

import {
  credentialRefusalBody,
  type CredentialRefusalBody,
  type CredentialRefusalCode,
} from "../../../widget/src/credential/request.ts";

export {
  IdkitResultSchema,
  RpContextRequestSchema,
  WORLD_ID_CREDENTIALS_PATH,
  WORLD_ID_REFUSAL_CODES,
  WORLD_ID_RP_CONTEXT_PATH,
  WORLD_ORB_CREDENTIAL_ATTRIBUTE,
  WorldIdCredentialRequestSchema,
  worldIdCredentialRequestMessage,
  worldIdCredentialRequestTypedData,
  type IdkitResult,
  type WorldIdCredentialRequest,
  type WorldIdRefusalCode,
} from "../../../widget/src/credential/request.ts";

/** `POST /world-id/rp-context` answer: the public portal values and a fresh `rp_context`. */
export type { RpContextResponse } from "../../../widget/src/credential/request.ts";

/** Every code an issuer refusal can carry (the widget's list holds the World ID codes). */
export type IssuerRefusalCode = CredentialRefusalCode;

/** The version-1 refusal body (`credentialRefusalBody`) for any issuer code. */
export function issuerRefusalBody(
  code: IssuerRefusalCode,
  message: string,
  retryAfterSeconds?: number,
): CredentialRefusalBody {
  return credentialRefusalBody(code, message, retryAfterSeconds);
}
