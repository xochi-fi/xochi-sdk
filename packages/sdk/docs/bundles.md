# Deployments, credential trees and proof bundles

## Deployment config

ERC-8262 publishes one address file per chain, `deployments/<chainId>.json` (schema version 1 or 2, defined in ERC-8262 `deployments/README.md`; 2 adds `providerConfig.providerSetHashes`, the provider sets bound to the config on an Oracle with the provider-set registry), written by its `RecordDeployment.s.sol` from verified on-chain state after `Deploy.s.sol` and again after `Bootstrap.s.sol`. It is the only source of the chain ID and contract addresses the SDK binds a proof to.

- `parseDeployment(json, expectedChainId)` validates a file with zod: every field present and no unknown ones, EIP-55 addresses, non-zero contracts, lowercase `bytes32`, `gitCommit` a 40-hex commit (with ERC-8262's `-dirty` suffix when the tree differed from it), `recordedAtBlock`, providers drawn from `providerConfig.providerIds` without duplicates. The expected chain is required and must be a supported one (`SUPPORTED_DEPLOYMENT_CHAIN_IDS`: `84532`, `11155111`, and `31337` for local chains), and the file must declare it; any other chain, Base `8453` included until the audited deploy, is refused. Errors name the field, not the value.
- `getDeployment(chainId)` returns the vendored copy in `src/deployments.published.ts`, or throws `DeploymentNotPublishedError`. Base Sepolia (`84532`) and Ethereum Sepolia (`11155111`) are vendored (`erc8262-testnet-v4`, the deploy of ERC-8262 `audit-candidate-1`, records at `b44215b`, schema 2); Base (`8453`) stays unpublished until the audited mainnet deploy.
- `deploymentProvider(deployment, id)` reads one provider's publisher, credential signer and `signerPubkeyHash`.
- `configProviders(deployment)` lists the providers inside `providerConfig.providerIds`: the only ones whose `signer_pubkey_hash` a 0x07 / 0x09 bundle may carry (`ProofBundler` checks config membership, not just presence) and the N of an M-of-N. A provider registered on the Oracle outside the config (0x04 credentials only, e.g. World ID's provider 4) is never in an address file; read its publisher and signer from the Oracle (`getProviderPublisher(id)`, `getCredentialSigner(id)`).

Vendoring: run `node packages/sdk/scripts/sync-deployments.mjs ../ERC-8262` after ERC-8262 commits an address file, together with the ERC-8262 pin in `.github/actions/erc8262/action.yml`. `test/deployments-drift.test.ts` holds the vendored copy to the file at the pinned commit (a published chain must match it value for value; an unpublished one stays `null`).

The on-chain state is the source of truth; read `providerConfigHash()`, `getCredentialSigner(id)` and `signerProvider(hash)` when certainty matters.

## Credential trees (0x04 issuer side)

A provider issues a credential by adding `leaf_hash_value(credential_hash)` to its depth-20 credentials tree and publishing the root. `CredentialTree.build(api, credentials)` mirrors the attestation circuit (`compute_credential_hash`, `leaf_hash_value`, domain-tagged internal nodes, empty subtrees `0`) and reproduces the circuit's own `Prover.toml` root. `tree.root` is what the provider publishes through `publishCredentialRoot`, signed by its credential signer (`@xochi/provider` `signCredentialRoot`, HSM-backed in production); `tree.issued(index)` is the holder's `IssuedCredential` (root, index, path).

The Oracle accepts a 0x04 proof only while the root is registered to the proof's provider, unrevoked and within `CREDENTIAL_ROOT_TTL` (48 hours) of publication; republish the root before then.

## Bundles

`new ProofBundler(prover, deployment)`:

| Method                  | Type | Binds from the deployment                        | Refuses before proving                                                                                                                                                           |
| ----------------------- | ---- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attestation`           | 0x04 | Oracle address and chain on the bundle           | (the Oracle checks the root and provider)                                                                                                                                        |
| `complianceSigned`      | 0x07 | `chainId`, `oracleAddress`, default `configHash` | a jurisdiction with a multi-provider floor above 1 (US, SG, UAE: `MultiProviderRequiredError`); an unbound `providerSetHash` (schema 2); a `signerPubkeyHash` not in `providers` |
| `complianceMultiSigned` | 0x09 | `chainId`, `oracleAddress`, default `configHash` | an unbound `providerSetHash` (schema 2); any active slot signer not in `providers`                                                                                               |

The signed types take the `timestamp` the providers signed (date it from the chain before requesting signatures). `providerSetHash` must be `0x` plus 64 hex digits and a canonical field element; unpadded hex and decimal are refused before proving, and a signed bundle's `providerSetHash` is read back from the proof's own word. Every bundle's public inputs are checked against `bundlePublicInputs` (the circuit's `pub` parameters in declaration order) before it is returned. For 0x04 the Oracle neither checks nor stores `providerSetHash` (the attestation records zero), so the bundle defaults it to zero.

`submitBundle({ publicClient, walletClient, deployment }, bundle)` takes the deployment the bundle was built for and treats the bundle as untrusted data. Before any RPC call it decodes the public inputs (refusing a word `>= r` with `NonCanonicalPublicInputError`, the Oracle's own error), and refuses a bundle whose chain or Oracle is not the deployment's (for 0x04, whose proof binds neither, this is the only Oracle check), a proof whose submitter or timestamp differs from the bundle's, a 0x07 / 0x09 proof binding another chain, Oracle, jurisdiction or `providerSetHash`, a 0x07 bundle for US, SG or UAE (`MultiProviderRequiredError`, as the v2 Oracle reverts), and a wallet account other than the proof's submitter. Then it checks that the public client's chain, the wallet client's RPC chain and its declared `chain` (when set) all equal the deployment's (a wallet without a `chain` signs for whatever chain its RPC is on, and both testnets deploy the Oracle at one CREATE2 address) and that the Oracle has code, and calls `submitCompliance` with the recency pre-check.

`decodeBundlePublicInputs(proofType, publicInputs)` reads the fields the Oracle reads (`ERC8262Oracle._validate*Inputs` layout), offline, with hex fields lowercase.

## Cross-package vectors

`@xochi/spec` `erc8262/bundle-vectors.json` (generator `erc8262/generate-bundles.ts`) carries one chain-agnostic 0x04 case (its proof binds no chain or Oracle) and 0x07 / 0x09 cases on both testnet chains, each with the provider's credential hash, leaf and root (0x04) or signed digest, RFC 6979 signature and `signer_pubkey_hash` (0x07, 0x09 slots); the public-input words; and the fields the Oracle decodes. The generator derives them with bb.js and noble from the circuit definitions, importing neither package:

- `@xochi/provider` `test/bundle-vectors.test.ts` reproduces the digests, signatures and signer hashes.
- `@xochi/sdk` `test/bundle-vectors.test.ts` reproduces the credential root, the public-input words and the decoded fields, and holds the layout to the bundled circuit ABIs.
- `@xochi/sdk` `test/integration-bundles.test.ts` deploys ERC-8262 with its own Deploy, RecordDeployment, Bootstrap and PublishCredentialRoot scripts on an anvil running as chain 84532 (from a clean `git clone --shared` of the checkout, code-size limits on), parses the address file `RecordDeployment` writes, and lands one 0x04, 0x07 and 0x09 bundle on that Oracle (stored `publicInputsHash` included).

## Live demo

`packages/sdk/scripts/demo-bundles.ts` produces and verifies each type against a published testnet deployment. It reads keys and API keys from files, never prints them, and takes addresses only from the deployment file (`getDeployment`, or `DEPLOYMENT_FILE`). The script submits transactions from the holder’s account. Its header lists the required inputs for each proof type.
