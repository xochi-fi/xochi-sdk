# On-chain clients and settlement

Part of the [`@xochi/sdk`](../README.md) reference. `ERC8262Oracle`, `ERC8262Verifier` and `SettlementRegistryClient` use viem: a `PublicClient` for reads and, for writes, a `ConfiguredWalletClient` (`WalletClient<Transport, Chain | undefined, Account>`, a bound account is required). `OracleLite` needs no viem. Specs for XIP-1/2: [XIPs](https://github.com/xochi-fi/XIPs).

## Oracle

```typescript
import { ERC8262Oracle, PROOF_TYPES } from "@xochi/sdk";

const oracle = new ERC8262Oracle("0x...", publicClient, walletClient, mainnet);

// Date the proof from the chain and submit within MAX_PROOF_AGE (README "Proof timestamps").
await oracle.submitCompliance({
  jurisdictionId: 0,
  proofType: PROOF_TYPES.COMPLIANCE,
  proof: result.proofHex,
  publicInputs: result.publicInputsHex,
  providerSetHash: "0x...",
});

const { valid, attestation } = await oracle.checkCompliance("0x...", 0);
const byType = await oracle.checkComplianceByType("0x...", 0, PROOF_TYPES.PATTERN);
const history = await oracle.getAttestationHistory("0x...", 0);
```

`checkCompliance` is `valid` only for `COMPLIANCE_PROOF_TYPES` (0x01, 0x07, 0x09); pass `{ acceptedProofTypes }` to accept others deliberately. The contract reports `meetsThreshold: true` for every proof type, so this policy is client-side until ERC-8262 enforces it on-chain. `ComplianceAttestation` carries `proofType` (uint8) between `jurisdictionId` and `meetsThreshold`, in both the viem and the `OracleLite` (`ComplianceAttestationLite`) shape.

On-chain limits: `MAX_PROOF_AGE` ([Proof timestamps](../README.md#proof-timestamps); when `proofTimestamp` is passed, `submitCompliance` pre-checks it with `assertProofRecent` against the latest block's time, not the local clock), and `MIN_TIME_WINDOW = 3600` / `MAX_TIME_WINDOW = 90 days` for PATTERN analysis (`TimeWindowTooSmall` / `TimeWindowTooLarge`; `buildPatternInputs` enforces the stricter `PATTERN_TIME_WINDOW_MIN` (24h) and the same `PATTERN_TIME_WINDOW_MAX` (90 days)). `assertProofRecent` / `isProofRecent` take an optional third argument, the reference time in unix seconds (default the local clock).

Beyond the calls above, the client wraps the Oracle's history queries (`getHistoricalProof`, `getAttestationHistoryPaginated`, `getProofType`, `isAttestationValid`, `isAttestationRevoked`, `invalidateAttestation`, `attestationTTL`), config / Merkle root / reporting threshold validation (`providerConfigHash`, `isValidConfig`, `isRevokedConfig`, `isValidMerkleRoot`, `isValidReportingThreshold`), the signer registry (`registerSignerPubkeyHash`, `revokeSignerPubkeyHash`, `isValidSignerPubkeyHash`, `signerProvider`) and credential roots (`setProviderPublisher`, `getProviderPublisher`, `setCredentialSigner`, `getCredentialSigner`, `publishCredentialRoot(providerId, root, cid, notBefore, notAfter, signature)`, `revokeCredentialRoot`, `isValidCredentialRoot`, `getCredentialRoot`).

`oracle.submitBatch({ batch, jurisdictionId, proofType, providerSetHash })` submits a `proveBatch`/`provePlan` result in one atomic `submitComplianceBatch` transaction, max 10 proofs (`MAX_BATCH_SIZE`, audit F-3), parses one `ComplianceVerified` event per sub-trade (the post-ERC-8262#54 event, which carries `proofType`) and returns `submissions[i].proofHash` for `SettlementRegistryClient` and `submissions[i].proofType` as the Oracle recorded it. If the batch lands but its receipt does not decode as expected, it throws a `BatchReceiptError` subclass carrying `txHash` and the decoded proof hashes (`OracleEventVersionError` for a pre-#54 Oracle).

## Verifier

```typescript
import { ERC8262Verifier, PROOF_TYPES } from "@xochi/sdk";

const verifier = new ERC8262Verifier("0x...", publicClient);
await verifier.verifyProof(PROOF_TYPES.COMPLIANCE, proofHex, publicInputsHex);
await verifier.verifyProofBatch(types, proofs, publicInputs); // all-or-nothing
await verifier.verifyProofAtVersion(PROOF_TYPES.COMPLIANCE, 1n, proofHex, publicInputsHex);
```

Reads: `getVerifier`, `getVerifierVersion`, `getVerifierAtVersion`, `isVersionRevoked`, `isVerifierRevoked`, `getPendingRevocation`, `revocationTimelock`. Owner-only (with a wallet client): `revokeVerifierVersion` emergency-revokes any non-current version, after which `verifyProofAtVersion` rejects it; the timelocked path is `proposeVersionRevocation` -> `executeVersionRevocation` (or `cancelVersionRevocation`). Verifier setup (`setVerifierInitial`, then `proposeVerifier` + `executeVerifierUpdate`) is the contract owner's and is not wrapped.

## OracleLite (no viem)

```typescript
import { OracleLite, PROOF_TYPES, assertProofRecent, decodeTierProofClaim } from "@xochi/sdk";

const oracle = new OracleLite({ address: "0x...", rpcUrl: "https://rpc.example.com" });
const status = await oracle.checkCompliance("0x...", 0); // same proof-type policy

const result = await oracle.verifyProof("0x...", PROOF_TYPES.RISK_SCORE, proofHex, publicInputsHex);
if (result.valid && result.publicInputs) {
  const { threshold, timestamp } = decodeTierProofClaim(result.publicInputs, {
    submitter: "0x...",
  });
  assertProofRecent(timestamp); // the proof's own time, not the attestation's block time
  // threshold: 25 | 50 | 75 | 100
}
```

`verifyProof`'s `valid` means the verifier accepted the proof, **not** a compliance verdict; read the claim from the verified public inputs. The wallet, jurisdiction and proof type are validated before any request, and the returned attestation is asserted to match the query. Each call times out after `timeoutMs` (default 15 s). For Cloudflare Workers and other environments without viem.

`verifyProof` simulates `submitCompliance` at the `latest` block (`verifyBlockTag`, default `"latest"`), where a chain-stamped proof is never refused as future-dated ([Proof timestamps](../README.md#proof-timestamps)). `verifyBlockTag: "pending"` is opt-in and unsafe on OP-stack chains (measurements: `OracleLiteConfig.verifyBlockTag`). `checkCompliance` and `checkComplianceByType` always read `latest`.

## Typed contract errors

Every write goes through viem's `writeContract` inside `withDecodedErrors`, so reverts decode to `ERC8262ContractError` subclasses (`SubmitterMismatchError`, `ProofAlreadyUsedError`, `BatchTooLargeError`, `VersionRevokedError`, `TradeNotFoundError`, `SettlementRootMismatchError`, ...; full list in `src/errors.ts`), `instanceof`-able. Undeclared ones are a plain `ERC8262ContractError` with `errorName` and `args`.

## Settlement splitting (XIP-1)

```typescript
import { planSplit, proveBatch, SettlementRegistryClient, PROOF_TYPES } from "@xochi/sdk";

// prover = new ERC8262Prover(loader, { client: publicClient }): proofs are dated from the chain
const plan = planSplit(500n * 10n ** 18n, 0, account.address, {
  splitThreshold: 100n * 10n ** 18n,
  maxSubTrades: 10,
  minSubTradeSize: 1n * 10n ** 18n,
});

// Register first: recordSubSettlement refuses a leg submitted before the trade's block.
const registry = new SettlementRegistryClient(registryAddr, publicClient, walletClient, chain);
await publicClient.waitForTransactionReceipt({
  hash: await registry.registerTrade(plan.tradeId, 0, plan.subTrades.length),
});

const batch = await proveBatch(prover, plan, complianceInput);
const { submissions } = await oracle.submitBatch({
  batch,
  jurisdictionId: 0,
  proofType: PROOF_TYPES.COMPLIANCE,
  providerSetHash: "0x...",
});
for (const s of submissions) await registry.recordSubSettlement(plan.tradeId, s.index, s.proofHash);

// After recording every sub-settlement, BEFORE proving the PATTERN proof:
const settlementRoot = await registry.computeSettlementRoot(plan.tradeId);
const { createdAt } = await registry.getSettlement(plan.tradeId);
const pattern = await prover.provePattern({
  ...patternInputs,
  analysisType: 1,
  submitter: account.address,
  settlementRoot,
  notBefore: createdAt, // the stamp is max(chain stamp, createdAt)
});
// submit it via oracle.submitCompliance, then:
await registry.finalizeTrade(plan.tradeId, patternProofHash, pattern.publicInputsHex);
```

`planSplit` plans at most `MAX_SUB_TRADES` (16) legs, the registry's cap and the pattern circuit's capacity (`amounts[16]`): `maxSubTrades` above 16 throws, and `registerPlan` refuses a hand-built plan of more than 16 legs before sending.

Finalization accepts only an anti-structuring (`analysisType: 1`) PATTERN proof committing to `computeSettlementRoot`; any other root passes the Oracle but reverts `finalizeTrade`. The PATTERN proof's own `timestamp` must be at or after the trade's `createdAt` (`PatternProofPredatesTradeError` otherwise; legs submitted before registration revert `AttestationPredatesTrade` at `recordSubSettlement`). A chain stamp can trail `createdAt` when the local clock trails the chain head, so pass `notBefore: createdAt`: without an explicit `timestamp` the stamp becomes `max(default stamp, createdAt)`, and an explicit `timestamp` before it throws `PatternTimestampPredatesTradeError` before proving, rather than after the Oracle has consumed the proof. RISK_SCORE and PATTERN proofs never ratchet: submit them in any order within `MAX_PROOF_AGE`. `SettlementRegistryClient` also wraps `expireTrade`, `getSettlement` and `getSubSettlements`.

## Execution planning (XIP-2)

[XIP-2](https://github.com/xochi-fi/XIPs/blob/main/XIPS/xip-2.md) plans a split trade; the caller executes it leg by leg. Planning is synchronous and pure except for the scheduler's CSPRNG jitter: the SDK never sleeps, sends or re-plans.

```typescript
import {
  planExecution,
  checkTotalDeviation,
  proveLeg,
  getDeployment,
  SettlementRegistryClient,
  DEFAULT_GAS_ESTIMATES,
} from "@xochi/sdk";

const deployment = getDeployment(chainId);
const plan = planExecution(
  500n * 10n ** 18n,
  1, // US: legs default to 0x09 with M = 2 provider signatures each
  account.address,
  { trustScore: 60, gasEstimates: DEFAULT_GAS_ESTIMATES },
  {
    maxGasUnits: 25_000_000n,
    maxTotalDeviationBps: 100,
    diffusionWindow: 300,
    settlementRegistry: deployment.contracts.SettlementRegistry, // zero: no split possible
  },
  referenceOut, // quoted output for the whole amount, now
);
// plan.subTrades[i].venue: "public" | "stealth" | "shielded"; targetTimestamp: seconds after T0
// plan.estimatedGas: whole-trade gas units; plan.venueBudget: venue gas left after the overhead

// One leg is not a split: no registry, no recordSubSettlement, no pattern proof.
const registry =
  plan.subTrades.length > 1
    ? new SettlementRegistryClient(
        plan.config.settlementRegistry,
        publicClient,
        walletClient,
        chain,
      )
    : undefined;
const tradeId = (await registry?.registerPlan(plan))?.tradeId; // the registry's id, not plan.tradeId
const received: bigint[] = [];
for (const leg of plan.subTrades) {
  // at or after T0 + leg.targetTimestamp, in index order:
  // re-check the score still qualifies leg.venue and the venue budget covers the remaining
  // legs (else re-plan them with assignVenues, or abort); refuse a quote above maxSlippagePerSubTrade
  if (!checkTotalDeviation(plan, received, quotedOut)) break; // stop: take the Abort path
  // just in time: M provider signatures over a timestamp from the chain head, collected now
  const proof = await proveLeg(prover, plan, { proofType: 0x09, input: await signLeg(leg) });
  // ERC-8262 main registry: before moving value, (await registry?.legStatus(tradeId, oracle))
  // ?.unprovableCause must be 0, else recordSubSettlement reverts TradeUnprovable: stop, keep marking
  // oracle.submitCompliance -> proofHash; settle on leg.venue; registry?.recordSubSettlement(tradeId, ...)
  received.push(actualOut);
}
const status = await registry?.legStatus(tradeId, oracle);
// status.readyToFinalize: prove the pattern, finalize; status.canAbandonWithoutProof: registry.abandonTrade(tradeId)
// keeper, every poll until the trade closes (bounded: at most one mark per resume or day of
// extension, one seal; waits for the receipt, throws TransactionRevertedError if it reverted):
// await registry.markIfBlocked(tradeId, oracle, { fromBlock: registrationBlock }) // one poll at a time per trade
```

- **Leg proofs.** `legProofType` defaults to COMPLIANCE_MULTI_SIGNED (0x09) in US, SG and UAE and to 0x01 elsewhere. `planExecution` throws `MultiProviderRequiredError` for 0x01 / 0x07 where the jurisdiction refuses them (the Oracle reverts `SignedSignalsRequired` / `MultiProviderRequired`), split or not. Each 0x09 leg carries `legSigners` (M, default the jurisdiction's floor of 2) provider signatures over its own payload, collected within `MAX_PROOF_AGE` (1 hour) of its submission at each leg's time across the whole window; a `legSigners` below the floor throws at plan time. `proveLeg` re-checks the jurisdiction and refuses an input whose proof type, jurisdiction or M differs from the plan's.
- **Gas.** `maxGasUnits` (`0n` = unlimited) covers the whole trade: for N >= 2 legs `registerTrade`, every leg's `submitCompliance` and `recordSubSettlement`, the pattern proof and `finalizeTrade`, i.e. `3,218,000 + 3,428,300 * N` for 0x01 legs and `3,218,000 + 3,658,300 * N` for 0x09 with `DEFAULT_OVERHEAD_GAS` (whole-transaction gas measured at ERC-8262 main `78eab2c`, `forge test --isolate`; `src/settlement-gas.ts`), 2 <= N <= 16; for one leg its `submitCompliance` (3,231,000 for 0x01). `recordSubSettlement` is budgeted at its highest mean per leg (186,000; leg 2 of a 3+-leg trade alone costs about 215,000); an attestation invalidation or verifier revocation anywhere during the trade makes the next record rescan every recorded leg once (up to about 351,000 gas at leg 16), which the default does not cover. `markBlocked` (about 102,000) and `abandonTrade` (about 58,000) are outside the overhead. Override through `VenueConstraints.overheadGas`. What is left is the venue budget; `planExecution` throws if it cannot pay for every leg at the cheapest qualified venue, and otherwise always finds an assignment, the largest legs getting the venue that hides the most of the value transfer.
- **Registry.** A plan of two or more legs needs `settlementRegistry` from the deployment; it is the zero address on mainnet and wherever the deploy skipped the registry, and then `planExecution` throws for N >= 2. Raise `splitThreshold` to settle unsplit there. `registerPlan` registers under the plan's own jurisdiction and refuses a plan made for another registry.
- **Venues.** Only venues in `venuePreference` the trust score qualifies for (shielded needs 50+; availability: [Privacy levels](tiers-privacy-scoring.md#privacy-levels)); no fallback to an unlisted venue. The score is caller-supplied; the settlement server enforces its own.
- **What this does not hide.** A venue hides at most a leg's value transfer: shielded hides amount and recipient, stealth only the recipient's identity, public nothing. On every venue each leg's `submitCompliance` and `recordSubSettlement` are L1 transactions from the subject, and `registerTrade` announces the subject and leg count before leg 0, so leg count, per-leg block timing, leg proof type and the linkage between legs are public. Stealth legs are linkable by their equal amounts and by block adjacency to `recordSubSettlement`, so a trade's one-time addresses cluster. Jitter and the 12 s spacing hide nothing while the registry links the legs, and a longer `diffusionWindow` gives searchers longer to trade against the announced flow. See XIP-2 [Privacy Model](https://github.com/xochi-fi/XIPs/blob/main/XIPS/xip-2.md#privacy-model) and [Security Considerations](https://github.com/xochi-fi/XIPs/blob/main/XIPS/xip-2.md#security-considerations).
- **Schedule.** Legs are at least 12 s apart, in index order, inside `diffusionWindow` <= `MAX_DIFFUSION_WINDOW` (601,200 s: the registry's 7-day trade TTL minus the Oracle's 1-hour `MAX_PROOF_AGE`). T0 is `getSettlement(tradeId).createdAt`. The schedule counts on the initial 7 days only; `expiresAt` moves later only through `markBlocked` while a governance block stops the trade.
- **Proving.** `provePlan(prover, plan, baseInput)` proves every 0x01 leg up front from one `ComplianceInput`. It refuses, before proving, a plan with `diffusionWindow > 0` (the Oracle refuses proofs older than 1 hour and requires non-decreasing proof timestamps per subject and jurisdiction), a plan whose legs are not 0x01 (so every US, SG and UAE plan), and a `RiskScoreInput` (the registry rejects 0x02 legs). Otherwise prove each leg with `proveLeg` just before submitting it, and never interleave two trades of one subject in one jurisdiction.
- **Slippage.** `maxSlippagePerSubTrade` bounds each leg's quote (you enforce it); `checkTotalDeviation` returns whether the cumulative shortfall against `referenceOut`, the next leg's quote included, stays within `maxTotalDeviationBps`. Without `referenceOut` the check is disabled and always passes.
- **Recorded legs.** `registry.legStatus(tradeId, oracle)` reads the trade and its recorded legs at one block: `complete`, `expired`, the `revoked` legs and `readyToFinalize`. Leg liveness for finalize and abort is revocation only (`isAttestationRevoked`): `isAttestationValid` also turns false when a leg's 24-hour attestation expires, which is normal inside a trade of 7 days or more and does not block `finalizeTrade`. Do not finalize with a revoked leg; take the Abort path. Against an ERC-8262 main registry (`SETTLEMENT_REGISTRY_TARGET_ABI`, #73 + #76; the published testnet registries predate it, and its constructor refuses their Oracle and router) `legStatus` also reports `abandoned`, the live XIP-1 L7 `unprovableCause`, `canAbandonWithoutProof` and `abandonCause` (the registry's `canAbandon`), and `markBlockedDue`. `readyToFinalize` also needs no L7 cause.
- **Governance blocks (XIP-1 L7 causes, L8 marking and sealing; ERC-8262 main).** `UNPROVABLE_CAUSE`: 1 a recorded leg revoked, 2 the trade's copied reporting threshold revoked, 3 the Oracle refuses PATTERN proofs (Oracle or PATTERN paused, or no PATTERN verifier at the router). While any holds, `recordSubSettlement` reverts `TradeUnprovableError` and the trade cannot finalize, so check `unprovableCause` before moving a leg's value. Keeper duty (XIP-1 L8; `markBlocked`, permissionless; `markIfBlocked` sends it when `markBlockedDue`, waits for the receipt and throws `TransactionRevertedError` if it was mined reverted): mark when a cause is first seen and again after any unpause or other Oracle or router resume while it holds, since a resume breaks the recorded block and only a new mark restarts it; past `expiresAt`, seal once at the first block where `canAbandon` is open, for any cause, because a resume before anyone seals or abandons closes a cause 2 or 3 abandon for good. The duty is bounded so a keeper can poll every block: `markBlockedDue` reads the trade's `TradeMarkedBlocked` logs (from `MarkPolicy.fromBlock`, the registration block, default the first block at the trade's `createdAt`, searched back from the latest block so history-expired nodes serve it, a block read retried once and one within 1,024 blocks of the latest that still fails making the poll's logs unreadable, never moving the scan up to the head, and an earlier bound from a previous poll kept while the search stays inexact; in pages of at most `maxLogRange` blocks, default 5,000 (set it to your provider's cap), halved down to `minLogRange` (default `maxLogRange / 64`, at least 1; lower it for a provider capped below that) per trade when the RPC's message names a range or result size (a bare JSON-RPC -32005 or a rate limit is not one, and a size cap such as Alchemy's "Log response size exceeded" is a range cap) and doubled back after 8 pages served, each page kept so a failed scan resumes where it stopped; `maxLogPages`, default unlimited, caps the requests one poll sends, so a long first scan is spread over polls, each reading as unreadable until it completes) and the resume epoch, and is due only for a first mark, a resume since the last mark, a re-mark that moves `expiresAt` by at least `extensionStep` (default a day), or a missing seal (`markBlockedReason`); repeating a mark inside one block or a seal changes nothing on the registry. Logs are cached only once `confirmations` deep (default 64) and a mark `markIfBlocked` sent counts only while its receipt stays in the chain, so a mark or seal a reorg removes is due again; logs that cannot be read make the duty due (`first`, or `seal` past `expiresAt`) instead of throwing. When the node cannot serve the state before a mark's block, its resume epoch is taken from a known mark of the trade with the same `blockedSince` (the registry keeps it within an epoch, so two such keepers do not re-mark each other), else it is unknown and reads as a resume once; `markIfBlocked` records the epoch of its own marks and forgets it, with every epoch inferred from it, when a reorg removes the mark. It sends each mark with 20% gas over the estimate, at least 150,000, as `markBlocked`'s writes depend on `block.timestamp`. Cause 1 is permanent on `78eab2c`, so its seal changes nothing either; it is sent anyway, as XIP-1 L8 asks a seal for any open cause and L9 (#39, cause 1 needs a proof) will change what a cause 1 seal means. Each mark before `expiresAt` keeps the trade a full TTL after the observed block, up to `createdAt + 14 days`, and a block first seen in its last day still gets a day after its start, never past `createdAt + 90 days` (`MAX_TRADE_LIFETIME_SECONDS`): `expiresAt` can exceed 14 days, so read it, never cache a maximum.
- **Abort.** Stop submitting legs; settled legs stay settled. On the shipped registry the trade cannot be finalized and anyone can `expireTrade` it after `expiresAt` (on main, not once abandoned: `TradeAlreadyAbandoned`); the unsettled remainder needs a new trade. Under the XIP-1 target an abort with a recorded leg must call `abandonTrade` with a STRUCTURING pattern proof bound to the recorded legs before `min(expiresAt + RESOLUTION_GRACE, createdAt + 90 days)` (a closing proof's window cannot reach further back; ERC-8262 #39, not on main), or the trade blocks the subject and is then publicly flagged. A governance block is abandoned without a proof and unflagged (XIP-1 L7: `registry.abandonTrade(tradeId)`, ERC-8262 main): cause 1 at once, before or after `expiresAt` and after `expireTrade`; cause 2 at once after a completed rotation; otherwise causes 2 and 3 only past `expiresAt`, while the block a mark recorded at least a day before `expiresAt` held unbroken, or once sealed. Check `canAbandon` first: the registry reverts `ClosingNotBlockedError` when no cause holds and `ClosingBlockedTransientlyError` while a transient one cannot close yet.
