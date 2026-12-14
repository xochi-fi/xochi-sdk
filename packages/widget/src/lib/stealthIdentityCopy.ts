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
  recovery_mismatch: "This backup belongs to a different Stealth identity.",
  recovery_failed: "Code or backup doesn't match.",
  unlock_failed: "Couldn't unlock with this passkey.",
});

/** Proposed recovery and enrollment controls. Review before enabling the widget flag. */
export const STEALTH_IDENTITY_ACTION_COPY = Object.freeze({
  setup: "Protect Stealth with a passkey",
  restore: "Restore from backup",
  historical: "Unlock an older Stealth identity",
  unlockPasskey: "Unlock Stealth with your passkey",
  history: "Scan older blocks",
  fromBlock: "First block",
  toBlock: "Last block",
  historicalReady: "Older Stealth identity unlocked. Scan for payments.",
  publicationPending: "Wallet lookup changes are pending for this Stealth identity.",
  readOnly: "This Stealth identity is available for scans and claims.",
  unavailable: "Passkey setup is unavailable here. Open Stealth on the trusted Xochi site.",
  backup: "Save your backup and recovery code",
  saveInstructions: "Keep both to restore Stealth if you lose this passkey.",
  download: "Download backup",
  savedFile: "Select your saved backup",
  savedCode: "Re-enter your saved recovery code",
  saved: "I saved both",
  backupFile: "Backup file",
  code: "Recovery code",
  identity: "Compare this Stealth address with your saved address before continuing.",
  confirmIdentity: "Restore this Stealth identity",
  invalidFile: "Choose a valid Stealth backup file.",
  cancel: "Cancel",
});
