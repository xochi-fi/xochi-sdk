# @xochi/sdk

[![npm](https://img.shields.io/npm/v/@xochi/sdk)](https://www.npmjs.com/package/@xochi/sdk)

Client-side [ERC-8262](https://github.com/xochi-fi/ERC-8262) ZK compliance proofs (Noir, Barretenberg UltraHonk), EVM-verifiable, plus trust tiers, privacy levels, attestation scoring, settlement splitting (XIP-1) and execution planning (XIP-2).

Other packages: [package chooser](https://github.com/xochi-fi/xochi-sdk#packages). Security reports: [SECURITY.md](https://github.com/xochi-fi/xochi-sdk/blob/main/SECURITY.md).

## Install

```bash
npm install @xochi/sdk viem
```

Peer dependency: `viem@^2.22.12`. ESM-only; `require()` works on Node 22.12+.

The root entry pulls `@noir-lang/noir_js` and `@aztec-foundation/bb.js` (several MB of WASM). Light entry points: `@xochi/sdk/tiers`, `@xochi/sdk/scoring`, `@xochi/sdk/constants`, `@xochi/sdk/abis`, `@xochi/sdk/oracle-lite`, `@xochi/sdk/deployments`.

## Quick start

```typescript
import { ERC8262Prover, getDeployment, type ComplianceInput } from "@xochi/sdk";
import { BundledCircuitLoader } from "@xochi/sdk/node";

// publicClient is a viem client on Base Sepolia. It supplies the proof timestamp.
const { providerConfig } = getDeployment(84532);
const provider = providerConfig.providerSetHashes?.find((set) => set.label === "provider-1-single");
if (!provider) throw new Error("Provider 1 is not bound to this config");
const prover = new ERC8262Prover(new BundledCircuitLoader(), { client: publicClient });

const complianceInput: ComplianceInput = {
  score: 25, // provider 1, on a 0–100 scale
  jurisdictionId: 0, // EU
  providerSetHash: provider.hash,
  configHash: providerConfig.configHash,
  submitter: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", // the on-chain msg.sender
};
const result = await prover.proveCompliance(complianceInput);

// result.proofHex and result.publicInputsHex are ready for on-chain submission
const valid = await prover.verify("compliance", result.proof, result.publicInputs);

await prover.destroy();
```

For multiple providers, replace `score` with e.g. `{ signals: [25, 30], weights: [50, 50], providerIds: ["1", "2"] }` and use the matching provider set and config. See [input builders](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/docs/signed-proofs.md#input-builders).

## Proof types

| ID   | Type                    | Circuit                   | Public inputs | Method                         | Use case                                      |
| ---- | ----------------------- | ------------------------- | ------------- | ------------------------------ | --------------------------------------------- |
| 0x01 | Compliance              | `compliance`              | 6             | `proveCompliance()`            | Risk score below jurisdiction threshold       |
| 0x02 | Risk Score              | `risk_score`              | 9             | `proveRiskScore()`             | Custom threshold (GT/LT) or range proofs      |
| 0x03 | Pattern                 | `pattern`                 | 8             | `provePattern()`               | Anti-structuring, velocity, round amounts     |
| 0x04 | Attestation             | `attestation`             | 6             | `proveAttestation()`           | KYC/credential verification                   |
| 0x05 | Membership              | `membership`              | 5             | `proveMembership()`            | Merkle inclusion (whitelist)                  |
| 0x06 | Non-Membership          | `non_membership`          | 5             | `proveNonMembership()`         | Sorted Merkle adjacency (sanctions exclusion) |
| 0x07 | Compliance Signed       | `compliance_signed`       | 9             | `proveComplianceSigned()`      | Compliance with provider-signed signals       |
| 0x08 | Risk Score Signed       | `risk_score_signed`       | 12            | `proveRiskScoreSigned()`       | Risk score with provider-signed signals       |
| 0x09 | Compliance Multi-Signed | `compliance_multi_signed` | 14            | `proveComplianceMultiSigned()` | M-of-N provider signatures (up to 5 slots)    |

IDs, circuit names and public-input counts match ERC-8262's `ProofTypes` (`PROOF_TYPES`, `proofTypeToCircuit`, `circuitToProofType`, `PUBLIC_INPUT_COUNTS`). Every circuit exposes `submitter` and a [proof timestamp](#proof-timestamps). RISK_SCORE and PATTERN take an optional `timestamp` at public input index 7 (zero-based). It precedes `submitter` in RISK_SCORE and follows [`settlement_root`](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/docs/onchain.md#settlement-splitting-xip-1) in PATTERN. Each signed type uses its own domain tag and binds `chain_id`, `oracle_address` and the signed timestamp in the provider digest. `0x0a` is reserved for `compliance_multi_signed_large` (N > 5).

## Proof timestamps

The Oracle rejects a proof whose timestamp is after `block.timestamp` (`ProofTimestampInFuture`) or more than `MAX_PROOF_AGE` (1 hour) before it (`ProofTimestampStale`). There is no tolerance for a future timestamp, so date proofs from the chain, not the local clock: a client whose clock runs ahead of the target chain (clock skew, a chain lagging real time, a test chain behind it), or a proof stamped in the second after the latest block, reverts until a later block lands.

- `new ERC8262Prover(loader, { client })` dates every unsigned proof given no `timestamp` (`currentTimestamp` for attestation) with `chainProofTimestamp(client)`: the earlier of the local clock and the latest block's timestamp (one RPC read per proof). Its chain stamps never go backwards (a high-water mark), so a load-balanced RPC whose `latest` steps back cannot date a later proof of a batch before an earlier one; an explicit `timestamp` neither reads nor moves the mark.
- `generateTierProof` / `generateHighestTierProof` take `{ client }` (same default) or an explicit `{ timestamp }` (unix seconds as a string, like the builders').
- Without a client, the builders and tier proofs fall back to the local clock and carry the risk above.
- A chain more than `MAX_PROOF_AGE` ahead of the local clock (a warped dev or fork chain: `evm_increaseTime`, `vm.warp`) makes `chainProofTimestamp` throw `ChainAheadOfClockError`, since a stamp capped at the local clock would be stale on arrival: pass an explicit `timestamp` there.

```typescript
import { chainProofTimestamp } from "@xochi/sdk";

const timestamp = await chainProofTimestamp(publicClient); // min(local clock, latest block time), as a string
const result = await prover.proveRiskScore({ ...input, timestamp });
// submit within MAX_PROOF_AGE of `timestamp`
```

For the signed types, read it before requesting the signature: the provider signs the same timestamp, so the prover never re-dates them.

Check proofs at the latest block: a chain stamp is at or below the latest block's timestamp, which never exceeds that of the block that includes the submission. `submitCompliance`'s optional `proofTimestamp` pre-check and `OracleLite.verifyProof`'s simulation (`verifyBlockTag`, default `"latest"`) both run there, as viem's gas estimation does. `verifyBlockTag: "pending"` is opt-in and unsafe on OP-stack chains (measurements: `OracleLiteConfig.verifyBlockTag`).

## Provider-signed proofs

The signed types (`0x07`, `0x08`, `0x09`) prove over signals signed by [`@xochi/provider`](https://github.com/xochi-fi/xochi-sdk/tree/main/packages/provider#readme); this package does not depend on it. For 0x07, replace `proveCompliance` in the [quick start](#quick-start) with the call below and verify with `"compliance_signed"`. The provider must have signed the same `complianceInput`, timestamp, chain ID and Oracle address.

```typescript
const result = await prover.proveComplianceSigned({
  ...complianceInput,
  timestamp: String(signedTimestamp), // signed Unix seconds, see Proof timestamps
  chainId,
  oracleAddress,
  signedBundle: signed, // from signSignals, for proofType 0x07
});
```

## Deployments and proof bundles

Chain IDs and Oracle addresses come from ERC-8262's published `deployments/<chainId>.json`, never from literals. `getDeployment(chainId)` returns the copy vendored in this package and throws `DeploymentNotPublishedError` for a chain ERC-8262 has not published. Base Sepolia `84532` and Ethereum Sepolia `11155111` carry the `erc8262-testnet-v4` deployment (the deploy of ERC-8262 `audit-candidate-1`, records at ERC-8262 `b44215b`: Oracle `0x8d4C0fE05503Fb2e693bC315fe617BB675A10557`, schema 2, which binds `provider_set_hash` to the config and refuses single-provider 0x01 / 0x07 where the jurisdiction's multi-provider floor is above 1: US, SG, UAE); Base `8453` stays unpublished until the audited mainnet deploy. `parseDeployment(json, chainId)` validates an address file for a supported chain (zod, schema version 1 or 2; version 2 adds `providerConfig.providerSetHashes`). `computeProviderSetHash`, `computeConfigHash` and `canonicalProviderSetHash` compute ERC-8262's `provider_set_hash` and `config_hash`. Import the hash helpers from `@xochi/sdk`. The light `@xochi/sdk/deployments` subpath exports `getDeployment` and `parseDeployment`.

`ProofBundler` builds a submit-ready `ProofBundle` for `0x04` (credential), `0x07` and `0x09`, binding the deployment's chain and Oracle and refusing provider signers the deployment does not register. `submitBundle` sends it with a viem `PublicClient` and a `WalletClient<Transport, Chain | undefined, Account>` on the deployment chain. The wallet account must match the proof’s submitter.

```typescript
import { CredentialTree, ProofBundler, getDeployment, submitBundle } from "@xochi/sdk";

const deployment = getDeployment(84532);
const bundler = new ProofBundler(prover, deployment);
// Provider side: build the tree, then publish `tree.root` with a credential-signer signature.
const tree = await CredentialTree.build(api, [credential]);
const bundle = await bundler.attestation({ credential: tree.issued(0), jurisdictionId: 0 });
await submitBundle({ publicClient, walletClient, deployment }, bundle);
```

Details, the cross-package vectors and the live demo script: [proof bundles](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/docs/bundles.md).

## Safety rules

- `submitter` must be the address that submits the proof; the Oracle rejects any other `msg.sender`.
- Date proofs from the chain, not the local clock, and submit within `MAX_PROOF_AGE` of the timestamp; signed proofs expire `MAX_PROOF_AGE` after signing ([Proof timestamps](#proof-timestamps)).
- Tier proofs are self-attested: never grant fees or privacy from one.
- `OracleLite.verifyProof`'s `valid` is not a compliance verdict; read the verified public inputs.

## Reference

- [Tiers, privacy levels, scoring and tier proofs](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/docs/tiers-privacy-scoring.md)
- [Provider-signed proofs, input builders and loaders](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/docs/signed-proofs.md)
- [On-chain clients, typed errors, XIP-1 settlement and XIP-2 planning](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/docs/onchain.md)
- [Deployments, credential trees and proof bundles (0x04 / 0x07 / 0x09)](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/docs/bundles.md)
- [CHANGELOG](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/CHANGELOG.md)

## License

MIT
