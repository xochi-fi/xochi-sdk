/**
 * How the World ID row reads an issuer refusal, apart from React so the
 * issuer's end-to-end suite can hold it to the real issuer's answers.
 *
 * One human, one wallet is the issuer's own nullifier check (`409
 * WORLD_ID_ALREADY_USED`): World's v4 verify API answers a repeat nullifier
 * with success, so World never refuses a repeat itself.
 */

import type { CredentialRefusal } from "./request.js";

/** The one wording for a World ID that already verified a wallet, on every path. */
export const WORLD_ID_USED_LINE = "This World ID already verified a wallet here.";

/**
 * `used`: no retry from this wallet; `unavailable`: World did not answer,
 * retry later; `failed`: anything else, worded per code.
 */
export type WorldIdRefusalKind = "used" | "unavailable" | "failed";

export function worldIdRefusalKind(refusal: CredentialRefusal): WorldIdRefusalKind {
  switch (refusal.code) {
    case "WORLD_ID_ALREADY_USED":
      return "used";
    case "WORLD_ID_UNAVAILABLE":
      return "unavailable";
    default:
      return "failed";
  }
}
