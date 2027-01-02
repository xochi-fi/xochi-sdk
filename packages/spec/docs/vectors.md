# Vector sets: contents and authority

## Contents

- **`SPEC.md`**: the normative document. EIP-712 signing (ERC-3009, Permit2, XochiIntent) and fee
  construction are pinned by the vectors below; the HTTP surface by `wire/openapi.json`.
- **`SOLVER-RFC.md`**: maker-side sealed-bid RFQ (SPEC §7). Versions independently (`- **RFC
version:**` header); makers gate on `SOLVER_RFC_VERSION` from `@xochi/solver-sdk`.
- **`ESCROW-RFC.md`**: non-custodial escrow (`orderId` preimage, `OpenAuth`, proof-of-fill).
  `[RESERVED]` and inert.
- **`PASSKEY-RECIPIENT.md`**: **APPROVED** passkey recipients (xochi-sdk#155; product-owner
  sign-off 2026-11-09). Covers the WebAuthn PRF key derivation, the WebAuthn parameters and
  refusals, the `PKW1` wrapped import, the passkey `BackupPersistenceAck` mode, the threat model and
  the PRF support matrix. Approval does not authorize deployment: passkey claims remain default-off
  until every CSP and host rollout prerequisite in §6 is satisfied. Its vectors are the `passkey`
  section of `conformance/shielded-recipient.json`.
- **`conformance/conformance.json`** + `schema.json`: 45 signing vectors (9 erc3009, 19 permit2, 17
  xochi) with inputs and `expected_{signer,digest,signature,signed_object}`.
- **`conformance/solver-bid-v2.json`** + `.schema.json`: SolverBid v2 sealing (SOLVER-RFC §5.1).
- **`conformance/{order-id,open-auth,dest-blinding,fill-salt,fill-auth,fill-attestation,slash-attestation,fill-acceptance}.json`**
  (+ `.schema.json`): escrow vectors (ESCROW-RFC, SOLVER-RFC §5.3). Public test keys only.
- **`conformance/xsp.json`** + `.schema.json`: Xochi Settlement Protocol digests (ESCROW-RFC §13).
- **`conformance/capability-routes.json`** + `.schema.json`: the producer's
  ordered typed-route examples. Riddler keeps a byte-identical fixture and
  asserts its capability derivation against the decoded routes.
- **`conformance/capability-routes-v2.json`**, **`quote-guarantee.json`**, **`mandate-binding.json`**,
  **`asset-ids.json`**, **`route-cost.json`**, **`long-tail-seller.json`**, **`http-cases.json`**
  (+ `.schema.json`): the SPEC 0.15 route contract (SPEC §8.5). V1: the 0.14 and 0.15
  `/capabilities` documents of one deploy, the frozen legacy route classes and route-parsing cases;
  V2: firm and preview acceptance; V3: RouteMandate v2 binding; V4: signed asset-id spelling,
  XochiIntent struct hashes and BTC/SOL recipient equality; V5: `route_cost` / `market_impact`; the
  long-tail Permit2 seller binding; H1-H8 plus H1b and H1c: the public HTTP cases (SPEC 0.18 adds
  H1b, the long-tail private-mode refusal precedence with one pinned deploy state per case, and
  H1c, the accepted long-tail stealth preview, and H7, no pull without a fill; H1 is now provider
  routes only; the `long-tail-*` quote cases pin `execution_order` and `min_sale_proceeds`; SPEC 0.19
  adds the `long-tail-shielded-*` quote cases and the H7 `atomic-sale-shielded-*` scenarios; H8
  is the venue's `pull_nonce_spent` execute refusal, §3.5). Public test key
  #0; seller and solver addresses are fixtures.
- **`conformance/atomic-sale-order-id.json`** + `.schema.json`: the SPEC 0.19 §2.3 `atomic_sale`
  Permit2 witness `orderId` and the firm long-tail client checks around it (`order_id_mismatch`,
  `atomic_sale_terms_invalid`, `proceeds_token_unlisted`, the proceeds floor
  `proceeds_symbol_mismatch` / `proceeds_below_payout` and the 0.18 terms), as whole quotes with
  the caller's context (its `token_registry` included). Its `anchors` are Riddler's Solidity-authored `orderIdOf` values, which the
  generator (ethers only) recomputes and stops on; `@xochi/signer` holds its own computation to the
  same Riddler file and grades every case. Seller addresses are Riddler fixtures.
- **`conformance/shielded.json`** + `.schema.json`: shielded settlement contract v1 typed encodings
  (xochi `docs/planning/shielded-execution.md` §7): NetworkIdentity, the salted `Domain (binding)` /
  `Domain (terms)`, RecipientBinding digests with source-wallet signatures (public test keys),
  and the Aztec `bytes32` / amount refusals. Inert: shielded settlement is not live.
- **`conformance/shielded-terms.json`** + `.schema.json`: **PROPOSED** typed encodings of the
  D7 amendment (Riddler#1296): `ShieldedTermsV1` (§7 SignedTerms + `rail` + `feePayer`), the
  non-signable `ShieldedPreviewV1`, and `CorridorManifestV1` (whose `hashStruct` is
  `manifestDigest`), with signatures from public test keys and single-member refusals. Every
  choice §7 does not spell is listed in its `proposed` array. Inert.
- **`conformance/shielded-terms-v2.json`** + `.schema.json`: **APPROVED** (owner sign-off,
  xochi-sdk#507) typed encodings of the
  solver-funded source (SPEC 0.18 §5.1): `ShieldedTermsV2` (V1 + `sourceKind`, `sourceFunder`,
  `originChainId`, `originRef`, `refundToken`, `refundTokenDecimals`), the non-signable
  `ShieldedPreviewV2` (without `originRef`) and
  `CorridorManifestV2` (V1 + `sourceKind`, `sourceFunder`; revision 3 on), with signatures from
  public test key #0 and refusals; a `solver_funded` refund is the quote's `min_sale_proceeds` (a floor),
  and (SPEC 0.19) a client sanity cap holds its `settlementServiceDeadline` to the signing
  clock + 86400 - the refund margin (`settlement_deadline_too_far`; refusal and `accepts` context
  `now`, inclusive at the cap; no digest moves). The
  V1 types and `shielded-terms.json` do not move. Inert while §5.1 holds shielded reserved.
- **`conformance/shielded-recipient.json`** + `.schema.json`: the recipient-side encodings:
  `descriptorDigest`, stock `SchnorrAccount` address derivation
  for pinned Aztec 5.2.0 and `@aztec-labs` 6.0.0, the recipient message wide reduction,
  recipient Schnorr signatures, and approved `BackupPersistenceAck`, `SenderRegistrationAck`,
  `PaymentReceiptAck`, and `TokenRegistrationAck` contracts. Its `oxideToken` section records
  the OxideToken immutables hash, OXDAI vector, and corridors that require the acknowledgement
  (xochi#753). The enrollment acknowledgements reuse the named binding's exact
  nonce and expiry; a payment receipt uses its own receipt challenge. Its **APPROVED** `passkey`
  section (`PASSKEY-RECIPIENT.md`; product-owner sign-off 2026-11-09) pins the passkey derivation,
  the passkey backup commitment and a passkey-mode acknowledgement with the verifier's verdicts.
  TEST ONLY keys.
- **`conformance/shielded-readiness.json`** + `.schema.json`: the pxe-bridge readiness
  attestations (`Membership`, `RecipientDeployment`, `RootUpdate`) under the
  `Xochi Shielded Readiness` domain, with replay and record-parse refusals. Public test key.
- **`conformance/token-permit.json`** + `.schema.json` cover the four token permit forms,
  exact and unlimited approval to Permit2 and four invalid signatures (§3.10).
- **`conformance/claim-sweep.json`** + `.schema.json`: the full stealth sweep and the
  full-balance claim (Riddler item 535, PROVISIONAL): the `action: "sweep"` ownership proof (the
  v2 claim-prepare challenge), `executeBatch` sweeps against `sweep.calls` and the client's own
  live balances with the verifier's verdict and refusal code, and `fullBalance` claims (ERC-20
  and native). Public test key only.
- **`conformance/stealth.json`** + `.schema.json`: ERC-5564 key derivation (`derive_keys`) and
  generation (`generate`), SPEC §2.4. The vectors are `@xochi/signer`'s `stealth_vectors.json`
  (pinned since 6da48e4b); Riddler's vendored copy carries the same `vectors`. TEST signatures only.
- **`conformance/stealth-7702.json`** + `.schema.json`: `eip7702` payouts (SPEC §2.4, §2.5):
  57-byte ERC-5564 scheme-1 metadata, `address(P')` matching (including a view-tag collision),
  the restealth destination `P''`, and the EIP-7702 authorization digest on 8453, 42161, 84532
  and 1, signed by a vector `p'`. TEST keys only.
- **`conformance/stealth-identity.json`** + `.schema.json`: Stealth identity v2. A 32-byte master
  secret to the ERC-8441 128-byte keygen seed (HKDF-SHA-256 under Xochi's labels; ERC-8441 fixes
  only the seed), the scheme 1 keys and meta-address, and the ERC-8441 encapsulation key and
  meta-address for ML-KEM-768 and ML-KEM-1024 from the same `(d, z)`. `parameter_set` is the one
  ERC-8441 names at `erc8441_revision`. Generated with noble directly, never with
  `@xochi/signer`, whose tests also hold its keygen to ERC-8441's own vectors and ML-KEM to NIST
  ACVP. TEST secrets only.
- **`conformance/userop-eip7702.json`** + `.schema.json`: EntryPoint v0.8 userOpHash for EIP-7702
  senders, re-homed from Riddler's `erc4337_v08_eip7702_multichain.json` (its six cases
  byte-identical, plus Arbitrum One). TEST key only.
- **`fee/vectors.json`**, **`fee/schedule.json`**, **`fee/schema.json`**: 16 fee vectors (SPEC §4),
  the rate schedule, and the `fee_breakdown` schema.
- **`erc8262/provider-discovery.schema.json`**, **`erc8262/provider-evidence.schema.json`**: the
  ERC-8262 provider protocol (SPEC §10), the documents a provider serves at
  `/.well-known/erc8262-provider.json` and `/v1/erc8262/evidence/{evidenceId}`.
  **`erc8262/vectors.json`** + `vectors.schema.json`: native and gateway fixtures, schema
  rejections, evaluation and quorum cases. Fixture addresses only.
  **`erc8262/bundle-vectors.json`** + `bundle-vectors.schema.json`: proof-bundle vectors
  (provider output, public-input words, Oracle-decoded fields): one chain-agnostic 0x04 case,
  and 0x07 / 0x09 on 84532 and 11155111. Test keys and illustrative addresses only.
- **`sweep/stealth_sweep_3009.json`**, **`stealth_sweep_terms.json`**, **`stealth_sweep_announce_hook.json`**
  (+ `.schema.json`): StealthSweeper claims (SPEC §2.7, Riddler item 417): the `sweep3009` nonce and
  the token-domain `ReceiveWithAuthorization` it rides in, the sweeper-domain `SweepTerms` of
  `sweepPermit`, and the AnnounceHook `hookData` and ERC-5564 metadata. Public test keys only.
- **`wire/openapi.json`** + **`wire/openapi.sha256`**: the served `/xochi/openapi.json`
  (reformatted) and its digest, plus the differ `wire/compare.mjs`; see
  [`wire/README.md`](../wire/README.md).

## Per-set authority

A changed vector is a wire change. Never regenerate one to make a check pass.

- **`conformance.json`** is the byte-equality contract with `raxol_payments` (ExUnit reads it
  verbatim). Any change to `@xochi/signer`'s `signing.ts` / `xochi-signing.ts` or to
  `packages/reference/src/config.ts` regenerates it
  (`npm run generate:conformance -w @xochi/spec`) in the same PR; a stale fixture silently
  breaks `raxol_payments`. Tron is never in the generator's chain
  lists: the client signs on the EVM source only.
- **`solver-bid-v2.json`** pins SolverBid v2 (SOLVER-RFC §5.1: struct, `RiddlerSolver`/`2`
  domain with no `chainId` and no `verifyingContract`, typehash, domain separator, canonical
  decimal `output`, absolute `validUntilMs`). Drift silently rejects every honest bid; an
  `rfcVersion` skew moves no digest, so its guard is the pre-bid check (SOLVER-RFC §12).
  `npm run generate:solver-bid-v2 -w @xochi/spec` lands in lockstep with the server.
- **`capability-routes.json`** mirrors Riddler's producer fixture byte-for-byte.
  Riddler's live pair, chain, token and settlement gates are authoritative; the
  vector pins their deterministic capability serialization and the SDK parser
  consumes the same bytes. Neither side keeps an independent route allowlist.
- **The route-contract sets** are generated here (`npm run generate:route-contract -w @xochi/spec`)
  and vendored by Riddler under `test/support/vectors/`. Their verdicts and numbers are written in
  the generator as data from SPEC 0.15; only EIP-712 hashes and signatures are computed, with ethers
  and without `@xochi/signer`. The runner `test/route-contract.test.ts` grades them with its own
  evaluator (bech32/bech32m and base58 decoders included). `capability-routes-v2.json` reads the 0.14
  document from `capability-routes.json` by reference, so that file stays byte-identical. The
  `legacy_route_classes` table is frozen from Riddler's 0.14 producer (master `5c6becd6a`): a class
  that changes is a new spec version. V1 tests full selectable endpoints: the runner checks that
  every accepted row resolves in its document's `chains[]` and `tokens[]`, after merging a partial
  case document over its version's base endpoints (the file's `composition` field). Each case marks
  its rows' network class (`row_networks`) and gives producer validity (`expected.routes`) and
  mainnet-picker selection (`expected.mainnet_picker.routes`) separately. V3 starts from
  item 314's own signed RouteMandate v2 vector, vendored from `raxol_payments`.
- **`atomic-sale-order-id.json`** is generated here (`npm run generate:atomic-sale -w @xochi/spec`)
  and vendored by Riddler. Its anchors are the AtomicSeller contract's own values, so the encoding's
  authority is the contract: a change is a new `ORDER_TAG` version on both sides, never an edit
  here. Verdicts are data from SPEC §2.3.
- **`shielded.json`** is generated here and vendored inbound by Riddler and the Xochi Worker, which
  never compute their own expectations (§7 "Vector authority"). Its generator derives every value
  from §7's literals with ethers primitives and imports nothing from `@xochi/signer`, whose
  `shielded.ts` is tested against the committed file;
  `npm run generate:shielded -w @xochi/spec` regenerates it,
  and only an edit to §7 may change it: its approved encodings fix the vectors, refusals and
  values, and what it leaves open fixes `open`. Network, corridor and Aztec values are fixtures.
  It holds no vector for what §7 leaves open (ShieldedTermsV1, manifestDigest); its `open`
  array names each one.
- **`shielded-terms.json`** is generated here
  (`npm run generate:shielded-terms -w @xochi/spec`) by the same
  rules as `shielded.json`, and stays `status: "PROPOSED"` until the product owner approves its
  `proposed` items into §7. It is the only vector set for the terms, preview and manifest
  digests; Riddler vendors it behind a default-off preview flag and never computes its own
  expectation. **`shielded-terms-v2.json`** comes from the same generator under the same rules
  for the V2 types (`status: "APPROVED"`, its `decided` array the owner's decisions); a run never
  changes `shielded-terms.json`.
- **The stealth sets** (`stealth.json`, `stealth-7702.json`, `userop-eip7702.json`) are generated
  here (`npm run generate:stealth -w @xochi/spec`) with `@noble/curves`, ethers `keccak256` and viem,
  and import nothing from `@xochi/signer`, whose stealth and ERC-4337 helpers are tested against
  them. Riddler and the Xochi client vendor them and never compute their own expectation. The
  restealth derivation is permanent once used.
- **`stealth-identity.json`** is generated here (`npm run generate:stealth-identity -w @xochi/spec`)
  with `@noble/hashes`, `@noble/curves` and `@noble/post-quantum`, importing nothing from
  `@xochi/signer`, whose `stealth-identity.ts` is tested against it. Its derivation is Xochi's, so
  this file is the authority for it; a change is a new identity version, never an edit, because
  every v2 identity's keys follow from it. When ERC-8441 changes its parameter set, the signer's
  `STEALTH_V2_ML_KEM` and `ERC8441_REVISION` move together with a regenerated file; the master
  secret and the 128-byte seed do not change.
- **`token-permit.json`** is generated offline with ethers and public test keys
  (`npm run generate:token-permit -w @xochi/spec`), independently of `@xochi/signer`.
- **`claim-sweep.json`** is generated here (`npm run generate:claim-sweep -w @xochi/spec`) with
  ethers and viem, importing nothing from `@xochi/signer`, whose `claim-verify.ts` is tested
  against it. Its `proofs` mirror a challenge Riddler is authoritative for: once Riddler's
  `/xochi/vectors/claim-prepare-proof.json` carries sweep cases and is re-vendored into
  `@xochi/signer`, the two must agree.
- **The sweep sets** (`sweep/*.json`) are generated here (`npm run generate:sweep -w @xochi/spec`)
  with ethers only, importing nothing from `@xochi/signer`, whose `stealth-sweep.ts` is tested
  against them. They moved from Riddler (`contracts/stealth-sweeper/vectors/generate.mjs`, #1602),
  and the first generation here is byte-identical to Riddler's committed files (sha256s in the
  generator's header), `description` strings included; Riddler re-vendors them from here. Riddler's
  Solidity `SweepVectors.t.sol` and Elixir `StealthSweep.Hashes` grade against the same bytes.
- **`shielded-recipient.json`** and **`shielded-readiness.json`** follow the same rules and are
  vendored by Riddler, the Worker and pxe-bridge (pxe-bridge#50 recomputes the descriptor digest
  it attests over). `npm run generate:shielded -w @xochi/spec` regenerates all three shielded
  files in order
  (readiness reads the recipient file). The recipient file's Aztec-specific values (class ids,
  selector, separators, derivation intermediates, addresses) are held to the real SDKs,
  exact-pinned, and its Schnorr verdicts to each SDK line's bb.js `Schnorr.verifySignature`
  (the `SchnorrAccount` circuit itself is not executed), by `aztec-crosscheck/` (its own package
  and lockfile, CI job `aztec-crosscheck`; `npm run crosscheck:aztec -w @xochi/spec`), so an
  equality there is
  never between two copies of this repo's own code. Its `acknowledgements` section is approved
  protocol bytes: changing a member, type, purpose or ordering requires a new primary
  type/version. `backupFormatId` is exactly
  `keccak256(UTF8("xochi.shielded.backup-format.v1"))` (sealed file) or, in passkey mode,
  `keccak256(UTF8("xochi.shielded.backup-format.passkey.v1"))`; a verifier that names no format
  accepts only the first. The verifiers (`verifyRecipientAck`,
  `verifyReadinessRecord`) and what their callers must supply are `@xochi/signer`'s: its
  `docs/checks.md`, "Shielded recipient and readiness".
  A caller accepting an acknowledgement MUST atomically commit replay-key consumption with the
  application acceptance/result, or persist an exact-request durable idempotent result with the
  consumption and return it on retry; committing the consumed key alone is forbidden.
- **`fee/*`** mirrors `Riddler.Integrations.Xochi.FeePolicy` in lockstep: the schedule is
  `fee/schedule.json`, the rules SPEC §4. A schedule change lands on both sides and regenerates
  the vectors (`npm run generate:fee -w @xochi/spec`, from `@xochi/client`'s built
  `FEE_SCHEDULE`).
