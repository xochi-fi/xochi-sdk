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

## Which path a setup takes

`stealthSetupPath` (`src/lib/stealthIdentity.ts`), read by `useStealth.initializeKeys`:

| Flag | v2 record for this wallet | v1 meta-address cached | Path                                                                                              |
| ---- | ------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------- |
| off  | any                       | any                    | `legacy-signature`: today's flow, unchanged                                                       |
| on   | yes                       | any                    | `unlock-v2`: one passkey prompt, no wallet signature                                              |
| on   | no                        | yes                    | `legacy-for-existing`: the v1 signature, only to reach existing payments                          |
| on   | no                        | no                     | `create-v2`: no signature prompt; `identitySetupRequired` is set and the UI runs `createIdentity` |

## Create (new user)

1. The user picks Stealth (send, receive, or Claims). `initializeKeys` returns false with
   `identitySetupRequired`.
2. Screen A, “Protect Stealth with a passkey.” `createIdentity(confirmBackupSaved)` registers a
   passkey (RP `xochi.fi`, user `Xochi Stealth`), verifies consistent PRF results from two
   ceremonies and seals the master under the passkey and under a recovery code. Its callback
   receives the backup JSON and recovery code before any device record is written.
3. Screen B shows the recovery code and downloads the backup. The callback confirms only after
   the user acknowledges saving **both**. A cancelled handoff or a stale wallet leaves no new
   device record. The callback receives an abort signal so it can dismiss the handoff on wallet
   changes.
4. After acknowledgement the passkey must open the prepared envelope. Then enrollment writes
   the record and unlocks its keys. An exclusive Web Lock serializes enrollment by wallet within
   the storage origin. Existing records, including unrecognized records, are preserved. A
   browser without Web Locks refuses enrollment. Web Locks do not coordinate across origins,
   browser profiles or devices. The UI still needs to implement the callback and acknowledge
   saved files and codes. The recovery code is never written to browser storage.

## Unlock (returning user)

`initializeKeys` runs one passkey prompt. A failure shows its string and offers "Use recovery
code" (Recover).

## Recover (lost passkey, new device)

Screen C: paste or upload the backup, type the recovery code. `restoreStealthIdentity` returns the
keys. The flow then offers to protect the identity with a new passkey on this device (a new
device record, sealing the same master secret). **Not built yet**: the hook has no `recover`
action; the library function exists and is tested.

## Migrate (v1 user)

Initial enrollment refuses a wallet with a cached v1 identity. The wallet can still unlock the
v1 signature keys to claim existing payments. The move to v2 needs a separate transition flow.

**Open before the flag can turn on**

- **Historical scanning and claims.** The scanner takes one key set (`getKeys`). Discover v1
  identities even on a fresh device and retain v1 and v2 scanning and claim access, including
  in-flight and off-registry payments. Choose any restealth destination explicitly.
- **Restore.** Wire backup and recovery-code entry, public identity confirmation, and rewrapping
  to a new passkey. Provide the initial setup screens and a saved-backup acknowledgement.
- **Rollback.** Turning the flag off currently takes the legacy signature path even if a v2
  record exists. Provide a v2 read, scan and claim path when new enrollment or publication is
  disabled.
- **Identity transition.** Define when to publish or supersede ERC-6538 registrations, how to
  keep historical sources available during interrupted transitions, and how to identify
  existing records across devices. The experimental scheme 3 labels changed after the
  original local draft. Confirm no one published identities from that derivation before
  freezing the new labels. Widget and CLI v2 backup reads derive scheme 1 keys.
- **Platform and copy.** Verify RP ID, embed permissions, Web Locks and authenticators on target
  browsers. Apply the passkey host and CSP gate from `PASSKEY-RECIPIENT.md` §6 and obtain
  owner approval for the proposed v2 strings.

## Strings (pending approval)

Wired now, in `src/lib/stealthIdentityCopy.ts`, shown only with the flag on:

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

Proposed for the screens not built yet:

| Screen         | Text                                                   |
| -------------- | ------------------------------------------------------ |
| A title        | Protect Stealth with a passkey                         |
| A body         | Your passkey unlocks Stealth on this device.           |
| A button       | Create passkey                                         |
| B title        | Save your backup and recovery code                     |
| B body         | Keep both to restore Stealth if you lose this passkey. |
| B buttons      | Copy code / Download backup                            |
| B confirm      | I saved both                                           |
| Unlock link    | Use recovery code                                      |
| C title        | Restore Stealth                                        |
| C fields       | Backup file / Recovery code                            |
| C button       | Restore                                                |
| C error        | Code or backup doesn't match.                          |
| Migrate banner | Move Stealth to a passkey                              |
| Migrate body   | Old payments stay claimable. New ones use the passkey. |
| Migrate button | Move now                                               |

The independently reviewed `STEALTH_SIGNER_UNSUPPORTED` copy update changes the live
refusal to “Stealth needs a standard wallet. Smart wallets can't hold stealth keys yet.”
