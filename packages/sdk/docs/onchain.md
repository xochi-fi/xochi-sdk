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
  // oracle.submitCompliance -> proofHash; settle on leg.venue; registry?.recordSubSettlement(tradeId, ...)
  received.push(actualOut);
}
const status = await registry?.legStatus(tradeId, oracle);
// status.readyToFinalize: prove the pattern, finalize; status.canAbandonWithoutProof: registry.abandonTrade(tradeId)
```

- **Leg proofs.** `legProofType` defaults to COMPLIANCE_MULTI_SIGNED (0x09) in US, SG and UAE and to 0x01 elsewhere. `planExecution` throws `MultiProviderRequiredError` for 0x01 / 0x07 where the jurisdiction refuses them (the Oracle reverts `SignedSignalsRequired` / `MultiProviderRequired`), split or not. Each 0x09 leg carries `legSigners` (M, default the jurisdiction's floor of 2) provider signatures over its own payload, collected within `MAX_PROOF_AGE` (1 hour) of its submission at each leg's time across the whole window; a `legSigners` below the floor throws at plan time. `proveLeg` re-checks the jurisdiction and refuses an input whose proof type, jurisdiction or M differs from the plan's.
- **Gas.** `maxGasUnits` (`0n` = unlimited) covers the whole trade: for N >= 2 legs `registerTrade`, every leg's `submitCompliance` and `recordSubSettlement`, the pattern proof and `finalizeTrade`, i.e. `3,196,000 + 3,379,500 * N` for 0x01 legs and `3,196,000 + 3,609,500 * N` for 0x09 with `DEFAULT_OVERHEAD_GAS` (provisional until ERC-8262 #38); for one leg its `submitCompliance` (3,227,000 for 0x01). Override through `VenueConstraints.overheadGas`. What is left is the venue budget; `planExecution` throws if it cannot pay for every leg at the cheapest qualified venue, and otherwise always finds an assignment, the largest legs getting the venue that hides the most of the value transfer.
- **Registry.** A plan of two or more legs needs `settlementRegistry` from the deployment; it is the zero address on mainnet and wherever the deploy skipped the registry, and then `planExecution` throws for N >= 2. Raise `splitThreshold` to settle unsplit there. `registerPlan` registers under the plan's own jurisdiction and refuses a plan made for another registry.
- **Venues.** Only venues in `venuePreference` the trust score qualifies for (shielded needs 50+; availability: [Privacy levels](tiers-privacy-scoring.md#privacy-levels)); no fallback to an unlisted venue. The score is caller-supplied; the settlement server enforces its own.
- **What this does not hide.** A venue hides at most a leg's value transfer: shielded hides amount and recipient, stealth only the recipient's identity, public nothing. On every venue each leg's `submitCompliance` and `recordSubSettlement` are L1 transactions from the subject, and `registerTrade` announces the subject and leg count before leg 0, so leg count, per-leg block timing, leg proof type and the linkage between legs are public. Stealth legs are linkable by their equal amounts and by block adjacency to `recordSubSettlement`, so a trade's one-time addresses cluster. Jitter and the 12 s spacing hide nothing while the registry links the legs, and a longer `diffusionWindow` gives searchers longer to trade against the announced flow. See XIP-2 [Privacy Model](https://github.com/xochi-fi/XIPs/blob/main/XIPS/xip-2.md#privacy-model) and [Security Considerations](https://github.com/xochi-fi/XIPs/blob/main/XIPS/xip-2.md#security-considerations).
- **Schedule.** Legs are at least 12 s apart, in index order, inside `diffusionWindow` <= `MAX_DIFFUSION_WINDOW` (601,200 s: the registry's 7-day trade TTL minus the Oracle's 1-hour `MAX_PROOF_AGE`). T0 is `getSettlement(tradeId).createdAt`.
- **Proving.** `provePlan(prover, plan, baseInput)` proves every 0x01 leg up front from one `ComplianceInput`. It refuses, before proving, a plan with `diffusionWindow > 0` (the Oracle refuses proofs older than 1 hour and requires non-decreasing proof timestamps per subject and jurisdiction), a plan whose legs are not 0x01 (so every US, SG and UAE plan), and a `RiskScoreInput` (the registry rejects 0x02 legs). Otherwise prove each leg with `proveLeg` just before submitting it, and never interleave two trades of one subject in one jurisdiction.
- **Slippage.** `maxSlippagePerSubTrade` bounds each leg's quote (you enforce it); `checkTotalDeviation` returns whether the cumulative shortfall against `referenceOut`, the next leg's quote included, stays within `maxTotalDeviationBps`. Without `referenceOut` the check is disabled and always passes.
- **Recorded legs.** `registry.legStatus(tradeId, oracle)` reads the trade and its recorded legs at one block: `complete`, `expired`, the `revoked` legs and `readyToFinalize`. Leg liveness for finalize and abort is revocation only (`isAttestationRevoked`): `isAttestationValid` also turns false when a leg's 24-hour attestation expires, which is normal inside a 7-day trade and does not block `finalizeTrade`. Do not finalize with a revoked leg; take the Abort path. Against an ERC-8262 #73 registry (`SETTLEMENT_REGISTRY_TARGET_ABI`; the published testnet registries predate it) `legStatus` also reports `abandoned`, and `canAbandonWithoutProof` when a revoked leg lets `abandonTrade` close the trade.
- **Abort.** Stop submitting legs; settled legs stay settled. On the shipped registry the trade cannot be finalized and anyone can `expireTrade` it after `createdAt + TRADE_TTL`; the unsettled remainder needs a new trade. Under the XIP-1 target (ERC-8262 #38, #39, not deployed) an abort with a recorded leg must call `abandonTrade` with a STRUCTURING pattern proof bound to the recorded legs before `expiresAt + RESOLUTION_GRACE`, or the trade blocks the subject and is then publicly flagged; a revoked leg is abandoned without a proof (XIP-1 L7: `registry.abandonTrade(tradeId)`, ERC-8262 #73, which reverts `NoRevokedLeg` otherwise), and the trade is not flagged.
