# @xochi/signer checks

The mechanics behind the README's [safety rules](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/README.md#safety-rules). Each module's header and TSDoc carry the rest.

## Pull verification

`assertPullMatchesIntent(quote, opts)` holds the origin pull (`pull_authorization`) to the intent `assertIntentMatchesRequest` already verified. It is offline and pure: it takes the recipient pin and the escrow pin, never a chain reader or a settlement pin. `signPullAuthorization` checks shape only (the two real pull schemas); value checks need an intent, so they live here.

Binding the pull to the intent:

- **The intent's `domain.chainId` must equal its `fromChainId`** (SPEC §2.2), in `assertIntentMatchesRequest`, for every settlement mode and destination; an intent with no domain, or a domain that names no chain, refuses.
- **The pull's domain is as load-bearing as its message.** `domain.chainId` must equal `intent.fromChainId`, unconditionally: an intent missing `fromChainId` refuses with no pin at all. The check is bound to the intent, not a chain-registry lookup, so a chain the server adds does not fail closed. ERC-3009: `verifyingContract` == `intent.fromToken`. Permit2: `verifyingContract` == `PERMIT2_ADDRESS` and `permitted.token` == `intent.fromToken`. Token identity, amount and expiry are compared as well.
- **A quote with a non-null `escrow` envelope refuses here** (`assertNoEscrowEnvelope`, also run by `assertDepositQuoteMatchesRequest`). Who an escrow pays is the `orderId` the pull binds (ERC-3009 `nonce`, Permit2 witness), checked only by the SPEC §2.3 binding; verify such a quote with `assertEscrowQuoteMatchesRequest` ([Escrow quotes](#escrow-quotes)). A recipient pin naming the escrow is not sufficient.
- **A pull to a caller-pinned escrow is escrow-bearing with or without the envelope** (SPEC.md §6). `expectedEscrows` (`{ [originChainId]: address }`, either spelling) refuses a `to`/`spender` naming the escrow pinned for `intent.fromChainId`; a blank pin refuses. Never merge it into `expectedPullRecipients`. One resolver, `resolvePinnedEscrow`, reads it for this guard and for `assertEscrowBinding`: keys are positive chain ids in decimal or `0x` hex, trimmed; any other key, or two keys for one chain with different escrows, refuses.

Expiry bound:

- Expiry is bounded by `intent.deadline + pullExpiryBoundSeconds(advertised)`: the **tighter** of the advertised `pull_deadline_buffer_seconds` and the local `MAX_PULL_EXPIRY_AFTER_INTENT_SECONDS` ceiling (3600 s; prod advertises 300 s). Reading a served number is sound only because it is a minimum: the local ceiling still caps it. An advertised `0` is an outage; an absent or malformed value falls through to the ceiling, never to zero. The intent's own deadline is held to `MAX_INTENT_DEADLINE_AHEAD_OF_NOW_SECONDS`.
- **Do not tighten `MAX_PULL_EXPIRY_AFTER_INTENT_SECONDS` to a number read off a live deployment.** The advertised buffer changes between deploys; a ceiling below a future value refuses every honest quote.
- The advertised value is **opt-in and never auto-fetched** (`advertisedPullDeadlineBufferSeconds`, either spelling): nothing on the signing path reads `/xochi/capabilities`; absent means the ceiling.

The recipient pin:

- **`to`/`spender` is checked only against `expectedPullRecipients`** (`{ [fromChainId]: { erc3009?, permit2? } }`, either spelling). Riddler advertises the matrix per chain and method on `/xochi/capabilities` (`pull_recipients`; on prod ERC-3009 is a different solver EOA per chain, Permit2 one universal proxy). That is discovery, never the pin.
- **Absence of a pin skips the check**; an attacker can drop a field from the quote but not an entry from your pin. Drop an outgoing address once a rollover completes. The chain and method axes grade differently: a chain absent from the pin is unchecked; a chain present but missing the method in use **refuses**. The pin is keyed on `intent.fromChainId` only, never the pull's `domain.chainId`; an intent with no chain refuses, as does a blank pin entry.
- **A method may name a set of accepted values** (`erc3009: [outgoing, incoming]`; `MethodPin`, `pinAccepts`, `describePin`) to cross a solver rollover (Riddler rotates the ERC-3009 EOA per chain). A set is a window, not a configuration: the outgoing value keeps verifying until removed, so a long-lived two-value pin is weaker. An empty list, blank entry or non-string entry refuses, like `{}` and `""`; `pinnedFor` refuses a `null` method too.
- **An ERC-3009 `to` is the payee; a Permit2 `spender` only _may_ pull.** `SignatureTransferDetails.to` is not in the signed struct (`OriginPullWitness` binds an `orderId`), so the refusals say different things.

## Escrow quotes

On an escrow corridor (SPEC.md §5.2) the origin pull opens a `RiddlerEscrow` lock: its `to`/`spender` is the escrow and its ERC-3009 `nonce` / Permit2 witness is the order's `orderId`. `assertEscrowQuoteMatchesRequest(request, quote, opts)` is the only check that admits such a quote. It returns the `VerifiedEscrowOrder` (orderId, terms, opening, fill deadline, OpenAuth signer); keep it as recovery evidence.

```ts
const expectedEscrows = { 8453: "0x4438a8b3EE5AAf58343B18629040a4BCB8b0feCb" }; // your reviewed manifest
const order = assertEscrowQuoteMatchesRequest(request, quote, {
  expectedEscrows,
  minOut, // your own floor: the signed toAmount less your slippage, never min_to_amount
  expectedOpenAuthSigners, // optional
});
const pullSignature = await signPullAuthorization(quote.pull_authorization, privateKey, {
  permit2Spenders: expectedEscrows[8453], // a Permit2 pull signs only against a pin
});
```

- **The escrow is a pin, never a quoted value.** `expectedEscrows` comes from a deployment manifest you reviewed (the example is Base MainNet's `RiddlerEscrow` proxy), never from `escrow.address`, `order_terms.escrow` or `/xochi/capabilities`. An absent pin, or an origin chain it does not cover, refuses.
- **What it runs, in order:**
  - `assertIntentMatchesRequest`, with `wallet`, `to_chain_id`, `to_token` and the recipient required;
  - the Canton destination rule (below);
  - the pull held to the intent: chain, token, amount, Permit2 contract, expiry;
  - `assertEscrowBinding`: recipient, token, chain and `minOut` against the request; `destCommitment` and `orderId` recomputed; `terms.escrow` == pull `to`/`spender` == pin; depositor == `wallet`; nonce / witness == `orderId`;
  - `order_terms.from_chain_id` == the intent's, envelope `fill_deadline` == the terms', the opening's `intent_id` == the signed `intentId`;
  - a 65-byte `open_auth` recovering over the pinned escrow's domain, to one of `expectedOpenAuthSigners` when given.
- **Canton is reached through its synthetic chain id only** (`CANTON_MAINNET_CHAIN_ID`, 253340876), with a party recipient (`isCantonPartyId`, never case-folded) and that network's instrument (`CANTON_INSTRUMENTS`; Canton Coin today). A party or instrument on any other chain id refuses, and the gateway facade ids 31337 and 30337 are named as such (`assertCantonDestination`).
- **A refund needs no one.** Without an attested delivery, anyone may call `refund(orderId)` once `refundableAt = fillDeadline + claimWindow` passes; the principal returns to the depositor.

## Long-tail quotes

A firm `liquidate_then_pay` quote (SPEC.md §2.3) pulls the taker's long-tail token by Permit2 to the venue's seller. `assertLongTailFirmQuote(quote, opts)` is the check before either signature (`signXochiIntent` / `signPullAuthorization` run it when given `longTail`); a throw is a refusal whose message leads with the spec reason. It returns the `VerifiedLongTailQuote` (seller, execution order, minimum proceeds with the allowlisted token's decimals, the proceeds floor with the registry symbol, the pull record and, on `atomic_sale`, the verified sale terms); display those, not raw quote fields.

```ts
const verified = assertLongTailFirmQuote(quote, {
  sellerPins, // your reviewed seller windows per origin chain
  proceedsTokens, // your allowlist per origin chain: [{ address, decimals }] from your registry
  tokenRegistry, // (chainId, address) => { symbol, decimals } | undefined, your registry
  signedPullNonces, // a Map of pullNonceKey -> Permit2 deadline of each pull you signed
  pullDeadlineBufferCapSeconds, // optional, from the venue's per-venue configuration; default 600
});
```

- **What it runs, in order:**
  - the SPEC 0.18 terms (`assertLongTailQuoteTerms`): `execution_order` (`execution_order_unknown`), `payment_method` `permit2` beside a Permit2 pull (`payment_method_mismatch`), `min_sale_proceeds` on the origin chain (`min_proceeds_invalid`), the whole `fromAmount` (`pull_amount_mismatch`), the Permit2 deadline at or after the signed deadline (`pull_deadline_before_expiry`) and within your cap of it (`pull_deadline_too_far`), no nonce you signed in a pull whose Permit2 deadline has not passed, inclusive (`pull_nonce_reused`; a lapsed one can never be spent and the venue reissues it);
  - the pinned seller window (`assertLongTailPermit2Seller`: `seller_unpinned_chain`, `seller_unlisted`, `seller_window`);
  - `min_sale_proceeds.asset_id` on your allowlist for the origin chain, under either order (`proceeds_token_unlisted`), with its served `decimals` the listed token's (`min_proceeds_invalid`): a pool of your token against a junk token is genuine, and the refund floor is that token;
  - on `atomic_sale`, `assertAtomicSaleOrderId`: the witness equals `keccak256(abi.encode(keccak256("riddler.atomic-seller.order.v1"), fromChainId, seller, keccak256(utf8(intentId)), tokenOut, minOut, recipient, payout))` (`order_id_mismatch`), after refusing terms the contract refuses or the intent contradicts (`atomic_sale_terms_invalid`);
  - the proceeds floor (`assertProceedsCoverPayout`), under either order: `tokenOut`'s symbol in your registry on the origin chain is the signed `toToken`'s on the destination (`proceeds_symbol_mismatch`; unregistered refuses), and `minOut` rescaled to the destination's registry decimals, rounded down, is at least the signed `toAmount` G (`proceeds_below_payout`). The venue sizes G from `minOut` less fees, rounding down, so an honest quote always passes.
- **Every orderId word is derived, never served.** `chainId` and `intentId` are the signed ones, `seller` your pin, `tokenOut`/`minOut` `min_sale_proceeds`, and the payout leg is the signed `recipient` and `toAmount` on a same-chain `public` order, else `address(0)` and `0`.
- **Record each pull you sign**: `signedPullRecord(quote)` (also `VerifiedLongTailQuote.pull`) gives the key and Permit2 deadline the check looks up; keep them in a `Map` and pass it back. The check cannot remember for you.
- Vectors: `@xochi/spec` `conformance/atomic-sale-order-id.json`; byte anchor: Riddler's Solidity-authored `order-id-vectors.json` (`test/vectors/riddler-atomic-seller`).

## Deposit-address routes

A non-EVM origin (Tron) cannot be pulled: the server allocates a per-intent `deposit_address`, attests it, and the user sends the TRC-20. A quote carries either `pull_authorization` or `deposit_address`, never both, and this route makes no `/xochi/execute` call. `deposit-verify.ts` holds the primitives; whoever wraps them (Riddler's harness `xochiDepositQuote`, `@xochi/client`'s machine) is bound by these rules:

- **The attestation is verified against YOUR pinned signer.** The server signs an EIP-191 message over the quote's binding fields with `capabilities.deposit_attestation_signer`; `verifyDepositAttestation` rebuilds it byte-exactly and throws on mismatch. A missing attestation is a failure, not a skip. The pin is required: a fallback to `/xochi/capabilities` checks the key against the channel that served it. Trust-on-first-use means fetching the advertised signer yourself, once, and pinning it.
- **Every semantic guard lives in `assertDepositQuoteMatchesRequest`**, the seam integrators call, not in a wrapper: the attested fields are held to the request; a non-null `escrow` envelope refuses (see [Pull verification](#pull-verification)); the attested `deposit_deadline` must leave at least `DEPOSIT_MIN_WINDOW_SECONDS` (60 s), and an absent deadline is malformed, not "no expiry". There is no `now` injection point: an optional clock on a security assertion is a bypass; tests move the clock.
- **A `recipient`, `wallet` or `refund_address` starting `0x` that is not `0x` + hex refuses** (a `0x`-hint Canton party id). Riddler encodes `to_token` and `recipient` case-exactly unless they are entirely `0x` + hex (axol-io/Riddler#1254), and the message builder mirrors that (other fields keep the plain `0x` fold). `deposit_attestation_version` does not tell that encoding from the older lowercasing one, under which an attestation for `0xalice::...` verifies a request for `0xAlice::...` (`recipient_address` is unsigned), so the refusal holds until that version moves. No served deposit route carries such a value.
- **`recipientIsDestinationToken` refuses a payout to the destination token contract** (raxol#869: real funds settled there unspendably and were reported `completed`). It checks the caller's own inputs, so run it before requesting the quote; `assertDepositQuoteMatchesRequest` runs it again on the attested fields.
- **`recordDepositAddress` refuses an address re-issued under a different intent** (Riddler#853: an HD-cursor rewind re-derived a live address for another user), keyed through `normalizeAddress`. It needs the `seenAddresses` store you inject and sees only this client's quotes.
- **`attestationSignerConsistency` is advisory** (`checkAdvertisedSigner`): it compares the pin with the advertised key so a half-rotated pair reads as such, never as tampering. The pin decides either way; never promote it to a refusal.
- The attestation vectors (`packages/reference/test/vectors/deposit_attestation.json`) are server-generated; never recompute them here.

## Capabilities

`parseCapabilities` and its accessors (`originPullMethod`, `advertisedTokenAddress`, `advertisedConversionPairs`, `advertisedRoute`, `routeSupportsPrivacyMode`, `servedChainKeys`, `chainUnservedReason`, `depositAttestationVersionSkew`, `orderBoundsViolation`, `stealthNotionalFloor`, `narrowStealthChains`, `stealthFactoryFor`) model `GET /xochi/capabilities`. The matrix arrives over the quote's channel, so it is **not a trust anchor**: nothing in `capabilities.ts` is named `assert*`, `verify*` or `check*`, nothing there may relax a check, and `pull_recipients` is discovery data, never a pin. `advertisedTokenAddress` is advertised data, not a pinned token address. Read `originPullMethod` per chain: the top-level `pull_method` is EVM-representative and wrong for Tron.

Stealth is per chain. `stealthChains` lists where the server quotes stealth (`[]`: nowhere; `null`: it did not say); `narrowStealthChains` intersects it with your own set and never adds a chain to it. `stealthFactoryFor` reads `chains[].stealth_factory_address` for a single EVM chain listed in `stealth_chains`, with no fallback to the deprecated top-level `stealth_factory_address`. The factory decides who can claim, so hold the advertised one against your own pinned factory allowlist and never widen that allowlist from it. `executeOwnership` is `true` only while the server serves `execute_ownership: true`, i.e. `/xochi/execute` refuses every `kid` but the quote's requester, and absent reads `false`. When a `details.funds_moved: false` refusal may be treated as "nothing moved" is SPEC.md §3.5's sole-caller exception, which needs more than this flag.

Parsing is tolerant (unknown keys dropped, absent optionals `null`, an unusable payload `null`), with these fail-closed readings, each explained in the source: an unadvertised, duplicated or unknown-VM chain is unserved (`null`, never `evm` / `hex20` / first-wins; a duplicate token symbol likewise); an absent `vm_type` means `evm`, a present but unrecognised one keeps the row unaddressable so the duplicate check still sees it (served `cvm`, Canton, is not `hex20`); chain-id keys must be canonical decimal (`"08453"` collapses onto `8453`); and Canton party ids (`hint::1220<64 hex>`) are case-sensitive even when the hint starts `0x`, so `sameAddressish` folds case only for `0x` + hex.

`routes[]` is the producer's authoritative exact-route contract: `{ origin: { chain_id, token }, destination: { kind: "chain", chain_id, token } | { kind: "zk_money", token }, privacy_modes }`. `parseCapabilities` drops a malformed route entry atomically, preserves valid entries in served order, and ignores unknown additive object keys. `advertisedRoute` returns `null` for an absent or duplicated endpoint; `routeSupportsPrivacyMode` is true only for a named mode on that one route. A present list, including `[]`, decides route selection. An absent top-level `routes` becomes `null`, triggering the documented legacy downgrade; a present malformed value fails closed to `[]`. `conversionPairs[].sameChain` keeps its existing per-pair meaning and is not an exclusive-route marker.

## Shielded recipient and readiness

Inert: nothing in the signing path calls `shielded*.ts`, and shielded settlement is off. These modules only verify; no key is held or accepted. Signature recovery alone never proves current authorization.

- **`verifyRecipientAck` trusts only your inputs.** `binding` is the one you accepted from the source-wallet ceremony, `descriptor` the one it names, `environment` and `network` your corridor record's, and `profile` the `AZTEC_RECIPIENT_PROFILES` entry your corridor record pins for that network. Never take any of them from the recipient. The descriptor is checked against the profile you pass, not against the network: nothing maps a `NetworkIdentity` to a profile for you.
- **`expected` is the subject you hold**: the backup commitment you stored, the sender set you registered, or the receipt challenge nonce and expiry you issued plus the settlement you recorded. The enrollment acknowledgements are held to the binding's own nonce and expiry; a receipt is held to both members of its separately issued challenge.
- **`expected.backupFormatId` selects the backup mode.** Absent or `null` (a legacy row's NULL column), only the sealed-file format verifies, and a passkey-mode acknowledgement refuses with `backup_format_mismatch`. Build `policy.expected` from your own trusted storage, never from the signed acknowledgement. For a passkey recipient, `passkeyBackupAckExpected(storedDescriptor)` computes both the trusted credential commitment and `BACKUP_FORMAT_PASSKEY_V1_ID`; pass its result as `expected`. Only a passkey-derived recipient may use passkey mode; an imported one keeps the sealed-file format.
- **`lookupAcceptance` and `commitAcceptance` receive only fully verified acknowledgement state.** `lookupAcceptance(replayKey)` reads the durable `{ digest, result }` for an expired exact retry; an absent or different digest fails `challenge_expired`, and no post-expiry commit is attempted. `commitAcceptance` receives an unexpired acknowledgement, including `recipientAckReplayKey(primaryType, bindingDigest, nonce)` and its digest. It MUST atomically commit replay consumption with the complete application acceptance/result and return `{ status: "committed", result }`, or return the previously stored `{ status: "existing", digest, result }`. An exact-digest retry returns that same result with `replayed: true`; a different digest under the replay key refuses with `nonce_replayed`. Neither callback may commit a consumed key alone. A malformed callback outcome throws `TypeError`; it never becomes an accepted acknowledgement.
- Refusals are `AckEncodingError`, malformed input included; an unknown `primaryType` (untrusted wire input, any non-string included) refuses as `unknown_primary_type`, never a bare `TypeError`. A descriptor or profile of yours that fails its own check throws `RecipientEncodingError`.
- **`verifyReadinessRecord`** rebuilds the domain from your corridor record and pins `expectedSigner` to the corridor's dedicated attestation key. Pin `expected.root` on a `Membership` check whenever you hold the latest attested root; without it, `minBlock` must be that root's `rootBlock`, or a member record under a superseded root verifies until it ages out. A `RootUpdate` is how a new root is learned, so its root is usually unpinned. `maxAgeSeconds` and `maxFutureSkewSeconds` are capped at 86 400 and 300; choose stricter values per consumer.
- `recoverReadinessSigner` returns an address, not a verdict: compare it with your pin, or use `verifyReadinessRecord`.

## Passkey recipients

**APPROVED** by product-owner sign-off on 2026-11-09 ([`@xochi/spec` `PASSKEY-RECIPIENT.md`](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/spec/PASSKEY-RECIPIENT.md)).

Deployment remains default-off. Passkey claims MUST NOT be enabled until every `xochi.fi` host is inventoried, serves only Xochi code, and serves every document with the spec's strict CSP (including `'wasm-unsafe-eval'`, excluding `'unsafe-inline'` and `'unsafe-eval'`), and no WebAuthn, Apple or Android association file widens the RP ID boundary. The current app CSP fails this gate.

`derivePasskeyRecipientKeys({ first, second })` turns the two PRF outputs of one WebAuthn ceremony into the recipient CLI's `AccountSecrets`, a 32-byte `wrapKey` and a 32-byte `pxeStoreKey`. Evaluate with `passkeyPrfInputBytes()` (the 32 raw bytes; never encode the hex text of `PASSKEY_PRF_INPUTS`), RP ID `PASSKEY_RP_ID` and `userVerification: "required"`. Pass `results.first` / `results.second` as returned (`ArrayBuffer`) or as any 32-byte view; they are copied, never written. The ceremony itself is the caller's; this package only derives.

- **A missing or short PRF output refuses** (`PasskeyDerivationError`, `prf_output_invalid`). The authenticator did not evaluate PRF: refuse the claim and show the supported list. Never fall back to a passphrase or a random key. `second` equal to `first` refuses too (the same result passed twice).
- **Confirm a new passkey before deriving anything.** Run a second ceremony on the new credential and require byte-identical `first` and `second` (constant-time); otherwise refuse (`prf_unstable` in the spec) and enroll nothing. A passkey whose PRF changes per ceremony would bind an address no later ceremony can spend from.
- **The derived account must be the recorded one.** A passkey that answers with different PRF bytes in another browser derives a different, empty account, not an error. Compare the derived address with the address you recorded, and refuse on a mismatch.
- **`wrapKey` is raw key material**: import it as a non-extractable AES-GCM `CryptoKey` and zero the array. Errors never carry PRF or derived bytes; do not log `PasskeyRecipientKeys`.

## Stealth receive

The receive side of stealth (`stealth-receive.ts`) derives a wallet's keys from its signature over `STEALTH_DERIVE_MESSAGE` (`deriveStealthKeys`), its ERC-6538 meta-address (`computeMetaAddressFromKeys`, `encodeMetaAddress`), and filters and derives announcements (`checkViewTag`, `deriveStealthOwner`, `decodeAnnouncementMetadata`, `decodeStandardAnnouncementMetadata`). A standard scheme-1 payment announces `address(P')` itself: it matches when `deriveStealthOwner(...).stealthEOA` equals the announced address, and its metadata is the 57-byte ERC-5564 layout. A legacy Xochi payment announces the counterfactual account that EOA owns, with the 109-byte layout; matching it is a `getAddress(owner, salt)` read on a factory you trust, so it stays with the caller. Decode with the layout of the address that matched (`announcedPayout`), not by length. An `address(P')` payment is claimed with an EIP-7702 UserOp: check it with `verifyEip7702ClaimUserOp` against your own pinned delegates, and sign only the authorization it returns. `deriveStealthKeys` accepts only a 65-byte signature: a smart account's answer (`0x` from a Safe, an ERC-6492 or ERC-1271 envelope) is not a stable seed, and `0x` gives every such wallet the same public keys. Check a meta-address you did not just derive with `isCompromisedStealthSpendingPubKey`.

## Stealth identity v2

`deriveStealthKeys(signature)` is **legacy (identity v1)**: use it only to recover v1 keys for scanning and claiming payments already made to a v1 meta-address. Never prompt `STEALTH_DERIVE_MESSAGE` for a new setup: anyone who obtains or re-creates that signature holds both keys, and they cannot be rotated.

A new identity is a 32-byte master secret from `generateStealthMasterSecret()` (the platform CSPRNG). `deriveStealthIdentityV2(master)` returns its scheme 1 keys (`keys`, a `StealthKeys` every scheme 1 path takes unchanged) and its ERC-8441 scheme 3 keys (`pq`: `kemSeed`, `encapsulationKey`, `trackingKey`, the meta-address) using separate HKDF labels for each scheme. The widget and claim tool use `deriveStealthScheme1Keys(master)`, which preserves scheme 1 keys from existing v2 backups. The master-to-seed derivation is Xochi's own (ERC-8441 fixes only the seed); it is in the `stealth-identity.ts` header and pinned by `@xochi/spec` `stealth-identity.json`. `erc8441Keygen(seed)` is ERC-8441 §2.1 keygen and refuses a seed of the wrong length, an out-of-range scalar (never reduced) and a spending seed equal to the viewing seed, `d` or `z`. The ML-KEM parameter set is `STEALTH_V2_ML_KEM`, whatever ERC-8441 names at `ERC8441_REVISION`; nothing else hardcodes it.

- **Store the master secret only sealed.** `sealStealthSeed(master, { kind: "passkey", prf })` seals it under the passkey's PRF output (eval input `stealthSeedPrfInputBytes()`, the 32 raw bytes; RP ID `PASSKEY_RP_ID`), `{ kind: "recovery-code", code }` under a `generateStealthRecoveryCode()` code. Offer both at setup: the passkey envelope for daily unlock, the recovery-code envelope (in a backup from `exportStealthSeedBackup`) for a lost passkey. Show the code once; never store it beside the backup.
- **Confirm a new passkey's PRF with a second ceremony** before sealing, as for passkey recipients: a PRF that changes per ceremony seals a secret no later ceremony opens. Keep the recovery-code envelope regardless.
- **A refusal opens nothing.** `openStealthSeed` and `restoreStealthSeed` refuse (`StealthSeedStoreError`) a wrong secret and any altered byte alike (`unwrap_failed`), another kind (`wrong_kind`), another version (`unsupported_version`) and a secret whose identity id is not the envelope's (`identity_mismatch`). Never fall back to a signature on a refusal.
- **Zero what you derive.** `zeroStealthIdentity` clears both schemes’ secret arrays. Errors never carry a secret byte.

### ERC-8499 phrase root

The internal `erc8499-root.ts` primitive implements the draft’s English BIP-39 phrase-to-root
step and matches all three published mnemonic-root vectors. Stealth setup, backup and claim
continue to use the v2 master-secret format above. The phrase profile still needs decisions on
derivation labels and account numbering, scheme-specific seed and scalar handling, and how
phrase restores coexist with existing backups. The ERC-8499 and ERC-8441 drafts leave this
mapping to the implementation.

## StealthSweeper claims

`stealth-sweep.ts` signs the gasless claim of a stealth address `P'` through `StealthSweeper` (SPEC.md §2.7, §3.9). Off by default on the venue. The `build*TypedData` helpers only encode; `signSweep3009` and `signSweepPermit` refuse unless every check below passes.

- **The sweeper is pinned here, not by the caller.** It is the 3009 `to` and the permit `spender`, so a key that signs for another contract hands it the whole payout whatever the terms say. `TRUSTED_STEALTH_SWEEPERS` (`{ [chainId]: address[] }`, checked by `isTrustedStealthSweeper` against the token domain's chain) is a build-time trust anchor like `@xochi/client` `TRUSTED_7702_DELEGATES`, never a value from `/xochi/claim/sweep/quote`. It is **empty**: StealthSweeper is not deployed, so every signing call refuses. A deployment is added only in a reviewed PR with its on-chain evidence (address, runtime codehash against the audited build, `DOMAIN_SEPARATOR()` and `sweepNonce` against `@xochi/spec` `sweep/*.json`); a golden test holds the list. The `trustedSweepers` option replaces it for tests and reviewed config only.
- **What the UI showed is what gets signed.** `SweepTermsExpectations` carries the `recipient`, `maxFee` and `hook` the UI displayed (the recipient the user chose or a `restealthDestination`, never the quote's). The signers refuse a terms field that differs and recompute the 3009 nonce (or the `SweepTerms` digest) from the shown values, refusing on mismatch. This is what makes `sweep3009` safe to sign: the wallet prompt shows `to` = the sweeper and a bytes32 `nonce`, never the recipient, fee cap, hook or relayer.
- **Fee ceiling.** `maxFee` must be below `value`, at most the caller's `maxFeeCap` (token units), and at most `MAX_SWEEP_FEE_BPS` (500 = 5%) of `value`. A `relayer = 0` authorization lets anyone take the whole cap. A zero fee must name its relayer: nobody else would submit it, and the venue refuses it (`relayer_mismatch`).
- **Validity window.** `validBefore` (3009) or `deadline` (permit) must lie in the future and at most `MAX_SWEEP_VALIDITY_SECONDS` (1800) from now, whatever the quote's `valid_before` suggests. A refused or abandoned authorization stays live on chain until it expires, and cancelling it needs gas the stealth address does not have.
- **Hook.** With no hook, `hookData` is empty. With one, it is your pinned `announceHook`, is not the recipient, and `hookData` is the canonical scheme-1 encoding over an on-curve ephemeral key (otherwise the forwarded payout cannot be scanned).
- **Destinations.** The recipient is not zero, the token or the sweeper (each would strand the funds or revert).
- **Chain and contract.** The token domain's `verifyingContract` must be `terms.token`, and its `chainId` is the chain hashed into the nonce and the one the pin is read for. `SweepTerms` is signed under `{StealthSweeper, 1, chainId, sweeper}`; the permit's `spender` is the sweeper.
- **Nonces come from chain.** `sweepPermit` needs the token's `nonces(from)` (`permitNonce`) and the sweeper's `permitNonces(from)` (`termsNonce`). Identical terms give an identical 3009 nonce, so a second payout to the same `P'` needs different terms (a new `validBefore` does not change the nonce; a different fee cap or recipient does).
- `sweep3009RequestBody` and `sweepPermitRequestBody` build the `POST /xochi/claim/sweep` body. Graded against `@xochi/spec` `sweep/*.json`.
