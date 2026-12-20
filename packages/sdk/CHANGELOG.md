# Changelog

All notable changes to `@xochi/sdk` are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.11.1] - 2026-12-20

### Added

- `VerifierAddressRevokedError`: `decodeContractError` names the router's `VerifierAddressRevoked(proofType, verifier)`, which `verifyProofAtVersion` raises on ERC-8262 routers built from `d7186ab` or later for a version whose verifier address was revoked under another version.

### Changed

- `ERC8262Verifier.isVersionRevoked` docstring: on ERC-8262 routers built from `d7186ab` or later it is also true for a version whose verifier address was revoked; older routers, including the deployed v4 routers, report the version only.

## [0.11.0] - 2026-12-14

### Added

- XIP-2 (xochi-fi/XIPs#10 at `2f2ec62`, "Split Settlement Execution Controls"): `DEFAULT_OVERHEAD_GAS` and `type OverheadGas`, the overhead table (whole-transaction gas at ERC-8262 main `78eab2c`, #73 + #76, `forge test --isolate`; `submitCompliance` 3,231,000 / 3,310,000 / 3,461,000 for 0x01 / 0x07 / 0x09, `submitPattern` 2,973,000, `registerTrade` 146,000, `recordSubSettlement` 186,000 (the highest mean per leg), `finalizeTrade` 99,000 + 11,300 per leg; `overhead(N) = 3,218,000 + 3,428,300 * N` for 0x01 legs, `3,218,000 + 3,658,300 * N` for 0x09, 2 <= N <= 16; one leg: `submitCompliance` alone; supersedes XIPs#9 `f3867e2`'s `38dd577` table), overridable through `VenueConstraints.overheadGas`. `ExecutionPlan` gains `jurisdictionId`, `estimatedGas` (whole trade, gas units), `venueBudget` (the venue gas left after the overhead, where a re-plan starts) and `referenceOut`, from a new optional sixth `planExecution` argument; `plan.config` is a `ResolvedExecutionConfig` with the leg proof type resolved.
- `ExecutionConfig.legProofType` (0x01, 0x07 or 0x09; default 0x09 in US, SG and UAE, 0x01 elsewhere) and `legSigners` (0x09: the M provider signatures each leg carries; default the jurisdiction's floor). `proveLeg(prover, plan, legInput)` and `type LegProofType` / `LegProofInput`: prove one leg just before its submission, after re-checking the jurisdiction and the input's proof type, jurisdiction and M against the plan.
- `ExecutionConfig.settlementRegistry` (default the zero address): the deployment's `contracts.SettlementRegistry`.
- `ExecutionConfig.maxTotalDeviationBps` (default 100) and `checkTotalDeviation(plan, received, quote)`: before each leg, whether the cumulative shortfall against `referenceOut`, the leg's quote included, stays within the bound; when it does not, stop submitting legs. Disabled (always `true`) for a plan without `referenceOut`.
- `MAX_DIFFUSION_WINDOW` (601,200 s: the registry's 7-day `TRADE_TTL` minus the Oracle's 1-hour `MAX_PROOF_AGE`).
- `SettlementRegistryClient.registerPlan(plan)`: registers an execution plan's trade under the plan's jurisdiction, waits for it and returns `{ hash, tradeId }` with the id from the registry's `TradeRegistered` event, which later registry calls use; a one-leg plan sends nothing and returns `undefined` (the registry refuses `subTradeCount < 2`). It refuses a plan made for another registry, and one of more than 16 legs.
- `MAX_SUB_TRADES` (16): the registry's leg cap, the pattern circuit's capacity.
- `SettlementRegistryClient.legStatus(tradeId, oracle)` (`type LegStatus`): a trade's recorded legs at one block, with `readAt`, `complete`, `expired`, the `revoked` legs and `readyToFinalize`. Liveness is revocation only (`isAttestationRevoked`): a leg's 24-hour attestation expiring is expected inside a multi-day trade, so `isAttestationValid` is never read.
- ERC-8262 main (`78eab2c`: #73 `b988755`, the XIP-1 target registry, and #76): `SETTLEMENT_REGISTRY_TARGET_ABI` carries every registry entry the pinned registry lacks or changed (`registerTrade` returning the trade id, twelve-field `getSettlement`, `abandonTrade`, `markBlocked`, `canAbandon`, `unprovableCause`, `legProofTrade`, `computeTradeId`, the `TradeAbandonedUnprovable` and `TradeMarkedBlocked` events, and the errors `withDecodedErrors` now names, including `TradeUnprovable`, `ClosingBlockedTransiently` and `ClosingNotBlocked`), and `ORACLE_TARGET_ABI` / `VERIFIER_TARGET_ABI` the Oracle and router entries the registry depends on (`resumeCount`, `invalidationCount`, `revocationCount`, `jurisdictionReportingThreshold`, the per-jurisdiction `registerReportingThreshold`). CI builds ERC-8262 main beside the pinned commit and holds them to it entry by entry (`test/abi-target-drift.test.ts`). `getSettlement(tradeId, blockNumber?)` returns `lastSettledAt`, `reportingThreshold` and `abandoned` from such a registry (`undefined` from one without them).
- XIP-1 L7 and L8 on that registry: `UNPROVABLE_CAUSE` (1 revoked leg, 2 threshold revoked, 3 PATTERN refused), `SettlementRegistryClient.abandonTrade(tradeId)` (L7: no proof; causes 1-3 per the registry's `canAbandon`), `markBlocked(tradeId, options?)` and `markIfBlocked(tradeId, oracle, policy?)` (the L8 keeper duty, bounded so a keeper can poll every block: a first mark when a cause is seen before `expiresAt`, one after each resume while it holds, one when re-marking moves `expiresAt` by at least `MarkPolicy.extensionStep` (default a day), and one seal of an open abandon, for any cause, past `expiresAt`; earlier marks come from the trade's `TradeMarkedBlocked` logs from `MarkPolicy.fromBlock` (default the trade's `createdAt` block, searched back from the latest block so a history-expired node serves it), read in pages of at most `MarkPolicy.maxLogRange` blocks (default 5,000; a page the RPC refuses for its range or result size, by its message, never a bare -32005 or a rate limit, is retried in halves down to `MarkPolicy.minLogRange`, default `maxLogRange / 64`, per trade, doubling back after 8 pages served; Alchemy's "Log response size exceeded" counts as a range cap; each page read is kept, so a failed scan resumes where it stopped; `MarkPolicy.maxLogPages` caps the requests of one poll, spreading a long first scan over polls; a `createdAt` search block read is retried once, and one near the head that still fails makes the poll's logs unreadable instead of moving the scan to the head) and cached only `MarkPolicy.confirmations` deep (default 64), so a mark or seal a reorg removes is due again; a mark whose epoch the node cannot serve takes the epoch of a known mark with the same `blockedSince`, forgotten when a reorg removes `markIfBlocked`'s own mark; logs that cannot be read make the duty due instead of throwing; `markIfBlocked` sends with 20% gas over the estimate (at least 150,000), waits for the receipt and returns `MarkBlockedResult` from the log, or throws `TransactionRevertedError`; an overlapping call for the same trade on one client sends nothing; an invalid `MarkPolicy`, e.g. `extensionStep` outside 1 to `TRADE_TTL_SECONDS`, a `minLogRange` outside 1 to `maxLogRange` or a `maxLogPages` that is not an integer of at least 1, throws `RangeError`), `canAbandon`, `unprovableCause` and `legProofTrade`. `abandonTrade` and `markBlocked` throw `UnsupportedRegistryError` before sending on a registry without them. `legStatus(tradeId, oracle, policy?)` reports `abandoned`, `unprovableCause`, `canAbandonWithoutProof` and `abandonCause` (the registry's `canAbandon`, so an expired or sealed trade can still be abandoned), `markBlockedDue` and `markBlockedReason`, reads revocations at its block (`ERC8262Oracle.isAttestationRevoked(proofHash, blockNumber?)`); `readyToFinalize` also needs no L7 cause. Typed errors `TradeUnprovableError`, `ClosingBlockedTransientlyError`, `ClosingNotBlockedError`, `TransactionRevertedError`, `UnsupportedRegistryError`. `ORACLE_ABI` gains `verifier()`. `TRADE_TTL_SECONDS` and `MAX_TRADE_LIFETIME_SECONDS` (90 days): `markBlocked` can move `expiresAt` past `createdAt + 14 days`, so the client never assumes a maximum.

### Changed

- **Breaking:** peer dependency `viem` is `^2.22.12` (was `^2.0.0`): the error decoder reads `ContractFunctionRevertedError.raw` (viem 2.22.12) to name a target registry error raised by a call sent with the pinned ABI, such as `TradeUnprovable` from `recordSubSettlement`; older viem surfaced it as `UnknownRevert`.
- **Breaking:** `ExecutionConfig.maxGasBudget` is renamed `maxGasUnits` and now covers the whole trade, including `registerTrade`, every leg's `submitCompliance` and `recordSubSettlement`, the pattern proof and `finalizeTrade`, not only venue gas. Raise a budget by the trade overhead when migrating (`plan.estimatedGas` with `maxGasUnits: 0n` gives the whole estimate). `planExecution` refuses a config still carrying `maxGasBudget`, any other key `ExecutionConfig` lacks, and a `maxGasUnits` that does not cover the overhead.
- **Breaking:** `assignVenues` requires every `gasEstimates` value, listed venue or not, to be a bigint > 0, and its venue budget to be >= 0. It reserves the cheapest qualified venue for every leg still to place, so it throws if and only if no assignment fits the budget (5 legs at 900,000 venue gas: 1 shielded + 4 public, where it threw before). An assignment the previous router found is unchanged.
- **Breaking:** `provePlan(prover, plan, baseInput)` takes a `ComplianceInput` only and refuses, before proving anything, a `RiskScoreInput` (the registry rejects 0x02 legs), a plan whose `legProofType` is not 0x01 (every US, SG and UAE plan: the Oracle refuses 0x01 there) and a plan with `diffusionWindow > 0` (the Oracle refuses a proof older than `MAX_PROOF_AGE`, 1 hour). Prove such legs with `proveLeg` just before submitting each.
- **Breaking:** `planSplit` (and so `planExecution`) caps `maxSubTrades` at `MAX_SUB_TRADES` (16), not 100, and refuses a non-integer: one pattern proof analyses at most 16 legs, and the registry reverts `InvalidSubTradeCount` above it.
- **Breaking:** `planExecution` throws `MultiProviderRequiredError` for 0x01 / 0x07 legs in US, SG and UAE, split or not (the Oracle reverts them), and an error for a `legSigners` below the jurisdiction's floor or above 5. A plan of two or more legs needs a non-zero `settlementRegistry`, so on a chain without a registry (mainnet) only one-leg plans are accepted. `planExecution` also refuses `diffusionWindow` above `MAX_DIFFUSION_WINDOW` or not finite, and a `maxSlippagePerSubTrade` or `maxTotalDeviationBps` that is not an integer in [1, 10000].

## [0.10.0] - 2026-12-08

### Added

- `configProviders(deployment)`: the deployment's providers inside `providerConfig.providerIds`, the only ones that sign 0x07 / 0x09 signals and the N of an M-of-N. A provider registered on the Oracle outside the config (0x04 only, e.g. World ID's provider 4) is never among them.

### Changed

- `ProofBundler.complianceSigned` and `complianceMultiSigned` require each signer's `signer_pubkey_hash` to be a config provider's (`configProviders`), not just listed in the deployment; the refusal reads `... is not registered in the chain N deployment config`.

## [0.9.0] - 2026-12-08

### Changed

- The published address files (`deployments.published.ts`) for Base Sepolia (84532) and Ethereum Sepolia (11155111) move from `erc8262-testnet-v2` to `erc8262-testnet-v4`, the deploy of ERC-8262 `audit-candidate-1` (`9e62ca8`, records from ERC-8262 `b44215b`): Oracle `0x8d4C0fE05503Fb2e693bC315fe617BB675A10557`, router `0xeD7Af3a201343feC15DBca96D974C8c5DC41ACD0`. `getDeployment` returns v4 for both chains, whose Oracle emits the post-#54 `ComplianceVerified` this release parses.
- Toolchain: `@aztec/bb.js` 4.0.0-nightly.20260120 is replaced by `@aztec-foundation/bb.js` 6.0.0 (the package was renamed), and `@noir-lang/noir_js` moves from 1.0.0-beta.19 to 1.0.0. The bundled circuits are recompiled with nargo 1.0.0 (`EXPECTED_NOIR_VERSION` is `1.0.0`), matching ERC-8262's regenerated bb 6.0.0 verifiers; circuit artifacts from nargo 1.0.0-beta.20 are refused. `assertCompatibleNoirVersion` matches the exact release (`1.0.0`, optionally `+<commit>`) instead of a prefix, so `1.0.0-beta.20+<commit>` no longer passes, and it refuses an artifact with no `noir_version` (it skipped the check before). `isCompatibleNoirVersion` is exported for the same test. Public inputs and Pedersen outputs are unchanged.
- `ORACLE_ABI` carries `RevokedCredentialRoot(bytes32 root)`, which the next ERC-8262 Oracle reverts with for a revoked credential root (it reverted `CredentialRootExpired` before).
- **Breaking (event parsing):** `ORACLE_ABI` follows the ERC-8262 audit-candidate Oracle (#54). `ComplianceVerified` gains `uint8 proofType` (unindexed, last), so its topic0 is `0x6efccb613618b5c29638ca934c9d9e0ade87e91a584e0180210fa5caa3f28531` (was `0xe12796e5...`), and `AttestationInvalidated(bytes32 indexed proofHash, address indexed subject)` is added; `IERC8262Oracle`'s interfaceId is `0x7eaed86a`. `ERC8262Oracle.submitBatch` decodes the event from the Oracle's own logs (another contract's `ComplianceVerified` is ignored) and returns `submissions[i].proofType` (typed `ProofType`). Event parsing now expects the post-#54 Oracle. When the batch has landed but its receipt does not decode as expected, `submitBatch` throws a `BatchReceiptError` subclass carrying `txHash` and what it decoded, since the proofs are recorded: `OracleEventVersionError` (`proofHashes` from the legacy logs' `topics[3]`) against a pre-#54 Oracle such as the published v2 deployments, `BatchProofTypeMismatchError` (`expectedProofType`, `events`) when a recorded `proofType` differs from the submitted one, and `BatchEventCountError` (`expected`, `events`) when the event count differs from the sub-trade count. Each threw a plain `Error` (losing the proof hashes) before.
- `parseDeployment` accepts `contracts.SettlementRegistry` = `address(0)`: ERC-8262 #62 makes the registry opt-in per chain, and a chain without one records the zero address (it was refused as non-zero). `SettlementRegistryClient` refuses the zero address with `SettlementRegistry not deployed on chain N`. The published testnet files keep a real registry.

## [0.8.0] - 2026-12-07

### Added

- Typed errors for the four errors the v2 Oracle (ERC-8262 #47) adds, in `ORACLE_ABI` and decoded by `withDecodedErrors`: `MultiProviderRequiredError` (`jurisdictionId`, `proofType`, `floor`: a single-provider 0x01 / 0x07 proof where the jurisdiction's multi-provider floor is above 1, i.e. US, SG and UAE), `InvalidProviderSetHashError` (`configHash`, `providerSetHash`: a set not bound to the proof's config), `SignerProviderNotInConfigError` (`providerId`, `configHash`) and `ProviderSetPermanentlyRevokedError`. `ORACLE_ABI` also carries `registerProviderSetHash`, `revokeProviderSetHash`, `isValidProviderSetHash`, `isRevokedProviderSetHash` and the `ProviderSetHashRegistered` / `ProviderSetHashRevoked` events; `ERC8262Oracle` reads the two views.
- `deploymentBindsProviderSet(deployment, providerSetHash)`: whether a schema-2 address file lists the set (`undefined` for schema 1, which records none).

### Changed

- **Breaking:** schema-2 `providerConfig.providerSetHashes` is `{ hash, label }[]`, the shape ERC-8262's `RecordDeployment.s.sol` writes (e.g. `providers-1-2-3-canonical`). 0.7.0 parsed it as a bare `bytes32[]` and so refused every real schema-2 file.
- Published address files synced from ERC-8262 main `01b5ccb` (#49): 84532 and 11155111 carry the `erc8262-testnet-v2` deployment, schema 2 (Oracle `0x88CC9cd6C5df1E83f1629052d4E6610E9A4D4a18` on both chains, deployed from `23f7b98`; config `0x18574f...8405` binds `provider-1-single` `0x14b6...94b2` and the canonical 0x09 set `0x1e31...6f5b`). The v2 Oracle refuses a proof whose `provider_set_hash` is not bound to its config, and single-provider 0x01 / 0x07 in US, SG and UAE.
- `ProofBundler.complianceSigned` refuses a 0x07 request for a jurisdiction whose multi-provider floor is above 1 (US, SG, UAE) with `MultiProviderRequiredError` before proving, and `submitBundle` refuses such a 0x07 bundle before sending. On a schema-2 deployment `complianceSigned` and `complianceMultiSigned` also refuse, before proving, a `providerSetHash` the deployment does not bind to its config.

## [0.7.0] - 2026-12-06

### Added

- `parseDeployment` reads ERC-8262 address-file schema version 2 (`providerConfig.providerSetHashes`, the provider sets the Oracle binds to the config) and still accepts version 1 without it. `DEPLOYMENT_SCHEMA_VERSION` is 2; `SUPPORTED_DEPLOYMENT_SCHEMA_VERSIONS` lists both.
- `computeProviderSetHash`, `computeConfigHash` and `canonicalProviderSetHash` (a config's provider expansion slotted with its own weights; the testnet config's `{1, 2, 3}` set is `0x1e31...6f5b`), held to ERC-8262's registered values by `test/provider-set.test.ts`.

### Changed

- Published address files synced from ERC-8262 main `3ca796a` (#48): providers 1, 2 and 3 on 84532 and 11155111 now name their hosted signer keys (credential signers `0x2d14898c...`, `0xF427B454...`, `0x98daE275...`; pubkey hashes `0x304c6649...`, `0x04956ec8...`, `0x02773061...`) and provider 1's hosted publisher. With the old copy `ProofBundler` refused every current provider key and accepted provider 2 and 3 keys that are now revoked on-chain.

## [0.6.0] - 2026-12-05

### Added

- Deployment config: `parseDeployment(json, expectedChainId)` (zod, ERC-8262 `deployments/<chainId>.json` schema version 1 as `RecordDeployment.s.sol` writes it; refuses any chain outside `SUPPORTED_DEPLOYMENT_CHAIN_IDS`, 84532, 11155111 and local 31337), `getDeployment` over a vendored copy (`DeploymentNotPublishedError` until ERC-8262 publishes a chain; Base Sepolia 84532 and Ethereum Sepolia 11155111, Base 8453 stays unpublished), `deploymentProvider`, `DEPLOYMENT_CHAIN_IDS`, and the light `@xochi/sdk/deployments` subpath. `scripts/sync-deployments.mjs` vendors the files; a drift test holds them to ERC-8262.
- `CredentialTree`, `computeCredentialHash`, `credentialLeaf`: the 0x04 credential tree, matching the attestation circuit's own test vector.
- `ProofBundler` (`attestation`, `complianceSigned`, `complianceMultiSigned`) and `submitBundle`: submit-ready 0x04 / 0x07 / 0x09 bundles bound to a deployment's chain and Oracle, refusing unregistered provider signers before proving. `providerSetHash` must be `0x` plus 64 hex digits (a canonical field element), checked before proving. `submitBundle({ publicClient, walletClient, deployment }, bundle)` treats the bundle as data and refuses, before any RPC call, public inputs with a word `>= r` (`NonCanonicalPublicInputError`), a bundle naming another chain or Oracle than the deployment (0x04 included), a proof whose submitter, timestamp, or (0x07 / 0x09) chain, Oracle, jurisdiction or `providerSetHash` differs from the bundle's, and a wallet other than the submitter; then a public or wallet client on another chain and an Oracle without code. `bundlePublicInputs` and `decodeBundlePublicInputs` pin the public-input layout to the circuits and the Oracle. `SNARK_SCALAR_FIELD` exports the BN254 modulus.
- `scripts/demo-bundles.ts`: live testnet demo for the three types ([docs/bundles.md](docs/bundles.md)).
- Published address files: `getDeployment(84532)` and `getDeployment(11155111)` return the `erc8262-testnet-v1` deployment (Oracle `0xC07a6Cb873135474674c3eFb4769573583558386`, Verifier `0x747D5fD10b1Ba6e58ca570265751B704e6e9d6E3`, SettlementRegistry `0x6b9a67EA60c046540D59BDa056e24f4656428AA6` on both chains), synced from ERC-8262 main `efbb511` (#44). Base (8453) stays unpublished.
- `zod` is a new runtime dependency.
- `NonCanonicalPublicInputError` and the `NonCanonicalPublicInput(uint256 inputIndex)` error in `ORACLE_ABI` and `VERIFIER_ABI`: ERC-8262 (PR #43) refuses any public-input word `>= r` on every verifier path. ABIs synced to ERC-8262 main `3165865`.

### Fixed

- `buildComplianceInputs` / `buildComplianceSignedInputs` read the clock once when no `timestamp` is passed, so the validated and emitted timestamps are the same value.

## [0.5.0] - 2026-10-25

### Breaking

- **RISK_SCORE (0x02) and PATTERN (0x03) carry a proof timestamp** (xochi-fi/ERC-8262#25, ERC-8262 PR #33), was `block.timestamp` with no age bound. The Oracle rejects either once the timestamp is older than `MAX_PROOF_AGE` (1 hour) or in the future. Neither type ratchets: their proofs may be submitted in any order within the hour (ERC-8262.md "Ratchet scope"). Bundled `risk_score.json` and `pattern.json` are re-synced with new verification keys: deploy the matching ERC-8262 verifiers and Oracle. Proofs made by earlier releases do not verify, and their old-layout public inputs (8 words for 0x02, 7 for 0x03) revert `InvalidPublicInputLength` (`InvalidPublicInputLengthError`) before any other check.
  - `PUBLIC_INPUT_COUNTS`: `0x02` 8 -> 9, `0x03` 7 -> 8.
  - risk_score layout: `timestamp` is input 7, `submitter` moves 7 -> 8. `RiskScoreInput` (`buildRiskScoreInputs`, `proveRiskScore`, `proveBatch`, `provePlan`) gains optional `timestamp` (unix seconds as a string, default now), validated like compliance's.
  - pattern layout: `timestamp` is appended as input 7; `settlement_root` stays input 6. `PatternInput` gains optional `timestamp` (default now). It is the proof time, not a transaction time (`timestamps`). `SettlementRegistry.finalizeTrade` requires it to be at or after the trade's `createdAt`, else it reverts `PatternProofPredatesTrade(proofHash, proofTimestamp, tradeCreatedAt)` (`PatternProofPredatesTradeError`); legs keep `AttestationPredatesTrade`, checked on the Oracle submission time. Date the PATTERN proof after `registerTrade` lands and pass `notBefore: createdAt` (below): a local-clock or chain stamp can trail `createdAt`.
  - **`decodeTierProofClaim` returns `{ threshold, timestamp }`** (new type `DecodedTierProofClaim`), was the threshold alone. Migrate: `decodeTierProofClaim(pi, exp).threshold`. `timestamp` is the proof's own time (unix seconds): bound its age against it (`assertProofRecent`), never against an Oracle attestation's `timestamp`, which is the block time. Decoding rejects a timestamp at or above 2^40.
  - `TierProof` gains `timestamp` (the bound value). `TierProof.expiresAt` is the Oracle's submission deadline, `(timestamp + MAX_PROOF_AGE) * 1000` ms, was `createdAt` + 7 days; `createdAt` / `expiresAt` stay unbound bookkeeping. `TierProofVerification` gains `timestamp` (0 when invalid). `verifyTierProof` does not check age.
- **`TIER_PROOF_EXPIRY_MS` is removed** (from `@xochi/sdk` and `@xochi/sdk/tiers`). Migrate: derive expiry from the proof's `timestamp` and `MAX_PROOF_AGE` (`DEFAULT_MAX_PROOF_AGE`), or keep your own constant (xochi's `@xochi/shared` carries one).
- **`generateTierProof` / `generateHighestTierProof` take `options: TierProofOptions` as their last argument** (`{ configHash?, timestamp?, client? }`), was `configHash?: string`. Migrate: `generateTierProof(loader, score, threshold, submitter, { configHash })`; a non-object (the old positional string, `null`, a number) throws a `TypeError` naming the migration before proving. `client` dates the proof with `chainProofTimestamp(client)`; an explicit `timestamp` (unix seconds as a string, validated before proving) beats it; without either the local clock dates it (README "Proof timestamps").

### Added

- **`chainProofTimestamp(client)`** returns the earlier of the local clock and the target chain's latest block timestamp (any viem client), as the string the builders' `timestamp` option takes. It throws **`ChainAheadOfClockError`** (`latestBlockTimestamp`, `localTimestamp`) when the latest block is more than `MAX_PROOF_AGE` ahead of the local clock. Usage and the dating rule: README "Proof timestamps".
- **`new ERC8262Prover(loader, { client })`** (type `ProverOptions`): `proveRiskScore`, `proveCompliance`, `proveMembership`, `proveNonMembership`, `provePattern` and `proveAttestation` (and so `proveBatch` / `provePlan`) date a proof given no `timestamp` (`currentTimestamp` for attestation) with `chainProofTimestamp(client)`, one RPC read per proof; chain stamps never go backwards within a prover, and an explicit timestamp wins. The signed provers never re-date. README "Proof timestamps".
- **`PatternInput.notBefore`** (`string | bigint`, unix seconds) and **`PatternTimestampPredatesTradeError`** (`proofTimestamp`, `notBefore`): for `finalizeTrade` pass the trade's `createdAt` (`(await registry.getSettlement(tradeId)).createdAt`). Without `timestamp` the stamp becomes `max(default stamp, notBefore)` (the local clock in `buildPatternInputs`, the chain stamp in a prover with `client`). An explicit `timestamp` before it throws `PatternTimestampPredatesTradeError` before proving, instead of the Oracle consuming the proof and `finalizeTrade` reverting `PatternProofPredatesTrade`. Validated like the other timestamps.
- **`OracleLiteConfig.verifyBlockTag`** (`"latest"` | `"pending"`, type `SimulationBlockTag`, default `"latest"`): the block `verifyProof` simulates `submitCompliance` at. Any other value throws in the constructor. Reads stay at `latest`. `"pending"` is opt-in and unsafe on OP-stack chains (see its TSDoc).
- **`NonCanonicalProof(wordIndex)`** is in `ORACLE_ABI` and decodes to `NonCanonicalProofError` (ERC-8262 PR #33): the Oracle reverts it, before verification, when a full 32-byte proof word is at or above the BN254 scalar modulus r, which closed a replay through `word + r` malleation minting a second `proofHash`.
- **`TimeWindowTooLarge(timeWindow, maximum)`** is in `ORACLE_ABI` and decodes to `TimeWindowTooLargeError`: ERC-8262's new `MAX_TIME_WINDOW` (90 days, ERC-8262 PR #33) reverts it. `PATTERN_TIME_WINDOW_MAX` (90 days) mirrors it.
- **`PatternProofPredatesTrade(proofHash, proofTimestamp, tradeCreatedAt)`** is in `SETTLEMENT_REGISTRY_ABI` and decodes to `PatternProofPredatesTradeError` (ERC-8262 PR #33): `finalizeTrade` reverts it when the PATTERN proof's `timestamp` predates `registerTrade`. It replaces `AttestationPredatesTrade` for that case only; `AttestationPredatesTrade` stays for legs.
- `assertProofRecent` / `isProofRecent` take an optional third argument, `nowSeconds`, the reference time (default the local clock).

### Fixed

- **`submitCompliance`'s `proofTimestamp` pre-check uses the chain's latest block time**, not the local clock (one extra RPC read when `proofTimestamp` is passed), as the Oracle and viem's `eth_estimateGas` do: it refused chain-dated proofs the Oracle accepts on a client clock behind the chain, and passed proofs the Oracle reverted on one ahead.
- Intermittent `ProofTimestampInFuture` from `OracleLite.verifyProof` (xochi-sdk#50): date proofs with `client` / `chainProofTimestamp`. `verifyProof` still simulates at `latest`; `pending` is unsafe on OP-stack chains (see `OracleLiteConfig.verifyBlockTag`).

### Changed

- **Repo layout: `@xochi/sdk` moved from the repo root to `packages/sdk`** (sources, tests, `circuits/`, `scripts/sync-circuits.sh`, now `packages/sdk/scripts/sync-circuits.sh`). The root is the private npm workspace root `xochi-sdk-workspace` and publishes nothing. For the sdk alone use `-w @xochi/sdk` (or root `npm run test:sdk` / `test:integration`). The tarball still ships `dist` + `circuits`. The ERC-8262 checkout beside the repo stays the default for circuit sync and the drift/integration tests; `ERC_8262_PATH` still overrides it for the tests.
- **`test/fee-schedule-drift.test.ts` runs in `npm test` again**, against the workspace `@xochi/spec` (`packages/spec/fee/schedule.json`); the sibling `../riddler-sdk` and `RIDDLER_SPEC_FEE_SCHEDULE` fallbacks are removed, and a missing package fails the file instead of skipping. Removed `npm run drift-check` and `vitest.drift.config.ts`. `src/tiers.ts` keeps its own `FEE_SCHEDULE`, so `@xochi/sdk` gains no runtime dependency.
- **README split**: the npm page keeps install, light subpaths, quick start, proof types and the prover side of provider-signed proofs; the reference sections moved unchanged to `packages/sdk/docs/*.md` (tiers/privacy/scoring, tier proofs, signed proofs, on-chain, XIP-1/2, loaders and builders, development), linked by absolute GitHub URL because `docs/` is not in the tarball. Provider-side signing and daemon usage live in `@xochi/provider`'s README.
- **`engines.node` is `>=22.12`** (Node 22.0–22.11 throws `ERR_REQUIRE_ESM` on `require('@xochi/sdk')`).
- Packaging: npm provenance releases from `release.yml` (`sdk-v*` tag); tarball ships `CHANGELOG.md` (the repo-root changelog is gone); TS 6 (was `~5.6`); `package.json` gains keywords and homepage.
- The reference signing daemon moved to `@xochi/provider` (`packages/provider/daemon`); see its changelog.

### Removed

- **BREAKING: the `@xochi/sdk/provider` subpath export is removed.** Import provider signing from `@xochi/provider` instead. Production custody implements its non-exportable `DigestSigner`; tests and development can use `loadLocalSigner(new RawPrivateKeyLoader(...))`. Proof generation is unaffected: the signed builders and `prove*Signed` take the same byte bundles, and the two byte helpers they borrowed from the provider module are now the sdk's own copies (`packages/sdk/src/inputs/field-bytes.ts`), so the sdk has no dependency on `@xochi/provider`.
- **BREAKING: `PxeBridgeClient` and the `@xochi/sdk/pxe-bridge-client` subpath export are removed.** Consumers integrate their bridge transport directly.
- **The `@noble/curves` dependency** (only the provider signer used it; `@xochi/provider` depends on it now). The sdk's `npm run daemon` script and its daemon typecheck are gone.
- The `prepare` script (a build on `npm install`). `npm install github:xochi-fi/xochi-sdk#<ref>` no longer yields a usable package: install from npm, or build the workspace (`npm run build -w @xochi/sdk`) and pack it.

## [0.4.0] - 2026-09-30

Cumulative from 0.2.0; supersedes the deprecated [0.3.0], whose `checkCompliance` counts any proof type as compliance, whose `verifyTierProof` trusts the claimed tier, and whose six bundled circuits do not match the ERC-8262 `0147684` verifiers. Upgrading from 0.3.0 or 0.2.0 takes the same steps (snippet under Migration). Aligns the SDK with ERC-8262 main `0147684` (#19, #20 and #22) and replaces the retired fee schedule.

### Breaking

#### ERC-8262 audit fixes (xochi-fi/ERC-8262#22)

- **`registerSignerPubkeyHash(hash, providerId)`**: binds a signer key to its provider; `SignerPubkeyHashRegistered` gains indexed `providerId`. COMPLIANCE_MULTI_SIGNED rejects two slots from one provider (`DuplicateSignerProvider`); a denied provider's keys stop verifying. Migrate: pass the provider ID. New `signerProvider(hash)`.
- **Per-type merkle roots**: `isValidMerkleRoot(proofType, root)` (was `(root)`); `registerMerkleRoot`, `revokeMerkleRoot` and their events take `MEMBERSHIP` or `NON_MEMBERSHIP`. A root for one type does not satisfy the other.
- **`Settlement.expired`**: new trailing field; `finalized` only after `finalizeTrade`. Legs reject expired, pre-trade, revoked or reused attestations (`AttestationExpired`, `AttestationPredatesTrade`, `AttestationRevoked`, `DuplicateSubSettlementProof`).
- **`checkCompliance` holds only policy-complete proofs** (0x09; 0x01/0x07 where the multi-provider floor is 1); all proofs are recorded per type for `checkComplianceByType`. Attestations from a revoked verifier version or guardian-invalidated read as invalid. `acceptedProofTypes` outside the compliance set (e.g. RISK_SCORE_SIGNED) are read from their per-type slot (Oracle, OracleLite).
- **Circuits re-synced**: timestamp range check changed the VKs of `compliance`, `compliance_signed`, `compliance_multi_signed`, `membership`, `non_membership`, `risk_score_signed`; redeploy matching verifiers.

New: `isAttestationValid`, `isAttestationRevoked`, `invalidateAttestation` (Oracle), `isVerifierRevoked` (Verifier); ABI entries for `VerifierAddressRevoked`, `InvalidMerkleRootProofType`, `AttestationAlreadyInvalidated`. Removed `ConfigHistoryFull`: a full config history evicts its oldest entry.

#### Fees, tiers and privacy

- **Fee schedule corrected to the canonical one; `getFeeRate` gains an asset class.** The retired flat per-tier schedule is replaced by the two-rate, three-layer one (provenance: `src/tiers.ts` header). Every tier except Institutional returns a different number: `getFeeRate(score)` answers `0.22` at score 0, was `0.3`.

  `getFeeRate(score, assetClass?)` defaults to `"stable"`, so the one-argument call still compiles -- but it now prices volatile routes as stable, which under-charges by roughly half. Pass the asset class for non-stablecoin pairs. New: `FEE_SCHEDULE`, `getFeeSchedule`, `getFeeBps`, `headlineBps`, `SURPLUS_SHARE_PCT`, types `AssetClass` and `FeeLayers`. `TIERS[].rate` derives from `FEE_SCHEDULE`.

  | Tier          | was   | now (stable / volatile) |
  | ------------- | ----- | ----------------------- |
  | Standard      | 0.30% | 0.22% / 0.40%           |
  | Trusted       | 0.25% | 0.19% / 0.35%           |
  | Verified      | 0.20% | 0.15% / 0.29%           |
  | Premium       | 0.15% | 0.12% / 0.25%           |
  | Institutional | 0.10% | 0.10% / 0.22%           |

- **`SHIELDED_MIN_SCORE` is 50, was 25.** Shielded is the Aztec L2 tier and requires Verified. The old value was the pre-ungating L1-stealth threshold, so any consumer trusting this constant admitted shielded settlement at half the required score.

- **L1 stealth is ungated: `PRIVACY_LEVELS` stealth `minTrustScore` is 0, was 25.** Base-level privacy is not a paid or earned upgrade. `getMaxPrivacyLevel` therefore returns `"stealth"` rather than `"standard"` for any score below 50, and `isPrivacyLevelAllowed("stealth", 0)` is now `true`. `VENUE_MIN_SCORES` in the venue router had the same 25 restated and had already drifted from this table; it now derives from it, so a low-trust wallet is routed to `stealth` rather than falling back to `public`.

- **MEV rebates removed.** `MEV_REBATES` and `getMevRebate` are gone from `./tiers` and the root barrel (retired from the protocol).

#### Renames (no aliases)

- **EIP-712 domain rename: `XochiZKPOracle` -> `ERC8262Oracle`** -- the EIP-712 domain separator that providers sign over for credential-root publications now uses `name = "ERC8262Oracle"` (was `"XochiZKPOracle"`). Any signed payloads minted under the old domain will fail to recover to the registered signer on-chain. Providers must re-sign all in-flight credential-root publications. Mirrors the contract-side rename in [`ERC-8262`](https://github.com/xochi-fi/ERC-8262).
- **TS class renames** -- `XochiOracle` -> `ERC8262Oracle`, `XochiVerifier` -> `ERC8262Verifier`, `XochiProver` -> `ERC8262Prover`, `XochiContractError` -> `ERC8262ContractError`. **No deprecated aliases are exported**: the old names are gone, so imports and `instanceof` checks fail to compile until updated. The typed-error subclasses (`SubmitterMismatchError`, `ProofAlreadyUsedError`, etc.) keep their names; only the base class renames. Package name `@xochi/sdk` is unchanged.
- **Forge artifact paths** -- integration tests now load bytecode from `../../ERC-8262/out/ERC8262Oracle.sol/...` (was `../../erc-xochi-zkp/out/XochiZKPOracle.sol/...`). The CI workflow clones `xochi-fi/ERC-8262` instead of `xochi-fi/erc-xochi-zkp`.

#### Jurisdictions and widened unions

- **`JurisdictionId` gains `4` (UAE).** `JURISDICTIONS.UAE = 4` is new in 0.3.0 (the published 0.2.0 stops at `SG: 3`). Any exhaustive `Record<JurisdictionId, T>` or `switch` over `JurisdictionId` stops compiling (`TS2741: Property '4' is missing`); add a UAE entry.
- **`ProofType` gains `0x09` and `CircuitName` gains `"compliance_multi_signed"`** (COMPLIANCE_MULTI_SIGNED, see Added). Exhaustive records and switches over either need the new member.

#### Proofs and public inputs

- **`buildPatternInputs` / `PatternInput`** -- now requires `settlementRoot: string` (audit H-1). Pre-this-change PATTERN proofs are unsubmittable: the on-chain `ProofTypes.expectedPublicInputCount(PATTERN)` was bumped to 7 with `settlement_root` as input[6], but the SDK was still producing 6-input witnesses. 0.2.0 absorbed the H-2 piece (`patternPublicInputs` arg on `finalizeTrade`) but missed H-1. Callers that intend to finalize a trade MUST first call `SettlementRegistryClient.computeSettlementRoot(tradeId)` and pass the result as `settlementRoot`; callers that don't intend to finalize pass `"0x" + "0".repeat(64)`. The on-chain Oracle is transparent to this value, but `SettlementRegistry.finalizeTrade` enforces equality and reverts with `SettlementRootMismatch` on mismatch.
- **`PUBLIC_INPUT_COUNTS[0x03]`** -- bumped 6 -> 7. The bundled `circuits/pattern.json` was re-synced from `ERC-8262/circuits/target/` to pick up the post-H-1 ABI.
- **Bundled circuits re-synced to ERC-8262 `0147684`.** UAE (jurisdiction 4) is provable. Six verification keys changed; proofs verify only against ERC-8262's regenerated verifiers: COMPLIANCE `0x124ec948...`, COMPLIANCE_SIGNED `0x199b989b...`, COMPLIANCE_MULTI_SIGNED `0x04ea6946...`, MEMBERSHIP `0x1dec0b74...`, NON_MEMBERSHIP `0x0f8203cb...`, RISK_SCORE_SIGNED `0x2138201b...`. PATTERN, ATTESTATION and RISK_SCORE are unchanged. Redeploy the six verifiers.
- **RISK_SCORE_SIGNED (0x08) exposes its signed timestamp; `PUBLIC_INPUT_COUNTS[0x08]` is 12, was 11.** Public input 7 is now `timestamp`, the time the provider signed. It was the private `signed_timestamp` witness, so nothing on-chain bounded it: the Oracle used `block.timestamp` as the proof time, and a provider signature minted fresh 0x08 attestations indefinitely. With [ERC-8262#20](https://github.com/xochi-fi/ERC-8262/pull/20) the Oracle rejects a 0x08 proof whose timestamp is in the future or more than `MAX_PROOF_AGE` (1 hour) old, as it does for 0x07, and ratchets on it. `buildRiskScoreSignedInputs` keeps its `signedTimestamp` option, now emits it as `timestamp` (no `signed_timestamp` key), and range-checks it like other timestamps. Submit a 0x08 proof within an hour of the provider's signature.
- **Tier-proof encoding.** `bound_lower = T*100 - 1` (was `T*100` under a strict `>`, so a score exactly at a tier boundary could not be proven) and the signal is `min(floor(score), 100)` (the circuit caps signals at 100, so Institutional 100+ could not be proven). All four provable tiers now pass the Oracle's `_validateRiskBounds` (bound 2499..9999). Threshold 0 (Standard) throws in `generateTierProof`: it needs no proof, and the Oracle rejects "score > 0" as `TrivialRiskBound`. `generateHighestTierProof` returns `null` below 25 and throws on NaN/negative. Proofs made with 0.2.x fail `verifyTierProof` / `decodeTierProofClaim`: regenerate them.
- **`verifyTierProof(loader, proof, expected)`.** New required third argument `{ submitter: Address; configHash?: Hex }`. It decodes the public inputs and requires proof_type = 1, direction = GT, result = 1, bound_upper = 0, bound_lower = T\*100 - 1 for T in {25, 50, 75, 100}, the tier-proof provider set, `config_hash == expected.configHash ?? DEFAULT_CONFIG_HASH`, `submitter == expected.submitter`, and `proof.threshold` equal to the proven T. The returned `threshold` / `tierName` come from the public inputs, never the caller's object; on failure they are `0` / `"Standard"`. `createdAt` / `expiresAt` are no longer checked: RISK_SCORE has no timestamp public input, so they cannot be bound -- verifiers track freshness from their own verification time. (Closes the PoC where a genuine score-30 / threshold-25 proof relabelled Institutional returned `valid: true, feeRate: 0.1`.)
- **`hasShieldedEligibility`, `getProvenFeeRate`, `getProvenTierName` removed; `TierProofVerification.feeRate` removed.** Tier proofs are self-attested (unsigned signals), so any caller could prove Institutional and claim the lowest fee and shielded access. Derive fees and privacy access from an authoritative score, not from a tier proof.
- **`createScoreCommitment(score, blindingFactor?)`** returns `keccak256(abi.encodePacked(uint256 score, bytes32 blindingFactor))`. It used to return the plaintext `score || blinding || 0x0101..`, exposing both in every `TierProof.scoreCommitment`: treat previously issued commitments as disclosed. `score` must be a non-negative safe integer (`generateTierProof` commits to `floor(score)`); `blindingFactor` must be 32 bytes of `0x` hex.

#### Oracle clients

- **Compliance validity is proof-type aware.** `ERC8262Oracle.checkCompliance(subject, jurisdictionId, options?)` and `OracleLite.checkCompliance(wallet, jurisdictionId?, options?)` return `valid: true` only for a live compliance-slot attestation whose `proofType` is in `options.acceptedProofTypes` (default `COMPLIANCE_PROOF_TYPES` = `[0x01, 0x07, 0x09]`; an empty list throws). Opted-in non-compliance types are read from their per-type slot. Use `checkComplianceByType` for one type.
- **`OracleLite.verifyProof` result.** New field `publicInputs: string[] | null` (the verified public inputs, one `0x` 32-byte word each, circuit order). `valid` no longer mirrors `meetsThreshold` (always true on-chain): it is true only when the simulated `submitCompliance` succeeds AND the returned attestation's subject, jurisdiction and proof type match the request. It is NOT a compliance verdict; read the claim from `publicInputs` (e.g. `decodeTierProofClaim`). A malformed `proof`, `publicInputs` (not whole 32-byte words) or `providerSetHash` (not 32 bytes) returns `valid: false` with `error` and makes no RPC call. A revert's `error` now carries the revert data: `"execution reverted (data: 0x...)"`.
- **OracleLite input validation, binding and timeouts.** `wallet` must match `/^0x[0-9a-fA-F]{40}$/`, and `jurisdictionId` / `proofType` must be integers 0-255; otherwise `checkCompliance`, `checkComplianceByType` and `verifyProof` throw before any request (a `"0x" + word + word` wallet used to re-target the query to another jurisdiction, and an unprefixed wallet queried a shifted address). The constructor validates `config.address` and takes an optional `config.timeoutMs` (default 15000) applied to EVERY eth_call (only `verifyProof` had a timeout). `checkCompliance` / `checkComplianceByType` throw when the RPC returns an attestation for another subject or jurisdiction, or a response that is not exactly 11 words, and return `attestation: null` (was a zeroed struct) when none exists.
- **`ERC8262Oracle.publishCredentialRoot(providerId, root, cid, notBefore, notAfter, signature)`.** Was 3 arguments with selector `0xde2c32d9`, which does not exist on ERC-8262 main, so every call reverted. `signature` accepts `Hex | Uint8Array` (pass `signCredentialRoot(...).signature` from `@xochi/sdk/provider`); `notBefore` / `notAfter` must equal the signed window. `ORACLE_ABI` carries the 6-argument signature.

#### Validation

- **Input validators.** `validateSubmitter` (all input builders and `generateTierProof`) requires a 20-byte address or its 32-byte left-padded form, non-zero (any non-zero `0x` hex such as `"0x1"` used to pass). Timestamps must be safe integers (`"abc"` / NaN rejected). Weights must be integers in [0, 10000] (circuit `MAX_WEIGHT`); a NaN weight used to make the score NaN and skip the non-compliance check. Reporting thresholds must be non-negative integers.
- **Recency.** `isProofRecent` / `assertProofRecent` (and `ERC8262Oracle.submitCompliance` with `proofTimestamp`) reject future-dated timestamps -- including millisecond values such as `Date.now()` -- and non-integers / NaN, mirroring the Oracle's `ProofTimestampInFuture`.
- **Encoding.** `encodePublicInputs` throws on an input wider than 32 bytes or non-hex (a 33-byte input used to misalign every following word); `decodePublicInputs` throws unless the bytes are whole 32-byte words; `normalizeInputs` throws on nested arrays, objects, `null` and `undefined` (it used to stringify them to `"1,2"`, `"[object Object]"`, `"undefined"`), and booleans inside arrays become `"1"` / `"0"` (were `"true"` / `"false"`).
- **`assignVenues`** rejects a non-finite or negative `trustScore` (NaN used to clear every venue gate, shielded included) and accepts scores above 100 (Institutional is 100+; 110 used to throw). The error message is now `trustScore must be a finite number >= 0`.
- **`scheduleDiffusion`** rejects NaN / Infinity windows (error `diffusionWindow must be a finite number >= 0`) and never throws for a window its own validation accepts (`>= (n - 1) * 12` s): it reserves the 12 s gaps first and jitters only the remaining slack, stratified across the window. The old sampler threw for about half of all draws at n=2 / 12 s. Timestamps are whole seconds and the distribution differs from 0.2.x.
- **`PxeBridgeClient(url, apiKey?, options?)`** requires an `https:` URL (plain `http:` only for loopback hosts: `localhost`, `127.x.x.x`, `[::1]`), so the bearer token and note parameters never cross the network in cleartext, and aborts each request after `options.timeoutMs` (default 15000; there was no timeout).

#### Provider signing (`@xochi/sdk/provider`) and the reference daemon

- **Provider signatures are per proof type: `signSignals`, `signSignalsWithReplayProtection` and `computeSignedPayloadHash` require `proofType` (`0x07` or `0x08`).** The digest's domain tag now follows the proof type. COMPLIANCE_SIGNED keeps `DOMAIN_SIGNED_SIGNALS` ("SIG_SIGS"; digest unchanged). RISK_SCORE_SIGNED uses the new `DOMAIN_RISK_SIGNED_SIGNALS` ("RSK_SIGS"), matching [ERC-8262#20](https://github.com/xochi-fi/ERC-8262/pull/20). A bundle signed for one type fails in-circuit verification in the other, so a 0x07 bundle can no longer be replayed as 0x08. **Every existing provider signature is invalid for 0x08: re-sign with `proofType: 0x08`.** 0x07 signatures are unaffected. New exports: `DOMAIN_RISK_SIGNED_SIGNALS`, `SIGNED_SIGNALS_DOMAINS`, type `SignedSignalsProofType`. The daemon's `POST /sign` requires `proofType` (7 or 8, number or string); anything else gets `400 BAD_REQUEST`.
- **The replay DB is now an idempotent signing ledger.** Signing is deterministic (RFC 6979), so refusing a repeat protected nothing and turned every legitimate retry into a permanent 409. `signSignalsWithReplayProtection` / `signSlotPayloadWithReplayProtection` now return the recorded bundle for an identical request, as `LedgeredSignResult` (`SignSignalsResult` plus `replayed: boolean`). `ReplayDetected` is removed (it can no longer be thrown). The `ReplayDb` interface is `lookup(submitter, payloadHash)` / `record(submitter, payloadHash, timestamp, result)` / `size()` (was `reserve(...)`); persistent implementations must store the signed bundle. `MemoryReplayDb` takes `{ retentionSeconds (default 3600), maxEntries (default 100000), now }` and evicts records whose signed timestamp has aged out, oldest first past the cap; eviction never changes what a retry receives. A record signed by a different key is not served.
- **Daemon: pinned deployment and signing policy.** `SIGNER_CHAIN_ID` and `SIGNER_ORACLE_ADDRESS` are required; requests for any other chain or Oracle get `403 CHAIN_MISMATCH` / `ORACLE_MISMATCH`. `/sign` and `/sign-multi` refuse timestamps outside `[now - SIGNER_MAX_TIMESTAMP_AGE_SECONDS (300), now + SIGNER_MAX_TIMESTAMP_SKEW_SECONDS (30)]` (`403 TIMESTAMP_OUT_OF_WINDOW`) and range-check the screening data like the circuits' `validate_provider_slots` (signals 0-100, u32 weights, at least one active slot, empty inactive slots, contiguous active slots for `/sign`); `submitter` and `oracleAddress` must be 20-byte addresses (`400`). `/sign-credential-root` refuses a closed window (`WINDOW_EXPIRED`), `notAfter` more than `SIGNER_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS` (3600) away (`VALIDITY_TOO_LONG`), values beyond uint64, and -- when `SIGNER_PROVIDER_ID` is set -- other providers (`PROVIDER_MISMATCH`). An identical retry returns `200` with the identical signature instead of `409 REPLAY`.
- **Daemon: per-route credentials.** The signal routes and `/sign-credential-root` are separate trust roles. Bearer: `SIGNER_API_KEY` opens `/sign` + `/sign-multi` only; `/sign-credential-root` needs a distinct `SIGNER_CREDENTIAL_ROOT_API_KEY`. mTLS: CNs in `SIGNER_CREDENTIAL_ROOT_CLIENT_CNS` open only `/sign-credential-root`; `SIGNER_SIGNALS_CLIENT_CNS` optionally restricts the signal routes. A credential on the wrong route gets `403 ROUTE_NOT_PERMITTED`. Without a credential-root credential the route is disabled -- set `SIGNER_CREDENTIAL_ROOT_API_KEY` to keep using it.
- **Daemon: no cleartext exposure.** A non-loopback `SIGNER_HTTP_HOST` without TLS is refused at startup (and by `createDaemonServer`) unless `SIGNER_ALLOW_INSECURE_BIND=1`.
- **Daemon: audit before release.** `AuditSink.record` and `close` return promises; a signature is returned only after its audit line is written, otherwise the request fails with `500 AUDIT_FAILED`. A file-stream error no longer crashes the process. Audit events gain `route`, `submitter` is the 20-byte address (was a 32-byte field), and credential-root events record `signer` plus the chain, Oracle, provider, root, cid and window (they used to log the provider ID as `submitter`). Handlers take a `SigningPolicy` argument; `createDaemonServer(ctx, config, policy?)`.

### Added

- **Light subpaths** -- `@xochi/sdk/tiers`, `@xochi/sdk/scoring`, `@xochi/sdk/constants`, `@xochi/sdk/abis`, `@xochi/sdk/oracle-lite` reach no proving stack (no `@noir-lang` / `@aztec`), so bundlers stop emitting unused WASM; `sideEffects: false`. `test/light-subpaths.test.ts` walks each entry's import graph and requires every `exports` key to be classified.
- **UAE (jurisdiction `4`)** -- `JURISDICTIONS.UAE`, high-risk floor 7100 bps and `MIN_MULTI_PROVIDER_THRESHOLDS[4] = 2`. The floor table is hoisted to `HIGH_RISK_THRESHOLDS_BPS` in `constants.ts` (it was duplicated in the compliance and compliance-signed builders, which is how UAE was missed).
- `COMPLIANCE_PROOF_TYPES` (root and `@xochi/sdk/constants`); type `CheckComplianceOptions` (root and `@xochi/sdk/oracle-lite`).
- `OracleLite.checkComplianceByType(wallet, jurisdictionId, proofType)` -- the Oracle's by-type answer; the returned attestation is the latest for (subject, jurisdiction) and may be of another type.
- `decodeTierProofClaim(publicInputs, { submitter, configHash? })` and type `TierProofExpectations` (root) -- checks a tier claim read from `OracleLite.verifyProof(...).publicInputs`, e.g. a server verifying tier proofs through the on-chain verifier. Returns T, throws on mismatch; does not verify the proof itself.
- `ERC8262Oracle`: `registerSignerPubkeyHash`, `revokeSignerPubkeyHash`, `isValidSignerPubkeyHash`, `setCredentialSigner`, `getCredentialSigner` (needed for the signed credential-root flow).
- **ABIs synced to ERC-8262 main `0147684`.** `ORACLE_ABI`: the functions above; events `CredentialSignerSet`, `SignerPubkeyHashRegistered`, `SignerPubkeyHashRevoked`; errors `ContractPaused`, `ContractNotPaused`, `InvalidJurisdiction`, `NotRole`, `Unauthorized`, `AlreadyHasRole`, `DoesNotHaveRole`, `InvalidRole`, `ZeroAddress`, `NotPendingOwner`, `OwnershipTransferExpired`, plus 14 Oracle errors and 3 `ProofTypes` library errors including the COMPLIANCE_MULTI_SIGNED, timestamp-freshness, ratchet, provider deny-list and credential-signature families. `VERIFIER_ABI`: errors `CodehashMismatch`, `NotAContract`, `NotCancelAuthorized`, `ProofTypePaused`, `ProofTypeNotPaused`, `InvalidProofType`, `InvalidPublicInputLength`, `UnalignedPublicInputs` plus the pausable / access-control errors. `SETTLEMENT_REGISTRY_ABI`: `isPatternProofUsed`; errors `NonComplianceProofType`, `PatternProofAlreadyUsed`, `ZeroAddress`. These now decode to `ERC8262ContractError` with `errorName` instead of an unknown revert.
- **`SettlementRegistryClient.computeSettlementRoot(tradeId)`** -- view that returns the `bytes32` value a PATTERN proof must commit to in order to bind to `tradeId`. Mirrors `_computeSettlementRoot` on-chain: `bytes32(uint256(keccak256(abi.encode(subTradeCount, proofHashes))) % BN254_FR_MODULUS)`. Provers MUST call this before generating the proof.
- **Typed contract errors** -- `InvalidPublicInputLengthError`, `UnalignedPublicInputsError`, `SettlementRootMismatchError`. The first two decode ABI-shape mismatches; the third decodes the H-1 binding-check revert. 21 typed wrappers in total.
- **`COMPLIANCE_MULTI_SIGNED` (proof type `0x09`)** -- M-of-N multi-provider signed compliance. Bundles up to `MAX_PROVIDERS_MULTI = 5` parallel signer slots; M of them must each produce a valid secp256k1 signature over a slot-specific Pedersen digest AND each must individually attest the subject is below the jurisdiction's high-risk floor. Trust upgrade over `0x07` (one signer "compliant" vs. M independent signers "compliant", AND-aggregated). Mirrors the on-chain validator and verifier shipped in `erc-xochi-zkp` 2026-05-14.
  - `ERC8262Prover.proveComplianceMultiSigned(opts)` -- new entry point.
  - `buildComplianceMultiSignedInputs` -- input builder. Takes `slots: (MultiSignedSlot | null)[]` with length exactly 5; `null` slots get the inactive-slot witness padding (`weight_sum = 1`, `weights = [1, 0..0]`, `signals = [0; 8]`, pubkey `2G` with signature `r = s = 1`) automatically.
  - `signSlotPayload(api, key, req)` -- mints one slot's secp256k1 signature over the slot-specific Pedersen digest. Orchestration across M daemons is the caller's responsibility; the signer only signs its own slot.
  - `signSlotPayloadWithReplayProtection` -- the same through the signing ledger. Ledger key is `(submitter, slot_payload_hash)`; `slot_index` is embedded in the digest, so a single daemon signing different slots for the same subject records distinct entries.
  - `computeSlotPayloadHash` -- bb.js mirror of `xochi_shared::multi_sig::compute_slot_payload_hash`. New domain tag `DOMAIN_MULTI_SIGNED_SIGNALS = 0x4d554c54495f5349` (ASCII "MULTI_SI"); 25-field layout: `[tag, slot_index, chain_id, oracle_address, jurisdiction_id, provider_set_hash, config_hash, signals[0..8], weights[0..8], timestamp, submitter]`. Parity vector locked end-to-end (`test_parity_with_sdk_slot_payload_hash` on the circuit side).
  - `MAX_PROVIDERS_MULTI` and `MIN_MULTI_PROVIDER_THRESHOLDS` constants (`EU=1, US=2, UK=1, SG=2, UAE=2`, mirrors `JurisdictionConfig.minMultiProviderThreshold` on the Oracle).
  - Daemon `POST /sign-multi` route -- signs ONE slot per call, audited.
  - Typed contract errors: `InsufficientSignersError`, `BelowJurisdictionMinProvidersError`, `DuplicateSignerError`, `InvalidThresholdMError`. Decoded via existing `decodeContractError` / `withDecodedErrors`.
  - `PUBLIC_INPUT_COUNTS[0x09] = 14` (jurisdiction_id, provider_set_hash, config_hash, timestamp, meets_threshold, threshold_m, 5x signer_pubkey_hash, chain_id, oracle_address, submitter). The Oracle requires all non-zero signer hashes to be in `_validSignerPubkeyHashes` (the same registry `0x07` uses).
  - `circuits/compliance_multi_signed.json` synced from `erc-xochi-zkp/circuits/target/`. `scripts/sync-circuits.sh` now includes the new circuit.
- **Daemon** -- `npm run daemon` (builds, then runs `daemon/src/index.ts` under Node type stripping); the configuration listed under Breaking; `scopesFor` / `signingPolicy` exports for embedding.
- `MemoryReplayDbOptions`, `LedgeredSignResult` (`@xochi/sdk/provider`); `PxeBridgeClient` `options.timeoutMs`.
- **Drift checks** -- `test/circuit-drift.test.ts` (artifact accounting, noir_version, public-input counts, builder witness fields, and -- with an ERC-8262 checkout -- parameter names/order against `main.nr`), `test/abi-drift.test.ts` (every SDK ABI entry exists in the ERC-8262 forge artifacts with the same signature, and every on-chain custom error is in the SDK ABI; skipped without `../ERC-8262/out` or `ERC_8262_PATH`), `test/verifier-vk-drift.test.ts` (each bundled circuit's EVM verification key hash equals the `VK_HASH` of ERC-8262's `src/generated/<circuit>_verifier.sol`; skipped without `../ERC-8262/src/generated` or `ERC_8262_PATH`), `test/jurisdiction-parity.test.ts` (including every jurisdiction executing through the bundled compliance circuit), and `test/fee-schedule-drift.test.ts` (against `riddler-sdk`'s `schedule.json`), grouped under `npm run drift-check`.
- `test/integration-tier-proof-onchain.test.ts` -- tier proofs against the real `RiskScoreVerifier` + Oracle on anvil.

### Changed

- **Module formats.** Every `exports` entry lists `types`, `import` and `default` (types first), and the package gains `main`, `types` and `typesVersions`. `require("@xochi/sdk/<subpath>")` now works on Node with `require(esm)` (20.19+, 22.12+, 24; it threw `ERR_PACKAGE_PATH_NOT_EXPORTED`), and TypeScript `node10` resolution finds every entry point. The package is still ESM-only.
- **Circuit artifacts ship without debug data.** `file_map` (full Noir sources with absolute build paths) and `debug_symbols` are stripped from `circuits/*.json`; `noir_version`, `hash`, `abi` and `bytecode` are byte-identical. The unpacked tarball drops from about 1.40 MB to 0.56 MB. noir_js assert messages are unchanged (they come from the `abi`); only `err.noirCallStack` source locations are gone.
- **`scripts/sync-circuits.sh`** exits non-zero, leaving `circuits/` untouched, when any artifact is missing or its `noir_version` differs from `EXPECTED_NOIR_VERSION` (it exited 0 on a skip and only warned on a version mismatch); strips debug data; uses `node` instead of `python3`.
- **`npm test` no longer runs `test/fee-schedule-drift.test.ts`**, which needs a sibling checkout of the private `riddler-sdk` repo; it runs under `npm run drift-check` (`vitest.drift.config.ts`). `prepublishOnly` and CI no longer depend on that repo, and CI now runs `format:check` too, so it gates everything `prepublishOnly` does.

### Fixed

- `BundledCircuitLoader` resolved its default directory with `URL.pathname`, so any install path containing a space or other percent-encoded character failed with ENOENT; it uses `fileURLToPath`.
- `proveComplianceMultiSigned` failed witness generation whenever any slot was `null` (`Failed to solve blackbox function: ecdsa_secp256k1, reason: Signature provided for ECDSA verification is zero`), so only all-5-active bundles could prove. The circuit gates the inactive slot's verify result but still runs the secp256k1 blackbox, which rejects a zero signature or off-curve key. `null` slots are now padded with pubkey `2G` and `r = s = 1`, which acvm_js and bb both evaluate. A slot is still active only when its public `signer_pubkey_hash` is non-zero, so padding never counts toward M. No circuit or verifier change.
- `npm run daemon` failed on Node 22/24 with `ERR_MODULE_NOT_FOUND .../src/provider/index.js`: the daemon imported SDK source by `.js` path under type stripping. It now imports `@xochi/sdk/provider` (self-reference to `dist/`) and its own files by `.ts` path.
- Guard tests that could not fail: the Pedersen "parity" tests now assert the exact digests ERC-8262's `test_parity_with_sdk_*` circuit tests pin; the light-subpaths test compares against the real `exports` map; the OracleLite unknown-address test no longer swallows its error in a bare `catch`; the jurisdiction parity test executes every jurisdiction, UAE included, through the bundled compliance circuit instead of only the input builder.
- Docs: `finalizeTrade` takes three arguments and needs `settlementRoot` (README), stealth is ungated in venue routing, PATTERN has 7 public inputs, `MAX_BATCH_SIZE` is 10, all 9 circuits bind `submitter`, and the daemon README documents every route and required field.

### Known limitations

- **Tier proofs are self-attested.** Anyone can prove any tier; do not grant fees or privacy from one.

### Notes

- Proof type `0x0a` is **reserved** for a future `compliance_multi_signed_large` variant (N > 5).
- M-of-N for `risk_score_signed` (a `0x08` analogue) is out of scope.
- The circuit AND-aggregates: each active slot must individually be below the floor. Aggregate-score semantics (mean / weighted) are out of scope.

### Migration

```ts
// Renames -- no aliases
import { ERC8262Oracle, ERC8262Verifier, ERC8262Prover, ERC8262ContractError } from "@xochi/sdk";

// Fees: pass the asset class for non-stablecoin routes
getFeeRate(score, "volatile");

// JurisdictionId / ProofType widening: exhaustive records need the new members
const names: Record<JurisdictionId, string> = { 0: "EU", 1: "US", 2: "UK", 3: "SG", 4: "UAE" };

// PATTERN proofs that will finalize a trade (audit H-1)
const settlementRoot = await registry.computeSettlementRoot(tradeId);
const pattern = await prover.provePattern({ ...patternInput, settlementRoot });
// ...or "0x" + "0".repeat(64) for proofs that will not finalize a trade

// Compliance checks: only 0x01 / 0x07 / 0x09 count unless you say otherwise
await oracle.checkCompliance(subject, 0); // valid only for compliance types
await oracle.checkCompliance(subject, 0, { acceptedProofTypes: [PROOF_TYPES.COMPLIANCE] });

// OracleLite.verifyProof: `valid` is not a verdict -- read the claim
const r = await lite.verifyProof(wallet, PROOF_TYPES.RISK_SCORE, proofHex, publicInputsHex);
if (r.valid && r.publicInputs) decodeTierProofClaim(r.publicInputs, { submitter: wallet });

// Tier proofs: say who the proof must be bound to
await verifyTierProof(loader, proof, { submitter: account.address });

// Credential roots: publish with the signed window + signature
const signed = signCredentialRoot(key, {
  chainId,
  oracleAddress,
  providerId,
  root,
  cid,
  notBefore,
  notAfter,
});
await oracle.publishCredentialRoot(providerId, root, cid, notBefore, notAfter, signed.signature);

// Provider signatures name their proof type; re-sign every 0x08 bundle
const signed = await signSignals(api, key, { ...req, proofType: PROOF_TYPES.RISK_SCORE_SIGNED });
await prover.proveRiskScoreSigned({
  ...input,
  signedBundle: signed,
  signedTimestamp: req.timestamp,
});
// ...and submit within MAX_PROOF_AGE (1 h) of req.timestamp

// Provider ledger: retries return the same signature; ReplayDetected is gone
const res = await signSignalsWithReplayProtection(api, key, new MemoryReplayDb(), req);
res.replayed; // true for an identical retry

// PxeBridgeClient: https (or loopback http) only; optional timeout
new PxeBridgeClient("https://pxe.example.com/rpc", apiKey, { timeoutMs: 15_000 });
```

Reference daemon: add `SIGNER_CHAIN_ID` and `SIGNER_ORACLE_ADDRESS`; add `SIGNER_CREDENTIAL_ROOT_API_KEY` (bearer) or `SIGNER_CREDENTIAL_ROOT_CLIENT_CNS` (mTLS) if you use `/sign-credential-root`; send `proofType` (7 or 8) and fresh timestamps on `/sign`; bind to loopback, enable TLS, or set `SIGNER_ALLOW_INSECURE_BIND=1` for a non-loopback address; treat `409` as gone (retries return `200`). Custom `AuditSink`s return promises from `record` / `close`; custom `ReplayDb`s implement `lookup` / `record` / `size`.

## [0.3.0] - 2026-09-25

Deprecated on npm; see [0.4.0].

## [0.2.0] - 2026-05-10

**Breaking** -- aligned with the post-audit contracts in `erc-xochi-zkp`. Every consumer must migrate; old SDK proofs do not verify against the new verifiers and old call signatures fail typecheck. The breaking changes fall in five buckets: input-builder shapes (audit fixes H-3, M-2, C-1), the new ATTESTATION circuit (C-1), the SettlementRegistry `finalizeTrade` signature (H-2), the signed-variant digest layout (audit F-6), and the `updateProviderConfig` ABI (audit F-2).

### Breaking

- **`buildMembershipInputs`** -- removed `element`, added optional `subjectSalt` (defaults to `"0"` for public sets). Per audit fix H-3, the leaf is now `leaf_hash_subject(submitter, set_id, salt)` and binds to the submitter; the prover no longer claims membership of an arbitrary value.
- **`buildNonMembershipInputs`** -- removed `element`. Added `lowLeafSalt` and `highLeafSalt` (default `"0"`). The submitter is the value being proven non-member. New client-side adjacency check (H-4): throws if `highIndex !== lowIndex + 1` to mirror the in-circuit constraint.
- **`buildAttestationInputs`** -- redesigned for the credentials-tree model (C-1). Removed `credentialHash`, `credentialSubject`, `providerMerkleIndex`, `providerMerklePath`. Renamed `merkleRoot` to `credentialRoot`. New required fields: `credentialAttribute`, `merkleIndex`, `merklePath`. The credential hash is computed in-circuit and bound to (provider_id, submitter, type, attribute, expiry); the leaf is `leaf_hash_value(credential_hash)` in the provider's per-provider credentials Merkle tree.
- **`SettlementRegistryClient.finalizeTrade(tradeId, patternProofHash)`** -- now takes a third argument `patternPublicInputs: Hex`. Per audit fix H-2, the registry verifies `keccak256(patternPublicInputs) == attestation.publicInputsHash` and that `analysis_type == 1` (anti-structuring). VELOCITY (2) and ROUND_AMOUNT (3) PATTERN proofs are rejected at the registry. Pass the same `publicInputsHex` you sent to `submitCompliance`.
- **`buildRiskScoreInputs`** -- now rejects trivially-true bounds client-side (audit H-1): throws on `bound_lower=0` for THRESHOLD/GT, `bound_lower>=10000` for THRESHOLD/LT, inverted ranges, and the full-domain `[0, 10000]` range. The Oracle enforces the same rules on-chain via the new `InvalidRiskProofType`/`InvalidRiskDirection`/`TrivialRiskBound`/`InvalidRiskBound` errors.
- **`buildComplianceSignedInputs` / `buildRiskScoreSignedInputs`** -- now require `chainId: bigint | string | number` and `oracleAddress: Address`. Audit F-6 binds these into the in-circuit Pedersen digest the provider signs over so a single signature cannot mint attestations on multiple Oracle instances or chains. They MUST equal the values the provider used when signing AND the deployment's `block.chainid` / `address(this)` -- the on-chain Oracle reverts with `PublicInputMismatch` otherwise. Public input counts grew accordingly: `COMPLIANCE_SIGNED` 7 → 9, `RISK_SCORE_SIGNED` 9 → 11.
- **`XochiOracle.updateProviderConfig` ABI** -- gained a third argument `providerIds: uint256[]` (audit F-2). The contract now requires the provider denylist and the config metadata to be bound atomically so denied providers can never reference the new config. Existing two-arg callers fail viem ABI encoding.
- **`MAX_BATCH_SIZE`** -- lowered 100 → 10 (audit F-3, mainnet block-gas budget). Batches submitted via `XochiOracle.submitBatch` are now capped at 10 sub-trades; oversize batches are rejected client-side and on-chain (`BatchTooLarge`).

### Added

- **Per-provider credential-root API on `XochiOracle`** (audit C-1 + Phase 1 infra):
  - `getProviderPublisher(providerId)` -- read the publisher EOA.
  - `setProviderPublisher(providerId, publisher)` -- owner-only authorization.
  - `publishCredentialRoot(providerId, root, cid)` -- publisher-only; emits `CredentialRootPublished`.
  - `revokeCredentialRoot(root)` -- owner OR provider publisher.
  - `isValidCredentialRoot(root)` -- view; checks registered + not revoked + within 48h TTL.
  - `getCredentialRoot(root)` -- returns `{providerId, registeredAt, revoked}`.
  - `isRevokedConfig(configHash)` -- view (audit M-3: permanent config revocation).
- **Timelocked verifier-version revocation on `XochiVerifier`** (audit I-3b):
  - `proposeVersionRevocation(proofType, version)` -- schedules with 6h delay.
  - `executeVersionRevocation(proofType, version)` -- executes after delay.
  - `cancelVersionRevocation(proofType, version)` -- aborts.
  - `getPendingRevocation(proofType, version)` -- read pending readyAt.
  - `revocationTimelock()` -- read the 6h constant.
    The existing immediate `revokeVerifierVersion` is now documented as emergency-only; routine revocations should use the timelocked path.
- **Pattern analysis-type constants** exported from `inputs/pattern.ts`:
  `PATTERN_STRUCTURING = 1`, `PATTERN_VELOCITY = 2`, `PATTERN_ROUND_AMOUNT = 3`. Doc note that SettlementRegistry requires STRUCTURING.
- **New ABI surface in `ORACLE_ABI` / `VERIFIER_ABI` / `SETTLEMENT_REGISTRY_ABI`**:
  - Oracle events: `ProviderPublisherSet`, `CredentialRootPublished`, `CredentialRootRevoked`.
  - Oracle constant getters: `CREDENTIAL_ROOT_TTL`, `PATTERN_STRUCTURING`, `PATTERN_VELOCITY`, `PATTERN_ROUND_AMOUNT`, `MAX_RISK_SCORE_BPS`.
  - Oracle errors: `InvalidRiskProofType`, `InvalidRiskDirection`, `TrivialRiskBound`, `InvalidRiskBound`, `InvalidAnalysisType`, `ConfigPermanentlyRevoked`, `NotProviderPublisher`, `CredentialRootAlreadyPublished`, `CredentialRootNotFound`, `InvalidProviderId`, `CredentialRootExpired`, `CredentialRootProviderMismatch`, `ProofTypePaused`, `ProofTypeNotPaused`.
  - Verifier events: `VersionRevocationProposed`, `VersionRevocationCancelled`.
  - SettlementRegistry errors: `PatternPublicInputsMismatch`, `PatternAnalysisTypeMismatch`.
  - Oracle errors (signed-variant gating): `SignedSignalsRequired(uint8 jurisdictionId, uint8 proofType)`, `InvalidSignerPubkeyHash(bytes32 signerPubkeyHash)`.
- **Signed-variant proof types** (closes audit I-1, signal honesty):
  - `PROOF_TYPES.COMPLIANCE_SIGNED` (`0x07`) -- compliance with provider-signed signals.
  - `PROOF_TYPES.RISK_SCORE_SIGNED` (`0x08`) -- risk-score claim with provider-signed signals.
  - `XochiProver.proveComplianceSigned()` / `XochiProver.proveRiskScoreSigned()`.
  - `buildComplianceSignedInputs` / `buildRiskScoreSignedInputs` input builders.
- **`@xochi/sdk/provider` subpath export** -- server-side signing surface for provider operators. Public exports include `signSignals`, `loadSignerKey`, `RawKeyLoader` / `HexKeyLoader`, `MemoryReplayDb` + `signSignalsWithReplayProtection`, EIP-712 credential-root signing helpers, and the Pedersen primitives (`computeSignedPayloadHash`, `computeSignerPubkeyHash`). Excluded from the browser bundle.
- **Reference signing daemon** in `daemon/` -- HTTP server hosting the signer key with `POST /sign` (replay-protected, audit-logged), `POST /sign-credential-root`, and `GET /pubkey-hash` for one-time on-chain registration. Not part of the npm package; run from source.
- **Typed contract errors** -- new wrappers `SignedSignalsRequiredError`, `InvalidSignerPubkeyHashError` decoded from the matching ORACLE_ABI errors via `decodeContractError` / `withDecodedErrors`. Total typed wrappers now 14.

### Changed

- **Circuit JSON regenerated** (`circuits/*.json`) from `nargo 1.0.0-beta.20` against the post-audit Noir circuits. New `VK_HASH` values for all six verifiers; proofs generated against 0.1.x circuits do not verify against 0.2.x verifiers. No public-input count changes (still 6, 8, 6, 6, 5, 5 for the six proof types).
- **MEMBERSHIP / NON_MEMBERSHIP merkle leaves now use `leaf_hash_subject(submitter, set_id, salt)`** (post-H-3). Tree publishers MUST construct each leaf this way and supply each user's `subjectSalt` (or `0` for public sets such as sanctions lists). The previous `hash2(element, set_id)` format is incompatible.
- **NON_MEMBERSHIP comparison now uses full Field ordering** (post-M-2): no u64 ceiling, supports Ethereum addresses (160-bit) and any value < BN254 prime. The previous u64 cast-and-compare path was removed.
- **Merkle internal nodes use a domain-separated `internal_hash`** (post-L-2). Older trees built with `hash2(left, right)` for internals do not produce the same root. Regenerate your trees off-chain with the published `leaf_hash_subject` / `internal_hash` helpers.

### Migration

```ts
// MEMBERSHIP -- before (0.1.x)
buildMembershipInputs({ element: "42", merkleIndex, merklePath, ... });

// MEMBERSHIP -- after (0.2.0)
buildMembershipInputs({ subjectSalt: "0", merkleIndex, merklePath, ... });
// (the leaf is now derived from `submitter` + `set_id` + `subjectSalt` in-circuit)

// NON_MEMBERSHIP -- before
buildNonMembershipInputs({ element: "0xabc...", lowLeaf, highLeaf, lowIndex, highIndex, ... });

// NON_MEMBERSHIP -- after
buildNonMembershipInputs({
  lowLeaf, lowLeafSalt: "0", lowIndex,
  highLeaf, highLeafSalt: "0", highIndex,    // MUST be lowIndex + 1
  ...
});

// ATTESTATION -- before
buildAttestationInputs({
  credentialHash, credentialSubject, credentialAttribute,
  providerMerkleIndex, providerMerklePath, merkleRoot, ...
});

// ATTESTATION -- after
buildAttestationInputs({
  credentialAttribute, expiryTimestamp,
  merkleIndex, merklePath,
  providerId, credentialType,
  credentialRoot,                   // from oracle.publishCredentialRoot
  currentTimestamp, submitter,
});

// SettlementRegistry.finalizeTrade -- before
await registry.finalizeTrade(tradeId, patternProofHash);

// after (audit H-2)
await registry.finalizeTrade(tradeId, patternProofHash, patternPublicInputs);

// updateProviderConfig -- before
await oracle.updateProviderConfig(newConfigHash, metadataURI);

// after (audit F-2)
await oracle.updateProviderConfig(newConfigHash, metadataURI, providerIds);

// MAX_BATCH_SIZE consumers -- batches > 10 now revert (audit F-3)
const batches = chunk(allSubTrades, MAX_BATCH_SIZE); // MAX_BATCH_SIZE === 10

// Signed-variant proofs -- new since 0.1.x; require chainId + oracleAddress (audit F-6)
import { signSignals } from "@xochi/sdk/provider";
const signed = await signSignals(api, signerKey, {
  chainId: 1n,
  oracleAddress: BigInt("0x..."), // bound into the in-circuit signed digest
  providerSetHash, signals, weights, timestamp, submitter,
});
const proof = await prover.proveComplianceSigned({
  ...complianceFields,
  chainId: 1n,                    // MUST equal what was signed
  oracleAddress: "0x...",
  signedBundle: signed,
});
```

For ATTESTATION integrators, the provider must register a publisher EOA via the oracle owner (`oracle.setProviderPublisher`) and then publish credential roots (`oracle.publishCredentialRoot`) before any user can prove against that provider. Roots have a 48-hour TTL.

For COMPLIANCE_SIGNED / RISK_SCORE_SIGNED integrators, the provider's signing pubkey must be registered on the Oracle via `oracle.registerSignerPubkeyHash(signerPubkeyHash)` (read it from the daemon's `GET /pubkey-hash` or compute it locally via `computeSignerPubkeyHash`). Unregistered hashes revert with `InvalidSignerPubkeyHash`.

## [0.1.1] - 2026-04-25

First public release. Aligned with `erc-xochi-zkp@828a41b` (security hardening + emergency verifier revocation) and `erc-xochi-zkp@9527804`.

### Added

- **Single-tx batch submission**: `XochiOracle.submitBatch` now wraps the on-chain `submitComplianceBatch` (one atomic transaction, max 100 proofs per batch). Exposes `MAX_BATCH_SIZE` constant.
- **`XochiOracle.checkComplianceByType`**: query attestations filtered by proof type (e.g. require a `PATTERN` attestation).
- **Emergency verifier revocation** on `XochiVerifier`: `isVersionRevoked()` (read), `revokeVerifierVersion()` (owner-only write), `VerifierVersionRevoked` event in `VERIFIER_ABI`.
- **Typed contract errors** (`src/errors.ts`): Solidity reverts decode into named JS classes -- `SubmitterMismatchError`, `ProofAlreadyUsedError`, `ProofTimestampStaleError`, `BatchTooLargeError`, `EmptyBatchError`, `BatchLengthMismatchError`, `VersionRevokedError`, `TimelockNotElapsedError`, `TradeAlreadyExistsError`, `TradeNotFoundError`, `AttestationNotFoundError`. Base class `XochiContractError` for `instanceof` discrimination of any decoded revert. Helpers: `decodeContractError`, `withDecodedErrors`. All write methods on `XochiOracle`, `XochiVerifier`, and `SettlementRegistryClient` now surface typed errors.
- **Submitter type safety**: `submitter` field on all input builders and `generateTierProof` is now typed as viem `Address`. Runtime `validateSubmitter` rejects the zero address fail-fast (mirrors circuit `assert(submitter != 0)`).
- **Drift test for `DEFAULT_CONFIG_HASH`**: integration test asserts the hardcoded constant matches what the compliance circuit emits as `config_hash` for a single-provider proof. Catches upstream provider config changes before silent breakage.

### Changed

- **All 6 circuits now expose `submitter` as a public input.** Public input counts: pattern 5→6, attestation 5→6, membership 4→5, non_membership 4→5 (compliance and risk_score were already 6 and 8). The "submitter gap" -- where the SDK had to manually append submitter bytes to `publicInputsHex` for 4 proof types -- no longer exists. `PUBLIC_INPUT_COUNTS` in `constants.ts` is now the single source of truth and matches both circuit and Oracle expectations.
- `submitter` is now **required** on `PatternInput`, `AttestationInput`, `MembershipInput`, and `NonMembershipInput` (previously not present; the SDK appended bytes after-the-fact).
- Circuit artifacts pinned to **Noir `1.0.0-beta.20`** (`circuits.ts` + `circuits-browser.ts`). `@noir-lang/noir_js` runtime stays at `1.0.0-beta.19` (latest stable on npm; forward-compatible with beta.20 circuits).
- `EXPECTED_NOIR_VERSION` consolidated into `src/noir-version.ts` (was duplicated in `circuits.ts` + `circuits-browser.ts`).
- `XochiOracle`, `XochiVerifier`, and `SettlementRegistryClient` now require `WalletClient<Transport, Chain | undefined, Account>` (exported as `ConfiguredWalletClient`) for write operations. Killed `as any` casts on `writeContract`; viem-provided generics now check args at compile time. `XochiVerifier` constructor gains an optional `walletClient` + `chain` for revocation writes.
- `BatchSubmitResult` adds top-level `txHash` field. Per-submission `txHash` is retained for backwards compatibility but is identical across all entries (single tx).

### Fixed

- `XochiOracle.submitBatch` previously sent N sequential transactions; failures part-way through left the settlement in an inconsistent state. Now atomic via on-chain `submitComplianceBatch`.
- `NodeCircuitLoader` now tries both `circuits/<name>/target/<name>.json` (pre-beta.20 layout) and `circuits/target/<name>.json` (workspace layout, beta.20+) before throwing. Cross-repo consumers compiling with nargo beta.20 no longer see ENOENT.

### Tooling

- Prettier added (`prettier@^3.3.3`) with `.prettierrc.json` (`printWidth: 100`, `trailingComma: "all"`). New scripts: `npm run format` and `npm run format:check`. `prepublishOnly` now runs `format:check` before typecheck/test/build.
- Added `prepare` script that runs `npm run build`. Required for `npm install github:xochi-fi/xochi-sdk#<ref>` consumers, since npm doesn't run `prepublishOnly` for git-installed packages and `dist/` is gitignored.

## [0.1.0] - 2026-04-15

Initial scaffold (private).
