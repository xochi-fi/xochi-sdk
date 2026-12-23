# Stealth identity v2: create and migrate

Status: **design, behind `stealthIdentityV2Live` (off by default)**. The strings below await
owner approval; no deploy sets the flag until they are approved and the open items are closed.

## Why

A v1 identity is a pure function of one wallet signature over a fixed public message
(`@xochi/signer` `deriveStealthKeys`, `STEALTH_DERIVE_MESSAGE`). Any site that gets that message
signed holds the spending and viewing keys for every past and future payment, and the keys can
never be rotated. Wallets sign deterministically, so whoever can recover the wallet's key can
also re-create the signature.

A v2 identity is a random 32-byte master secret (`generateStealthMasterSecret`). It derives the
same kind of scheme 1 keys every existing path uses, plus the ERC-8441 ML-KEM keys for the later
post-quantum scheme (`deriveStealthIdentityV2`). No wallet signature is involved.

## Where the secret lives

| Copy          | Sealed under                                      | Where                                                                                  | Opens with  |
| ------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------- |
| Device record | the passkey's PRF output                          | `localStorage` `xochi:stealth-identity:v2:<wallet>` (credential id + `xss1.` envelope) | the passkey |
| Backup file   | the passkey and the recovery code (two envelopes) | wherever the user saves it                                                             | either      |
| Recovery code | (it is a key)                                     | shown once, written down by the user                                                   | n/a         |

The device record is keyed by wallet, like the v1 meta-address cache, so two wallets on one
device never share an identity (one meta-address sent with two wallets would let the quote path
link them). Nothing in it opens without the passkey. The recovery code is never stored.

Format, refusals and the recovery-code encoding: `@xochi/signer` `stealth-seed-store.ts`.
Derivation and vectors: `stealth-identity.ts`, `@xochi/spec` `conformance/stealth-identity.json`.

## Unlock and rollback

While v2 is off, a wallet with no device record uses the existing legacy setup. An existing v2
record always unlocks with its passkey. Rollback preserves v2 scan and claim access, hides its
receiving address, and prevents registry writes. Backup restore during rollback, including on a fresh device, requires the separate default-off
`stealthIdentityRecoveryLive` setting and copy approval. A storage exception leaves occupancy unknown
and blocks ordinary setup and legacy publication. Claims can still deliberately unlock the old identity. Restored records stay read-only for publication regardless of the flag.
An unlock failure never falls back to a wallet signature.

## Historical payments

Claims has an explicit older-identity action. It uses the original wallet signature, even on a
fresh device without a registry entry or local cache. This action never changes the receive
identity or writes a v1 meta-address to the cache. Use the original signing wallet. If that
wallet produces a different signature today, recover the original signature through the
[standalone claim tool](../../../docs/guides/claim-without-xochi.md).

With both identities unlocked, scan each announcement page against both identities. Each
payment is bound to the identity that found it, including its private claim destination.
A disconnect, connector change, lock, or session change revokes scanned payment authority.
Unlock the passkey and the older identity before rescanning both. Signatures, recovery codes,
plaintext secrets and spend keys are never put in browser storage.

Regular scans use the trusted chains and include pending announcements as arriving. Malformed or
duplicate rows, invalid counts, and saturated or truncated ranges mark the scan incomplete.
Old index replies can omit the pending bit in the legacy path. Wallets with a v2 record require
explicit finality for indexed rows. Verify that production index contract before activation. Pending
payments remain unclaimable until the existing finality path confirms them. A saturated or
unavailable index is incomplete. For older payments, select a range of at most 2,000 finalized
blocks on the connected supported chain. This path reads scheme 1 events directly from the
canonical ERC-5564 announcer and accepts off-registry payments without an ERC-6538 lookup.
Use smaller ranges if the RPC rejects a query or the log cap is hit. Explicit range results
remain available in the active scan session. This is a bounded recovery path, so it requires a
block-range hint and can be repeated. Payments without announcements cannot be found by a
registry or event scan. Local sponsorship eligibility is distinct from discovery. Standard payouts remain discoverable
without a pinned delegate. The standalone CLI guide is shown for unsupported local paths or
when the sponsored prepare endpoint cannot find the settlement. Retryable service errors and
in-flight operations retain their existing handling. Verify chain-by-chain sponsorship on
legacy factory and EIP-7702 flows, including older and off-registry payments.

## Enrollment and backup recovery

The enrollment Web Lock covers the wallet's storage key throughout the operation. Existing
records are preserved. A fresh setup obtains two matching PRF results, then wraps a fresh
master under the passkey and a recovery code. Before the device record is written, save the
downloaded backup file and the recovery code separately. The acknowledgement checks the exact
saved file and the full re-entered code. It establishes possession during setup. Long-term
backup retention depends on the user.

Recovery opens the supplied backup locally, presents its complete public meta-address for
comparison with a saved address, then rewraps the same master under a new passkey and a new
recovery code. An occupied record can be replaced only by a backup of that same identity.
A different or unrecognized record is preserved. The old backup and code can still recover
the seed. Saving the new backup does not revoke the previous passkey or any copies of the old
backup. Losing control of a key requires an explicit identity rotation, not rewrapping alone.

After acknowledgement, the passkey must open the new envelope before the single record write.
A cancellation, disconnect, failed final check or failed write leaves the old record and any
existing publication intact. An interrupted attempt can leave an unused credential in the
authenticator or a saved backup for an unpublished identity. The same saved artifacts may
be used in a later restore. The lock coordinates tabs in the same storage scope. It cannot
choose the active identity across browsers, origins or devices.

## Publication and transition

V2 enrollment and restore never register or clear an ERC-6538 entry. V2 sharing, v2 registry writes
and replacement of an existing registry entry are disabled in this preparation. A v1 cache is
only eligible in the legacy mode with confirmed-empty v2 storage. Receive requires unlocked legacy keys and rechecks their derived address and local occupancy
immediately before first-time legacy submission. A locked public cache cannot authorize publication. Restoring an identity does not
prove that it was the previously shared identity for the connected wallet.

The following cross-device authority protocol is unimplemented. A local record and a fresh
registry read cannot select the active identity across devices. The current registry call has
no compare-and-set condition, so neither the local storage lock nor a preflight resolves
concurrent writes from other devices. Add a reviewed contract condition or authoritative
reconciliation model before enabling v2 publication or replacement.

Before enabling a cross-device transition:

1. Inventory the wallet's supported-chain registry entries, prior registrations and known
   off-registry addresses. Treat inaccessible RPCs as unknown and let the user provide
   independent address or block-range hints. An empty registry does not establish a fresh wallet.
2. Restore the already published v2 identity on additional devices. Compare its public address
   with the previously shared address or a confirmed registration. Keep the v1 signature
   recovery path, original backups, and historical range hints available on every device.
3. Before any new publication, explicitly review the chain, scheme, registrant, expected
   current registry value, old address and proposed address. Recheck the entry immediately
   before submission. With an unknown or mismatched entry stop and show the actual state.
4. Save the pending transaction hash and both public identity references. After interruption or
   a disconnect, reconcile with a finalized receipt and a fresh registry read before showing
   success or allowing retry. Keep scanning both identities through the transition and
   afterward, since old addresses may still receive funds from in-flight or off-registry sends.

Target browser testing, production RP and CSP verification, owner approval of the proposed
strings, and independent review of index and sponsored claim coverage remain required before
activation. Confirm no experimental pre-separation scheme 3 identity was published before
freezing labels. The ERC-8499 phrase profile is separate from this work.

## Browser and deployment checks

Enrollment and rewrapping preflight at the action boundary requires the exact candidate
`https://xochi.fi` top-level origin, WebCrypto,
WebAuthn create and get, and Web Locks. A permissions policy that denies either ceremony blocks
setup. Only the ceremony proves the selected authenticator produces a stable PRF.
The trusted surface uses the stricter top-level CSP from
[PASSKEY-RECIPIENT §6](../../spec/PASSKEY-RECIPIENT.md). A host delegating WebAuthn permissions
to a frame is insufficient to adopt that frame as the trusted enrollment surface. An iframe
cannot be used for enrollment or rewrapping in this preparation.

Synthetic coverage checks absent APIs, RP mismatch and feature-policy denial. The Chromium
fixture uses an isolated virtual CTAP2 authenticator to exercise PRF, same-origin locks,
denied frame embedding, and CSP blocking inline script. Production headers and the full RP
subdomain inventory still need deployment-side review. Verify Safari on macOS and iOS, Firefox,
Chromium desktop and Android, and supported embedded browsers against the actual platform
authenticator and storage behavior before rollout.

## Strings (pending approval)

Implemented draft messages live in `src/lib/stealthIdentityCopy.ts`. Preparation and recovery
settings are independent. Existing-record access, unknown-occupancy refusals and legacy
publication restrictions can appear during rollback.

| Key                      | Text                                                    | Where                            |
| ------------------------ | ------------------------------------------------------- | -------------------------------- |
| `passkeyUserName`        | Xochi Stealth                                           | OS passkey dialog (account name) |
| `setupRequired`          | Set up Stealth with a passkey.                          | setup error, `create-v2` path    |
| `webauthn_unavailable`   | Passkeys aren't available here.                         | create or unlock error           |
| `prf_unsupported`        | This passkey can't hold Stealth keys. Try another.      | create or unlock error           |
| `prf_unstable`           | Passkey check failed. Try again.                        | create error                     |
| `cancelled`              | Passkey request cancelled.                              | create or unlock error           |
| `no_identity`            | No Stealth key on this device.                          | unlock error                     |
| `identity_exists`        | This wallet already has a Stealth setup on this device. | create error                     |
| `enrollment_busy`        | A Stealth setup is already open for this wallet.        | create error                     |
| `enrollment_unavailable` | Stealth setup isn't available in this browser.          | create error                     |
| `unlock_failed`          | Couldn't unlock with this passkey.                      | unlock error                     |

Draft screen copy for review. Several controls already use these strings:

| Screen         | Text                                                    |
| -------------- | ------------------------------------------------------- |
| A title        | Protect Stealth with a passkey                          |
| A body         | Your passkey unlocks Stealth on this device.            |
| A button       | Create passkey                                          |
| B title        | Save your backup and recovery code                      |
| B body         | Keep both to restore Stealth if you lose this passkey.  |
| B buttons      | Copy code / Download backup                             |
| B confirm      | I saved both                                            |
| Unlock link    | Use recovery code                                       |
| C title        | Restore Stealth                                         |
| C fields       | Backup file / Recovery code                             |
| C button       | Restore                                                 |
| C check        | Is this your saved address? Restore only if it matches. |
| C error        | Code or backup doesn't match.                           |
| Migrate banner | Move Stealth to a passkey                               |
| Migrate body   | Old payments stay claimable. New ones use the passkey.  |
| Migrate button | Move now                                                |

The independently reviewed `STEALTH_SIGNER_UNSUPPORTED` copy update changes the live
refusal to “Stealth needs a standard wallet. Smart wallets can't hold stealth keys yet.”

Proposed control labels and recovery refusals are centralized in
`src/lib/stealthIdentityCopy.ts`. Review the older-identity action, passkey unlock, read-only
and publication status, historical range labels, trusted-origin refusal, saved-file and code
prompts, and wrong-identity refusal alongside the screen copy above.

Additional proposed strings include the original signature warning in Claims, separate backup
and identity confirmation cancellation messages, the storage-unavailable refusal, the disabled
wallet lookup notice, and the standalone claim CLI fallback. These are stored with their UI
labels in `src/lib/stealthIdentityCopy.ts`.
