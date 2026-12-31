# Changelog

All notable changes to `@xochi/signer` are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.19.0] - 2026-12-31

Breaking: `assertIntentMatchesRequest` and `assertEscrowQuoteMatchesRequest` check the signing domain; see Migration.

### Migration

- `assertIntentMatchesRequest(params, quote)` and `assertEscrowQuoteMatchesRequest` now throw on a quote without `eip712.domain.chainId`. Pass the whole served `eip712`, not only its `message`. Breaks: a caller that passes `{ eip712: { message } }`, and a test fixture whose domain is missing or names another chain than `fromChainId`.

### Added

- `CapabilityRoute.maxOrderUsd`: a route row's own `max_order_usd` (SPEC §3.8), when it states a positive number.

### Changed

- **Breaking:** `assertIntentMatchesRequest`, and `assertEscrowQuoteMatchesRequest` through it, refuse a quote whose XochiIntent `domain.chainId` is not the signed `fromChainId` (SPEC §2.2), or that carries no domain or a domain without a chain (see Migration). The pull's domain was already held to it.

## [0.18.0] - 2026-12-24

### Added

- Announced stealth claims (Riddler item 633, unreleased venue branch): `verifyAnnouncedClaimUserOp` and `verifyAnnouncedEip7702ClaimUserOp` (`AnnouncedClaimParams`: the client's `RecipientAnnouncement`, its ephemeral key R and view tag, and the full-balance inputs or null), and `ClaimExpectation.recipientAnnouncement` on `assertPreparedClaimMatchesRequest`. The claim must be `executeBatch` of exactly the payout to the recipient followed by `announce(1, recipient, R, metadata)` on the pinned `ERC5564_ANNOUNCER`, the metadata rebuilt from the view tag and the decoded token and amount. Without an announcement a batch is refused as before, and the existing verifiers still take no optional input.

## [0.17.0] - 2026-12-21

### Added

- Full-balance stealth claims (Riddler item 535, draft wire): `verifyFullBalanceClaimUserOp` and `verifyFullBalanceEip7702ClaimUserOp`, and `ClaimExpectation.fullBalance` on `assertPreparedClaimMatchesRequest`. The payout must equal the live balance the client read (`balanceOf`, or `eth_getBalance` for native), be at least the announced amount, and match the served `payoutAmount`; on every path a native-ETH payment (announcement token `0xeeee...eeee`) is the native payout `execute(recipient, amount, "")`, which the SDK previously refused. `PreparedClaim.payoutAmount`: when served on any path, it must equal the decoded amount.
- Full stealth sweep (Riddler item 535, draft wire): `ClaimAction` gains `"sweep"` (the v2 challenge `xochi-claim-prepare-v2:{chain_id}:{counterfactual}:sweep:{recipient}:{issued_at}`), `signClaimSweepProof` (refuses a zero, self or malformed recipient), and `verifySweepUserOp`, which binds a served `executeBatch` to the proof-bound recipient, to `sweep.calls` index by index in `executeBatch` order (at most `MAX_SWEEP_CALLS`, 10, entries; native ETH is `0xeeee...eeee`, a `Call{recipient, amount, 0x}`) and to the client's live balances, with no initCode and a paymaster, returning a stable `SweepRefusalCode`. Tested against `@xochi/spec` `conformance/claim-sweep.json`.
- `decodeExecuteBatch`, `decodeNativeTransferExecute`, `decodeErc20TransferData` and `SIMPLE_ACCOUNT_EXECUTE_BATCH_SELECTOR` (`erc4337.ts`); `SWEEP_NATIVE_TOKEN`, `MAX_SWEEP_CALLS`. The sweep proof matches Riddler's `sweep_binds_action_v2` vector byte for byte.

## [0.16.0] - 2026-12-20

Breaking: `LongTailSigningContext` and fail-closed Permit2 signing; see Migration.

### Migration

- `signPullAuthorization(pull, key)` on a Permit2 pull (`PermitWitnessTransferFrom`) now throws. Pass `{ longTail }` for a firm long-tail quote or `{ permit2Spenders }` (the spender you accept, from your reviewed config, e.g. your `expectedPullRecipients` `permit2` entry for the origin chain). ERC-3009 pulls are unchanged. Never list a long-tail seller in `permit2Spenders`: that signs a long-tail pull without the orderId and proceeds-floor checks; long-tail pulls sign only with `longTail`. Breaks: any caller signing a Permit2 pull with no options, e.g. Riddler's taker harness (`packages/e2e-signer`), Riddler's `scripts/canton/canary_order.mjs` and integrations following the README example before this release. No in-tree caller signs a pull this way (`@xochi/client` hands the pull to the wallet as a `signTypedData` effect).
- `signPermit2` (the `quote.gasless.orderId` path) now throws unless `config.VALIDATE_SOLVER_ADDRESS` is `true` and `config.TEST_SOLVER_WALLET` names the spender you accept. Breaks: `@xochi/reference` `signOnly("permit2", ...)` with an unpinned config (its fixtures and `@xochi/spec`'s generator now pin `CANONICAL.SOLVER`) and Riddler's taker harness.
- `LongTailQuoteOptions` (and so `LongTailSigningContext`) requires `tokenRegistry`. Breaks: every `assertLongTailFirmQuote` and `longTail` caller; `@xochi/client` passes its registry.
- `assertAtomicSaleOrderId(quote, seller)` no longer takes a third argument.

### Added

- `assertLongTailFirmQuote` (`long-tail.ts`; SPEC 0.19 §2.3, xochi-sdk item 523): every client check of a firm long-tail quote, each refusal message leading with its spec reason. It runs the SPEC 0.18 terms (`assertLongTailQuoteTerms`: `execution_order_unknown`, `payment_method_mismatch`, `min_proceeds_invalid`, `pull_amount_mismatch`, `pull_deadline_before_expiry`, `pull_deadline_too_far` against the caller's cap, default 600 s, and `pull_nonce_reused` against the caller's map of signed pulls, refused only until that pull's Permit2 deadline passes, so a nonce the venue reissues after a pull that never landed is accepted; `signedPullRecord` gives the key and deadline to record), the seller binding, a caller-held proceeds-token allowlist of `{ address, decimals }` (`proceeds_token_unlisted`, under either execution order; served `decimals` other than the listed token's are `min_proceeds_invalid`), and on `atomic_sale` `assertAtomicSaleOrderId`, which recomputes the Permit2 witness `orderId` (`computeAtomicSaleOrderId`, Riddler's `AtomicSeller.orderIdOf`) from the signed intent, the seller pin and `min_sale_proceeds` (`order_id_mismatch`, `atomic_sale_terms_invalid`). Tested against Riddler's Solidity-authored vectors (vendored with PROVENANCE) and `@xochi/spec` `atomic-sale-order-id.json`.
- `assertLongTailPermit2Seller` takes an optional `now`.
- `assertProceedsCoverPayout` (SPEC 0.19 §2.3 proceeds floor), run last by `assertLongTailFirmQuote` under either execution order: the proceeds token's symbol in the caller's `tokenRegistry` on the origin chain must be the signed `toToken`'s on the destination (`proceeds_symbol_mismatch`; an unregistered token or no registry refuses), and `min_sale_proceeds.amount` rescaled to the destination's decimals, rounded down, must be at least the signed `toAmount` (`proceeds_below_payout`). `VerifiedLongTailQuote.proceedsFloor` carries the symbol, G, its decimals and the rescaled floor for display.
- `SignPullAuthorizationOptions.permit2Spenders`: an explicit Permit2 spender pin for `signPullAuthorization`.

### Changed

- **Breaking:** `signPullAuthorization` refuses a Permit2 pull without `longTail` or `permit2Spenders`, and `signPermit2` refuses `gasless.orderId` without the `VALIDATE_SOLVER_ADDRESS` / `TEST_SOLVER_WALLET` spender pin (see Migration). Before, both signed a served spender unchecked.
- **Breaking:** `LongTailSigningContext` (the `longTail` option of `signXochiIntent` and `signPullAuthorization`) extends `LongTailQuoteOptions`: it now requires `proceedsTokens` and `tokenRegistry` beside `sellerPins`, and the signers run `assertLongTailFirmQuote` over the whole served quote (`execution_order`, `min_sale_proceeds`, `payment_method`, `intent_id` included), not the seller binding alone.

## [0.15.0] - 2026-12-14

### Added

- Stealth identity v2 (`stealth-identity.ts`): stealth keys from a random 32-byte master secret (`generateStealthMasterSecret`), never from a wallet signature. `deriveStealthIdentityV2` derives the ERC-8441 128-byte keygen seed by HKDF-SHA-256 under Xochi's own labels (ERC-8441 fixes only the seed), then returns the scheme 1 keys every existing path takes and the ERC-8441 scheme 3 keys (ML-KEM encapsulation key, `(d, z)`, tracking key, meta-address) with independent labels by scheme. `deriveStealthScheme1Keys` preserves the scheme 1 keys of existing v2 backups. `erc8441Keygen` is ERC-8441 §2.1 keygen with its refusals. The ML-KEM parameter set is one constant, `STEALTH_V2_ML_KEM` (ML-KEM-768 at `ERC8441_REVISION`); ML-KEM-1024 is supported from the same seed. Tested against NIST ACVP FIPS 203 keyGen cases, ERC-8441's keygen vectors and `@xochi/spec` `stealth-identity.json`. No scheme 3 sender or scanner yet.
- Stealth seed store (`stealth-seed-store.ts`): `sealStealthSeed` / `openStealthSeed` wrap the master secret under a passkey PRF output or a recovery code (HKDF-SHA-256, AES-256-GCM on WebCrypto) in a 110-byte versioned envelope (`xss1.`); `generateStealthRecoveryCode` / `parseStealthRecoveryCode` (256-bit, checksummed Crockford base32); `exportStealthSeedBackup`, `parseStealthSeedBackup` and `restoreStealthSeed` for the `xochi.stealth.seed-backup.v1` backup document and recovery without the passkey.
- Dependency: `@noble/post-quantum` 0.7.1, pinned exactly (ML-KEM). ESM-only: the CommonJS build needs Node 22.12 or later (`require(esm)`).

### Changed

- `deriveStealthKeys` and `STEALTH_DERIVE_MESSAGE` are documented as legacy (identity v1), read-only for scanning and claiming existing payments. Behavior and bytes are unchanged.

## [0.14.0] - 2026-12-14

### Added

- StealthSweeper claim signing (`stealth-sweep.ts`; SPEC §2.7, §3.9; Riddler item 417). `computeSweepNonce`, `buildSweep3009TypedData` and `signSweep3009` for the ERC-3009 path, whose nonce binds the chain, sweeper, recipient, `maxFee`, hook, `hookData` and relayer; `buildSweepTermsTypedData`, `buildSweepPermitTypedData` and `signSweepPermit` for the EIP-2612 path; `encodeAnnounceHookData` / `decodeAnnounceHookData`; `assertSweepTerms`, the pre-sign policy the signers run; and the `POST /xochi/claim/sweep` request bodies. The signers refuse any sweeper outside `TRUSTED_STEALTH_SWEEPERS` (per chain, build-time, **empty**: nothing is deployed, so every call refuses until a reviewed PR adds a deployment), sign only the recipient, fee and hook the UI showed (recomputing the nonce or digest from them), cap `maxFee` at the caller's `maxFeeCap` and `MAX_SWEEP_FEE_BPS` (500 bps, 5%), and hold `validBefore` / `deadline` within `MAX_SWEEP_VALIDITY_SECONDS` (1800 s). Tested against `@xochi/spec` `sweep/*.json`. The venue's relayer is off by default.

## [0.13.0] - 2026-12-14

### Added

- `encodeStandardAnnouncementMetadata`: the 57-byte ERC-5564 scheme-1 metadata of an `eip7702` payout.
- `restealthEphemeralKey`, `restealthDestination` and `RESTEALTH_TAG`: a claim's private default destination `P''`, a fresh stealth address of the receiver's own keys from `r = keccak256(viewingPriv || address(P') || "xochi-restealth-v1") mod n`. Recoverable from the keys alone; the tag is permanent. `restealthDestination` takes the spending and viewing keys and refuses unless both public keys are theirs and the receiver's keys recover `P''`, so a mismatched meta-address cannot strand funds. The viewing key must be the canonical 32-byte scalar in [1, n-1].
- `computeEip7702AuthorizationHash` and `signEip7702Authorization` refuse a nonce of 2^64 or more (invalid under EIP-7702).
- The stealth key derivation, metadata, matching, restealth, EIP-7702 authorization (8453, 42161, 84532, 1) and 7702 userOpHash helpers are tested against `@xochi/spec` `stealth.json`, `stealth-7702.json` and `userop-eip7702.json`.

## [0.12.0] - 2026-12-13

### Added

- `CapabilityRoute.exactOutput`, optional: the Xochi Worker's per-route `exact_output` flag, `true` only for a literal `true` (item 404). `parseCapabilities` always sets it; a hand-built route may omit it, which reads as false.

## [0.11.0] - 2026-12-11

### Added

- BTC and SOL payouts (`@xochi/spec` 0.15): `BITCOIN_MAINNET_CHAIN_ID` (8253038), `SOLANA_MAINNET_CHAIN_ID` (792703809), `isBitcoinRecipient` (mainnet P2WPKH, P2WSH or P2TR), `sameBitcoinRecipient`, `isSolanaPublicKey`, `isSolanaRecipient` (an on-curve ed25519 key), and `NATIVE_ETH_ASSET_ID` (EIP-7528).
- `assertFirmPayoutFloor`: a firm quote must bind its payout. The guarantee G equals the served and the signed `toAmount`, `delivery` is `exact` (expected == G) or `at_least` (expected >= G), and the expiry equals the signed deadline.
- Long-tail seller checks: `LongTailSellerWindow`, `LongTailSellerPins`, `isLongTailSellerWindow`, `assertLongTailSellerWindow` and `assertLongTailPermit2Seller`. A long-tail quote's Permit2 pull must be amount-bound and name a caller-pinned seller whose window covers now through the pull deadline; the pins are never read from discovery.
- `parseCapabilities` reads the 0.15 document: `utxo` / `bech32` chains, `native` and `origin_class` on tokens, and a route's `settlement`, `quote`, `execute`, `swap_kinds` and asset ids under `rollout` (malformed values kept apart from absence). A bare pull-method string per chain is accepted.

## [0.10.0] - 2026-11-30

### Added

- Standard ERC-5564 scheme-1 payments to `address(P')`, beside the legacy counterfactual SimpleAccount ones. `decodeStandardAnnouncementMetadata` reads the 57-byte `[viewTag][selector][token][amount]` layout (bytes past 57 ignored); `STANDARD_METADATA_BYTES`, `ERC5564_NATIVE_SELECTOR` and `ERC5564_NATIVE_TOKEN` name it. `StealthAccountScheme` (`simple_account` | `eip7702`) and the optional `StealthPayment.accountScheme` record which address a scan matched, and `announcedPayout` reads the token and amount with that scheme's layout. Held to ScopeLift `@scopelift/stealth-address-sdk@1.0.0-beta.5` vectors in `test/vectors/scopelift-stealth-vectors.json`.
- EIP-7702 claims on EntryPoint v0.8. `computeUserOpHash` commits to `eip7702Auth.address ++ factoryData` when `factory` is the 7702 marker (`EIP7702_FACTORY_MARKER`, or the short `0x7702`), as EntryPoint v0.8 and viem do; `UserOperationV08` gains `eip7702Auth`. `computeEip7702AuthorizationHash` and `signEip7702Authorization` (Pimlico's `eip7702Auth` wire shape) refuse chainId 0. `verifyEip7702ClaimUserOp` checks a served claim op whose sender is `address(P')`: the sender is the announced address and the signing key, the initCode is the marker with an authorization to a caller-pinned delegate on the scanned chain (or absent, once delegated), then the protocol checks of `assertPreparedClaimMatchesRequest`. It returns the authorization to sign, built from checked fields, and refuses with `verifyClaimUserOp`'s existing reasons. Held to viem 2.57.7 vectors in `test/vectors/eip7702-claim-vectors.json`.

## [0.9.0] - 2026-11-13

### Added

- **The escrow path is live** (`@xochi/spec` 0.14.0, SPEC.md §2.3/§5.2, ESCROW-RFC.md §7). `assertEscrowQuoteMatchesRequest(request, quote, { expectedEscrows, minOut, expectedOpenAuthSigners? })` verifies an escrow-bearing quote and returns its `VerifiedEscrowOrder`. In order, it runs:
  - `assertIntentMatchesRequest`;
  - the Canton destination rule;
  - the pull held to the intent;
  - `assertEscrowBinding`, against the caller's escrow pin;
  - envelope consistency (`from_chain_id`, `fill_deadline`, the opening's `intent_id`);
  - `open_auth` recovery over the pinned escrow's domain.

  An envelope that fails any of these, an unpinned origin chain and an absent pin all refuse.

- `canton.ts`: `CANTON_MAINNET_CHAIN_ID` (253340876), `CANTON_TESTNET_CHAIN_ID`, `CANTON_FACADE_CHAIN_IDS` (31337, 30337), `CANTON_COIN_MAINNET` / `CANTON_COIN_TESTNET`, `CANTON_INSTRUMENTS` (per network, extensible for a second instrument), `CANTON_PARTY_ID`, `isCantonPartyId`, `isCantonChainId` and `assertCantonDestination`. The last refuses a party or instrument on a non-Canton chain id, names the gateway facade ids, and holds each Canton network to its own instrument and a party recipient.

### Changed

- `assertPullMatchesIntent` and `assertNoEscrowEnvelope` still refuse an escrow envelope, and their message now points at `assertEscrowQuoteMatchesRequest`. `assertEscrowBinding` is no longer INERT.

## [0.8.0] - 2026-11-09

### Added

- **Passkey recipient keys** (`passkey-recipient.ts`, xochi-sdk#155, epic xochi#833; spec `@xochi/spec` `PASSKEY-RECIPIENT.md`). **APPROVED by product-owner sign-off on 2026-11-09.** `derivePasskeyRecipientKeys({ first, second }, version?)` derives three things from the two 32-byte WebAuthn PRF outputs of one passkey: the recipient CLI's `AccountSecrets` (`secret`, `salt`); a 32-byte AES-256-GCM `wrapKey`; and a 32-byte `pxeStoreKey`, the key of the browser's persisted encrypted PXE store, which is derived on every unlock and never persisted.
  - Inputs: each output is the `ArrayBuffer` the browser returns or any 32-byte view, from any realm; it is copied, never written. An `ArrayBuffer` is recognised by its internal slot (the `byteLength` getter), never by its tag; a detached buffer or view refuses with `prf_output_invalid`.
  - Derivation: HKDF-SHA-256 (RFC 5869), salt `xochi.recipient.passkey.v1`, one HKDF-Extract per output, and a 64-byte wide reduction mod r for the secret and salt. The copies, pseudorandom keys and 64-byte outputs are zeroed after use; erasure is best effort, since JavaScript cannot erase strings or bigints.
  - Refusals (`PasskeyDerivationError`): a version other than 1 (`unsupported_version`); an output that is not 32 bytes, or a `second` equal to `first` (`prf_output_invalid`); a zero reduction (`derived_zero`). No message carries key material.
  - Also exports `passkeyPrfInputBytes()` (the two `prf.eval` inputs as fresh 32-byte arrays, the form WebAuthn takes), their hex form `PASSKEY_PRF_INPUTS`, `PASSKEY_RP_ID` (`"xochi.fi"`), `PASSKEY_RP_NAME`, `PASSKEY_DERIVATION_V1`, and the `PasskeyPrfOutputs`, `PasskeyRecipientKeys` and `PasskeyDerivationRefusal` types.
  - It reproduces the decided reference vectors and `@xochi/spec`'s `shielded-recipient.json` `passkey` section.
  - Deployment remains default-off. Passkey claims MUST NOT be enabled until every `xochi.fi` host satisfies the spec's ownership and strict-CSP prerequisites and none of the WebAuthn, Apple or Android association files widens the RP ID boundary; the current app CSP does not pass this gate.
- **Passkey backup mode for `BackupPersistenceAck`** (same issue). The type, typehash, purpose and struct are unchanged. The ack now accepts a second `backupFormatId`, `BACKUP_FORMAT_PASSKEY_V1_ID` (`keccak256("xochi.shielded.backup-format.passkey.v1")`, name `BACKUP_FORMAT_PASSKEY_V1_NAME`), whose `backupCommitment` is `passkeyBackupCommitment({ credentialIdHash, rpId, derivationVersion })`: `keccak256(abi.encode(PASSKEY_BACKUP_COMMITMENT_TAG, credentialIdHash, keccak256(rpId), uint32 version))`. That function refuses (`AckEncodingError`) a malformed or zero hash (`not_bytes32`, `digest_zero`), an RP ID other than `xochi.fi` (new code `rp_id_mismatch`) and a version other than 1 (new code `derivation_version_unsupported`). `passkeyBackupAckExpected(descriptor)` computes the complete verifier `expected` value from a trusted descriptor; callers must never copy either expectation from the signed acknowledgement. Also exports the `PasskeyBackupDescriptor` and `PasskeyBackupAckExpected` types.
- `@noble/hashes` `1.8.0` is now a direct dependency (it was already installed through `@noble/curves`).
- `parseUint(value, field, { allowLeadingZeros? })` and `UintLike`: the strict uint parser XSP uses (canonical base-10 string, non-negative safe integer or bigint). Escrow and shielded inputs follow the same spelling rule; escrow also admits leading zeros.
- The five shielded `*EncodingError` classes expose the refusal `detail` as a property. Names, codes, fields and messages are unchanged.
- **Typed capability routes**: `parseCapabilities` reads additive `routes[]` into the discriminated `CapabilityRoute` model, dropping malformed entries atomically while preserving served order and ignoring unknown additive keys. `advertisedRoute` and `routeSupportsPrivacyMode` query exact typed endpoints and fail closed on absent or duplicate matches. An absent field is `null`; a present malformed value or empty list is authoritative and fails closed to no routes. `conversion_pairs.same_chain` is unchanged.

### Changed

- **`RecipientAckExpected.BackupPersistenceAck` gains an optional `backupFormatId: string | null`.**
  - Absent or `null` (a legacy row's NULL column): `verifyRecipientAck` accepts only `BACKUP_FORMAT_V1_ID` and refuses a passkey-mode acknowledgement with `backup_format_mismatch`. An existing caller therefore never accepts passkey mode.
  - Present: the acknowledgement must name exactly that format (`subject_mismatch`). Set it from the verifier's own record; only a passkey-derived recipient may use passkey mode.
  - `hashRecipientAck` accepts either format id and refuses any other with `backup_format_mismatch`, as before.
  - Every sealed-file digest, signature, verdict and committed vector is byte-identical. The acknowledgement policy API migration is documented below.
- **BREAKING: `RecipientAckVerificationPolicy.consumeReplayKey` is replaced by `lookupAcceptance` plus `commitAcceptance`.** The read-only lookup takes a replay key and returns a durable `{ digest, result }` or `null`; after all cryptographic and subject checks, it permits an expired exact retry to recover its committed result without permitting any new post-expiry acceptance. The commit callback receives the complete verified, unexpired acknowledgement (`digest`, `messageField`, `nonce`, `replayKey`) and MUST atomically persist replay consumption with the application result. Return `{ status: "committed", result }` after a new commit or `{ status: "existing", digest, result }` from durable storage for a replay. `verifyRecipientAck` returns the result plus `replayed: false` for a new commit or `true` for an exact-digest retry; a conflicting unexpired digest still refuses with `nonce_replayed`. Migration: replace boolean replay-key callbacks with read and atomic-commit operations over one acceptance store.
- **BREAKING: `RecipientAckExpected.PaymentReceiptAck` now requires the trusted receipt `challengeExpiry` beside its nonce.** `verifyRecipientAck` compares both server-issued challenge members before checking current time, so a recipient cannot extend an expired challenge by signing a later expiry. Migration: build both fields from the stored challenge, never from the signed acknowledgement.
- **BREAKING: every XSP uint goes through `parseUint`**: the uint256 `originChainId`, `originAmount`, `destChainId`, `destAmount`, `nonce`, transfer and record `amount` and domain `chainId`, and the uint64 `deadline`, `depositedAt` and `expiry`. Spellings `BigInt` used to coerce now throw "`<field>` must be a non-negative base-10 integer": `""` and `" "` (read as 0), `"0x10"` (16), `" 7"`, `"+7"` and `"007"` (7), `"-0"` (0), and numbers above `Number.MAX_SAFE_INTEGER`. Negatives throw the same message. A uint256 above 2^256 - 1 throws "`<field>` out of uint256 range". Canonical inputs hash as before; committed XSP vectors are unchanged. Migration: pass decimal strings or bigints (convert an `eth_chainId` hex result with `BigInt(hex)` first).
- `@noble/curves` dependency range is `^1.9.0` (was `^1.2.0`).

## [0.7.0] - 2026-11-03

### Added

- **`TokenRegistrationAck`** (xochi#753, OX-12): the fourth recipient acknowledgement. The recipient PXE registered the corridor's OxideToken at `aztecToken` with an artifact of class `aztecTokenClassId` and ran `store_immutables` with immutables hashing to `tokenImmutablesHash`. An enrollment acknowledgement (reuses the binding's nonce and expiry); `verifyRecipientAck` checks `aztecToken` against the binding (`token_mismatch`) and the class and immutables hash against `expected` (`subject_mismatch`), from the verifier's trusted corridor record. Pinned by `@xochi/spec` `conformance/shielded-recipient.json`.
- **`shielded-oxide.ts`**: `oxideTokenImmutablesHash` / `serializeOxideTokenImmutables` (OxideToken's `immutablesHash`, refusing as `OxideEncodingError`), `OXIDE_TOKEN_CLASS_IDS` (the OXDAI class), `isOxideTokenClass` and `requiredEnrollmentAcks(aztecTokenClassId)`: the exact enrollment acknowledgement set for a corridor, three for an OxideToken corridor, two otherwise.

## [0.6.1] - 2026-11-01

Additive (PATCH, so `@xochi/client`'s `^0.6.0` range takes it): no existing export changes.

### Added

- **`advertisedConversionPairs(caps)`** and the `ConversionPair` type: the served `conversion_pairs[]` (Riddler `Conversion.Config.advertised_pairs/0`) as typed `{from, to, sameChain}` entries in served order. An entry without both symbols is dropped, and `sameChain` is `true` only for the served literal `true`. `SolverCapabilities.conversionPairs` keeps its raw records, so no existing export changes.
- **`verifyClaimUserOp`** (ported from `@xochi-fi/shared` 0.2.1, xochi#472): the fail-closed claim check for a claimant holding the scanned ERC-5564 announcement and the per-payment spending key. Same branch order and refusal text as shared's: absent op or EntryPoint, absent announcement, chain mismatch, then `assertPreparedClaimMatchesRequest` with `requireVerified` and the announced token as `expectedToken` (its message returned as `reason`, as `@xochi/client`'s `checkPreparedClaim` does), then `factory` against the announced factory and `factoryData`'s `createAccount(owner, salt)` against the signing key and the announced salt. Every input is required; success returns `{token, amount}` and the caller's announcement for display. `assertPreparedClaimMatchesRequest` is unchanged.
- **`decodeCreateAccountCall`** and `SIMPLE_ACCOUNT_CREATE_ACCOUNT_SELECTOR`: decodes a claim's `factoryData`, failing closed with `UserOperationError` like `decodeErc20TransferExecute`.
- **Receive-side stealth helpers** (`stealth-receive.ts`), moved byte-for-byte from the Xochi widget and `@xochi/shared`: `deriveStealthKeys`, `computeMetaAddress` / `computeMetaAddressFromKeys`, `encodeMetaAddress`, `computeStealthAddress` (the sender-side reference for raxol's stealth conformance suites), `checkViewTag`, `deriveStealthOwner`, `extractViewTag`, `decodeAnnouncementMetadata`, the `STEALTH_DERIVE_MESSAGE`, `STEALTH_SCHEME_ID`, `ERC5564_ANNOUNCER` and `ERC6538_REGISTRY` constants, and the `StealthKeys`, `StealthMetaAddress`, `StealthSettlement`, `StealthAnnouncement`, `StealthPayment`, `StealthDerivation` and `AnnouncementMetadata` types. Private scalars are accepted as bytes or hex. The raxol forward fixture and reverse vectors are vendored under `test/vectors/` and asserted on every run. Matching an announcement to its counterfactual account and reading balances are on-chain reads and stay with the caller.
- **`deriveStealthKeys` refuses anything but a 65-byte signature** (hex, optional `0x`; xochi#679), throwing `STEALTH_SIGNER_UNSUPPORTED`, as the Xochi app does. `0x` (the Safe Apps answer), empty input, the 64-byte compact form, ERC-6492 / ERC-1271 envelopes and non-hex are all refused. It also refuses a result on the new `COMPROMISED_STEALTH_SPENDING_PUB_KEYS` (same list as `@xochi/shared`), and `isCompromisedStealthSpendingPubKey` checks a cached or registered meta-address against it. Every vector is unchanged.

## [0.6.0] - 2026-10-30

### Added

- **Shielded recipient APIs** (xochi#633, xochi-sdk#42): `shielded-recipient.ts` adds the verify-only descriptor digest, pinned stock `SchnorrAccount` address derivation, recipient message wide reduction and Grumpkin Schnorr verification. `shielded-recipient-acks.ts` exports the approved `BackupPersistenceAck`, `SenderRegistrationAck` and `PaymentReceiptAck` byte contracts plus fail-closed async `verifyRecipientAck`: it verifies the descriptor, derives its signing key, reconstructs the binding domain from trusted inputs, checks the exact binding and recipient, pins each type's subject (`expected`: the backup commitment, the registered sender set, or the receipt challenge, terms, operation, transaction, block and amount, with the receipt's token held to the binding's and its network to the trusted one), holds the two enrollment acknowledgements to the named binding's exact nonce and expiry, refuses an expired challenge, then awaits durable atomic consumption of `recipientAckReplayKey(primaryType, bindingDigest, nonce)`, so the two enrollment acknowledgements of one binding, which share its nonce, never collide. Every refusal is an `AckEncodingError`, including malformed input and an unknown primary type (`unknown_primary_type`, from `verifyRecipientAck`, `recipientAckReplayKey`, `hashRecipientAck` and `recipientAckDigest`). Backup persistence binds `keccak256` of randomized encrypted backup bytes and the exact `keccak256(UTF8("xochi.shielded.backup-format.v1"))` format id, never plaintext. New exact dependency `@zkpassport/poseidon2` 0.6.2. Checked against `@xochi/spec`'s `shielded-recipient.json`.
- **`shielded-readiness.ts`** (xochi-sdk#42, pxe-bridge#50): `readinessDomain` / `readinessDomainSalt`, strict `parseReadinessRecord`, `hashReadinessRecord`, `readinessDigest`, `recoverReadinessSigner` and fail-closed `verifyReadinessRecord` for the pxe-bridge readiness attestations. The verifier reconstructs the domain from trusted corridor inputs; pins signer and expected subject (the root optionally, for `Membership` and `RootUpdate`; unpinned, `minBlock` must be the latest attested `rootBlock`); requires positive membership/deployment; enforces consumer-selected age, future-skew and nonzero minimum-finalized-block policy under hard misuse ceilings; and refuses unknown runtime primary types and non-object records with its own `ReadinessEncodingError` / `ReadinessRefusal`. Checked against `@xochi/spec`'s `shielded-readiness.json`.

### Changed

- **`buildDepositAttestationMessage` encodes `to_token` and `recipient` case-exactly unless they are entirely `0x` + hex** (axol-io/Riddler#1254, in lockstep with the server). Those are the fields that can hold a Canton party, so a hint that starts `0x` (`0xAlice::1220...`) is encoded verbatim there. Every other field keeps the plain `0x` fold, because the stealth keys are unvalidated on a public route and can carry a non-hex `0x` value. Every served preimage is unchanged, so `DEPOSIT_ATTESTATION_VERSION` stays `xochi-deposit-attestation:v3`; `assertDepositPartiesCaseBindable` stays until the next attestation version bump, since the unchanged version cannot tell a case-binding server from one that folds. `recipientIsDestinationToken` compares under the same rule, so a recipient and destination token that differ only in the case of a non-hex `0x` value (`0xAlice::1220...` vs `0xalice::1220...`, two Canton parties) are no longer reported as the same address; `0x` + hex addresses still compare case-insensitively.
- The shielded value rules moved to an internal `shielded-values.ts` shared by the three shielded modules. `shielded.ts`'s public names, `ShieldedRefusal` (still its 14 codes, pinned by a compile-time test) and `ShieldedEncodingError` are unchanged.
- **Private-key entry points validate the key before parsing or signing**: exactly 64 hex digits (optional `0x`) and a scalar in `1..n-1` for secp256k1. Malformed spending, viewing, stealth, intent, ERC-3009 and Permit2 keys fail with fixed parameter-specific errors that never include the key. Some keys 0.5.1 accepted now throw: `deriveStealthPrivateKey` used a spending key with fewer than 64 hex digits (an unpadded leading zero) or one not below the curve order without complaint.

## [0.5.1] - 2026-10-25

### Added

- **Moved in from the archived `axol-io/riddler-sdk`** (snapshot, no history) as `@xochi/signer` (was `@riddler/signer`). Every vector digest, signature, typehash and domain separator is byte-identical; EIP-712 domain and contract names (`Xochi`, `RiddlerSolver`, `RiddlerFiller`, `RiddlerEscrow`, `SolverBond`) are unchanged. The `riddler` taker CLI moved to Riddler's private `packages/e2e-signer`.
- **Multi-chain stealth and execute-ownership capabilities** (served by Riddler #1336 and #1346): `parseCapabilities` reads `stealth_chains` into `stealthChains` (`null` when absent or not a list; non-canonical chain ids dropped, repeats collapsed), each chain's `stealth_factory_address` into `chains[].stealthFactoryAddress`, and `execute_ownership` into `executeOwnership` (`true` only for the literal `true`). `stealthFactoryFor(caps, chainId)` names the factory for a single EVM chain listed in `stealth_chains`, never falling back to the deprecated top-level field; `narrowStealthChains(caps, pinnedChainIds)` narrows the caller's own stealth set and never widens it. Both are discovery: a client holds the factory against its own pinned allowlist and never adds to that allowlist from it.
- **`shielded.ts`** (xochi#633, xochi#635): hash-only, inert reference for the shielded settlement contract v1 typed encodings (xochi `shielded-execution.md` §7): `hashNetworkIdentity`, `shieldedDomainSalt`, `bindingDomain` / `termsDomain`, `shieldedDomainSeparator`, `hashRecipientBinding`, `recipientBindingDigest`, and the value rules `assertAztecBytes32` (nonzero and below the BN254 modulus; magnitude does not judge EVM/Aztec provenance, which descriptor/address derivation enforces) and `parseShieldedAmount` (canonical decimal, `0 < x <= 2^128 - 1`), refusing with a typed `ShieldedEncodingError` code. Checked against `@xochi/spec`'s independently generated `shielded.json`. Nothing in the signing path calls it.

### Changed

- **Served spec 0.8.0 support** (from axol-io/riddler-sdk#150): `parseCapabilities` knows `cvm`/`canton_party` and keeps a present-but-unknown `vm_type` as unaddressable instead of `evm`; `sameAddressish` folds case only for `0x` + hex, so Canton party ids stay case-exact; `assertDepositQuoteMatchesRequest` refuses a `0x`-but-not-hex recipient/wallet/refund address (`assertDepositPartiesCaseBindable`), compares the displayed recipient case-exactly unless both are hex, and refuses an `escrow` envelope; `assertPullMatchesIntent` refuses any escrow-bearing quote (`assertNoEscrowEnvelope`) and, given `expectedEscrows`, a pull to a pinned escrow.
- Packaging: npm provenance releases from `release.yml` (`signer-v*` tag); tarball ships `CHANGELOG.md` and a README; TS 6; Prettier `format:check` gates CI and `prepublishOnly`; `engines.node` is `>=22`.
- **`SLASH_ATTESTATION_DOMAIN_NAME` / `_VERSION` and `FILL_ACCEPTANCE_DOMAIN_NAME` / `_VERSION` are one pair, `SOLVER_BOND_DOMAIN_NAME` / `SOLVER_BOND_DOMAIN_VERSION`** (`RiddlerSolverBond` / `"2"`): both structs sign under the SolverBond domain. No digest changes.

### Removed

- Source maps (`dist/*.map`) from the tarball.
- `SolverCapabilities.stealthFactoryAddress`, the deprecated top-level `stealth_factory_address` (the factory on the first `stealth_chains` entry, `null` when that list is empty). Use `stealthFactoryFor` for the chain the claim runs on.

### Fixed

- `assertEscrowBinding` and the pull guard read `expectedEscrows` through one resolver (key grammar: `PinnedEscrows`), so `{"0x2105": E}`, `{"08453": E}` and `" 8453"` pin chain 8453 in both guards (the pull guard skipped them; `assertEscrowBinding` refused them as "no pinned escrow", and the pull guard read `"0b10"` as chain 2). Any other key, two keys for one chain with different escrows, a pin that is not a non-zero EVM address, or a missing `fromChainId` while pins are set refuses to sign.
- `deriveFillSalt` rejects an empty key, like `deriveDestBlinding`.
- `DEBUG` is read without assuming a `process` global, so the bundle loads in browsers without a shim.
- `exports` gives each condition its own types (`require` -> `index.d.cts`), fixing TS1479 for CommonJS TypeScript consumers, directly or via `@xochi/client`'s CJS declarations.
