/**
 * User-visible text of Stealth identity v2. PENDING OWNER APPROVAL: every string here is a
 * proposal (docs/stealth-identity-v2.md "Strings"), shown only while `stealthIdentityV2Live`
 * is on, which no deploy sets. Change wording here and in that list together.
 *
 * None of them suggests sending Public: with Stealth chosen, the way out of a refusal is another
 * passkey or device, never a less private mode.
 */
export const STEALTH_IDENTITY_COPY = Object.freeze({
  /** The account name the OS passkey dialog shows. */
  passkeyUserName: "Xochi Stealth",
  /** `initializeKeys` with no identity on this device: the create flow must run first. */
  setupRequired: "Set up Stealth with a passkey.",
  webauthn_unavailable: "Passkeys aren't available here.",
  prf_unsupported: "This passkey can't hold Stealth keys. Try another.",
  prf_unstable: "Passkey check failed. Try again.",
  cancelled: "Passkey request cancelled.",
  no_identity: "No Stealth key on this device.",
  identity_exists: "This wallet already has a Stealth setup on this device.",
  enrollment_busy: "A Stealth setup is already open for this wallet.",
  enrollment_unavailable: "Stealth setup isn't available in this browser.",
  unlock_failed: "Couldn't unlock with this passkey.",
});
