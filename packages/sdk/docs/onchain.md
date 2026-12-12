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
import { planExecution, checkTotalDeviation, proveLeg, DEFAULT_GAS_ESTIMATES } from "@xochi/sdk";

const plan = planExecution(
  500n * 10n ** 18n,
  1, // US: only 0x09 legs with M >= 2
  account.address,
  { trustScore: 60, gasEstimates: DEFAULT_GAS_ESTIMATES, overheadGas }, // overheadGas: 0x09 is not benchmarked
  {
    legProof: { proofType: 0x09, thresholdM: 2 },
    maxGasUnits: 25_000_000n,
    maxTotalDeviationBps: 100,
    diffusionWindow: 300,
  },
  referenceOut, // quoted output for the whole amount, now
);
// plan.subTrades[i].venue: "public" | "stealth" | "shielded"; targetTimestamp: seconds after T0
// plan.estimatedGas: whole-trade gas units; plan.venueBudget: venue gas left after the overhead

const registered = await registry.registerPlan(plan, plan.jurisdictionId); // undefined for one leg
const tradeId = registered?.tradeId; // the registry's id: use it, not plan.tradeId
const received: bigint[] = [];
for (const [i, leg] of plan.subTrades.entries()) {
  // at or after T0 + leg.targetTimestamp, in index order:
  if (!checkTotalDeviation(plan, received, quotedOut).withinBound) break; // stop: see Abort
  // just in time: the source dates the leg from the chain head and collects M signatures now
  const proof = await proveLeg(prover, plan, i, collectLegSignatures);
  // oracle.submitCompliance -> proofHash; settle on leg.venue; registry.recordSubSettlement(tradeId, ...)
  received.push(actualOut);
}
```

- **Leg proofs.** Every leg carries `plan.legProof`, checked at plan time against the Oracle's jurisdiction policy: EU and UK accept 0x01 (the default), 0x07 and 0x09; US, SG and UAE accept only COMPLIANCE_MULTI_SIGNED (0x09) with `thresholdM` at least the jurisdiction's floor (2), so a plan there must set `legProof`, and `planExecution` throws `MultiProviderRequiredError` for 0x01 / 0x07 or an error for a missing `legProof` or a lower M. `proveLeg` and `provePlan` take a `LegInputSource`, called when a leg is about to be proved: for 0x09 it must collect M provider signatures over a timestamp from the chain head, within `MAX_PROOF_AGE` of the leg's submission, at each leg's time across the whole window.
- **Gas.** `maxGasUnits` (`0n` = unlimited) covers the whole trade: for N >= 2 legs `registerTrade`, every leg's `submitCompliance` and `recordSubSettlement`, the pattern proof and `finalizeTrade`, i.e. `3,285,000 + 3,428,500 * N` with `DEFAULT_OVERHEAD_GAS` (0x01 legs; provisional until ERC-8262 #38); for one leg its `submitCompliance`. A budget for 0x07 or 0x09 legs needs `VenueConstraints.overheadGas`. What is left is the venue budget; `planExecution` throws if it cannot pay for every leg at the cheapest qualified venue, and otherwise always finds an assignment, the largest legs getting the most private venue.
- **Venues.** Only venues in `venuePreference` the trust score qualifies for (shielded needs 50+; availability: [Privacy levels](tiers-privacy-scoring.md#privacy-levels)); no fallback to an unlisted venue. The score is caller-supplied; the settlement server enforces its own.
- **Schedule.** Legs are at least 12 s apart, in index order, inside `diffusionWindow` <= `MAX_DIFFUSION_WINDOW` (601,200 s: the registry's 7-day trade TTL minus the Oracle's 1-hour `MAX_PROOF_AGE`). T0 is `getSettlement(tradeId).createdAt`.
- **Proving.** `provePlan` proves every leg up front and refuses a plan with `diffusionWindow > 0`: the Oracle refuses proofs older than 1 hour and requires non-decreasing proof timestamps per subject and jurisdiction, so a diffused plan proves each leg with `proveLeg` just before submitting it, and two trades of one subject in one jurisdiction never interleave.
- **Slippage.** `maxSlippagePerSubTrade` bounds each leg's quote (you enforce it); `checkTotalDeviation` applies `maxTotalDeviationBps` to the cumulative shortfall against `referenceOut`, the next leg's quote included, and throws for a plan without `referenceOut`.
- **Recorded legs.** `registry.revokedLegs(tradeId, oracle)` lists recorded legs whose attestation was revoked; check it before finalizing. It uses `isAttestationRevoked`: `isAttestationValid` also turns false when a leg's 24-hour attestation expires, which is normal inside a 7-day trade.
- **Abort.** Stop submitting legs; settled legs stay settled. On the shipped registry the trade then expires unfinalized. Under the XIP-1 target (ERC-8262 #39, not deployed), a lapsed trade with a recorded leg must be closed with `abandonTrade` and a bound pattern proof or it is flagged, so do not rely on expiry as the abort path.
- **One leg.** A plan with one leg is not a split: `registerPlan` sends nothing, and there is no `recordSubSettlement` or pattern proof. The leg still carries the jurisdiction's leg proof type.
