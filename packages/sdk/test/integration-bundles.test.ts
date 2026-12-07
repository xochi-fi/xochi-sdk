/**
 * Proof bundles end to end on a local ERC-8262 deployment made by ERC-8262's
 * own scripts (Deploy, Bootstrap, PublishCredentialRoot) on an anvil running
 * as Base Sepolia (84532):
 *
 *   ERC-8262 scripts -> deployments/84532.json -> parseDeployment
 *   @xochi/provider  -> credential-root signature, 0x07 / 0x09 signatures
 *   @xochi/sdk       -> ProofBundler (0x04, 0x07, 0x09) -> submitBundle
 *   ERC8262Oracle    -> accepts each bundle and records it
 *
 * Each proof's public inputs must equal `bundlePublicInputs` (the SDK's
 * layout, checked by the circuit itself here) and decode to the request's
 * fields by the Oracle's layout; the Oracle's acceptance and stored
 * `publicInputsHash` are the side this repo cannot edit.
 *
 * Needs anvil, forge and an ERC-8262 checkout with the per-chain deploy
 * scripts (ERC-8262 #27), built. Skips locally without them; fails in CI.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Barretenberg } from "@aztec-foundation/bb.js";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  hexToBytes,
  http,
  keccak256,
  type Address,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { getBlock } from "viem/actions";

import { BundledCircuitLoader } from "../src/circuits.js";
import {
  CredentialTree,
  ERC8262Oracle,
  ERC8262Prover,
  PROOF_TYPES,
  ProofBundler,
  decodeBundlePublicInputs,
  submitBundle,
  type ProofBundle,
} from "../src/index.js";
import {
  RawPrivateKeyLoader,
  bytesToHex,
  computeSignerPubkeyHash,
  loadLocalSigner,
  signCredentialRoot,
  signSignals,
  signSlotPayload,
  type DestroyableDigestSigner,
} from "@xochi/provider";
import {
  ANVIL_ADDRESSES,
  ANVIL_KEYS,
  deployLocalErc8262,
  hasDeployScripts,
  startAnvil,
  type LocalErc8262,
} from "./erc8262-local.js";

const CHAIN_ID = 84532;
/** Test-only provider signing keys (one key per provider signs both roles, as the daemon does). */
const PROVIDER_KEYS = [0x31, 0x32, 0x33].map((seed) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : i)),
);
const ALICE_INDEX = 7;
const ALICE = ANVIL_ADDRESSES[ALICE_INDEX] as Address;
const PROVIDER_SET_HASH =
  "0x14b6becf762f80a24078e62fc9a7eca246b8e406d19962dda817b173f30a94b2" as const;

const available = hasDeployScripts();
if (!available && process.env.CI) {
  throw new Error("ERC-8262 deploy scripts missing from the checkout; CI must run this suite");
}

describe.skipIf(!available)("proof bundles on a local ERC-8262 deployment (84532)", () => {
  let api: Barretenberg;
  let signers: DestroyableDigestSigner[];
  let local: LocalErc8262;
  let publicClient: PublicClient;
  let prover: ERC8262Prover;
  let bundler: ProofBundler;
  let oracle: ERC8262Oracle;
  /** The landed 0x04 and 0x07 bundles, reused by the refusal test. */
  let attestationBundle: ProofBundle | undefined;
  let signedBundle: ProofBundle | undefined;

  const wallet = () =>
    createWalletClient({
      chain: local.deployment.chainId === CHAIN_ID ? chain() : undefined,
      transport: http(local.rpcUrl),
      account: privateKeyToAccount(ANVIL_KEYS[ALICE_INDEX]),
    });
  const chain = () =>
    defineChain({
      id: CHAIN_ID,
      name: "local base-sepolia",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [local.rpcUrl] } },
    });

  async function chainNow(): Promise<bigint> {
    return (await getBlock(publicClient, { blockTag: "latest" })).timestamp;
  }

  async function submitAndCheck(bundle: ProofBundle): Promise<void> {
    const hash = await submitBundle(
      { publicClient, walletClient: wallet(), deployment: local.deployment },
      bundle,
    );
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe("success");
    const { valid, attestation } = await oracle.checkComplianceByType(
      ALICE,
      bundle.jurisdictionId,
      bundle.proofType,
    );
    expect(valid).toBe(true);
    expect(attestation.proofType).toBe(bundle.proofType);
    expect(attestation.subject).toBe(ALICE);
    expect(attestation.providerSetHash).toBe(bundle.providerSetHash);
    expect(attestation.publicInputsHash).toBe(keccak256(bundle.publicInputs));
    expect(attestation.verifierUsed).toBe(
      local.deployment.contracts.proofTypeVerifiers[
        bundle.proofType === PROOF_TYPES.ATTESTATION
          ? "ATTESTATION"
          : bundle.proofType === PROOF_TYPES.COMPLIANCE_SIGNED
            ? "COMPLIANCE_SIGNED"
            : "COMPLIANCE_MULTI_SIGNED"
      ],
    );
  }

  beforeAll(async () => {
    api = await Barretenberg.new();
    signers = await Promise.all(
      PROVIDER_KEYS.map((key, index) =>
        loadLocalSigner(new RawPrivateKeyLoader(key, `provider-${String(index + 1)}`)),
      ),
    );
    const providers = await Promise.all(
      signers.map(async (signer, index) => ({
        id: index + 1,
        publisherIndex: 4 + index,
        credentialSigner: privateKeyToAddress(bytesToHex(PROVIDER_KEYS[index] as Uint8Array)),
        signerPubkeyHash: bytesToHex(
          await computeSignerPubkeyHash(api, signer.publicKeyX, signer.publicKeyY),
        ),
      })),
    );
    local = await deployLocalErc8262({ chainId: CHAIN_ID, providers });
    publicClient = createPublicClient({ chain: chain(), transport: http(local.rpcUrl) });
    prover = new ERC8262Prover(new BundledCircuitLoader(), { client: publicClient });
    bundler = new ProofBundler(prover, local.deployment);
    oracle = new ERC8262Oracle(local.deployment.contracts.ERC8262Oracle, publicClient);
  }, 300_000);

  afterAll(async () => {
    await local?.stop();
    await prover?.destroy();
    for (const signer of signers ?? []) signer.destroy();
    await api?.destroy();
  });

  it("parses the address file the deploy scripts wrote", async () => {
    const { deployment } = local;
    expect(deployment.chainId).toBe(CHAIN_ID);
    expect(deployment.network).toBe("base-sepolia");
    expect(deployment.providers.map((provider) => provider.id)).toEqual([1, 2, 3]);
    expect(await oracle.providerConfigHash()).toBe(deployment.providerConfig.configHash);
    for (const provider of deployment.providers) {
      expect(await oracle.getCredentialSigner(provider.id)).toBe(provider.credentialSigner);
      expect(await oracle.signerProvider(provider.signerPubkeyHash)).toBe(BigInt(provider.id));
    }
  });

  it("0x04: issues a credential, publishes its root and lands the attestation", async () => {
    const now = await chainNow();
    const tree = await CredentialTree.build(api, [
      {
        providerId: 1n,
        submitter: ALICE,
        credentialType: 1,
        credentialAttribute: 2n,
        expiryTimestamp: now + 30n * 86_400n,
      },
      {
        providerId: 1n,
        submitter: ANVIL_ADDRESSES[8] as Address,
        credentialType: 4,
        credentialAttribute: 9n,
        expiryTimestamp: now + 30n * 86_400n,
      },
    ]);
    const publication = {
      chainId: BigInt(CHAIN_ID),
      oracleAddress: local.deployment.contracts.ERC8262Oracle,
      providerId: 1n,
      root: tree.root,
      cid: "ipfs://bafy-local-credentials",
      notBefore: now - 60n,
      notAfter: now + 3600n,
    };
    const signed = await signCredentialRoot(signers[0] as DestroyableDigestSigner, publication);
    await local.publishCredentialRoot({
      ...publication,
      providerId: 1,
      signature: bytesToHex(signed.signature),
    });
    expect(await oracle.isValidCredentialRoot(tree.root)).toBe(true);

    const bundle = await bundler.attestation({ credential: tree.issued(0), jurisdictionId: 0 });
    expect(bundle).toMatchObject({
      chainId: CHAIN_ID,
      oracleAddress: local.deployment.contracts.ERC8262Oracle,
      proofType: PROOF_TYPES.ATTESTATION,
      submitter: ALICE,
    });
    expect(decodeBundlePublicInputs(PROOF_TYPES.ATTESTATION, bundle.publicInputs)).toMatchObject({
      providerId: 1n,
      credentialType: 1,
      isValid: true,
      credentialRoot: tree.root,
      submitter: ALICE,
    });
    await submitAndCheck(bundle);
    attestationBundle = bundle;
  });

  it("0x07: signs with a registered provider and lands the attestation", async () => {
    const timestamp = await chainNow();
    const signed = await signSignals(api, signers[0] as DestroyableDigestSigner, {
      proofType: PROOF_TYPES.COMPLIANCE_SIGNED,
      chainId: BigInt(CHAIN_ID),
      oracleAddress: BigInt(local.deployment.contracts.ERC8262Oracle),
      providerSetHash: BigInt(PROVIDER_SET_HASH),
      signals: [25n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
      weights: [100n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
      timestamp,
      submitter: BigInt(ALICE),
    });
    const bundle = await bundler.complianceSigned({
      score: 25,
      jurisdictionId: 0,
      providerSetHash: PROVIDER_SET_HASH,
      timestamp: timestamp.toString(),
      submitter: ALICE,
      signedBundle: signed,
    });
    expect(
      decodeBundlePublicInputs(PROOF_TYPES.COMPLIANCE_SIGNED, bundle.publicInputs),
    ).toMatchObject({
      chainId: BigInt(CHAIN_ID),
      oracleAddress: local.deployment.contracts.ERC8262Oracle,
      signerPubkeyHash: bytesToHex(signed.signerPubkeyHash),
      configHash: local.deployment.providerConfig.configHash,
      timestamp,
    });
    await submitAndCheck(bundle);
    signedBundle = bundle;
  });

  it("refuses clients on another chain, or another Oracle, before sending", async () => {
    const bundle = signedBundle;
    const credentialBundle = attestationBundle;
    if (!bundle || !credentialBundle) throw new Error("the 0x04 and 0x07 tests must land first");
    const deployment = local.deployment;
    // A second chain whose RPC the wallet could point at. Both testnets deploy
    // the Oracle at one CREATE2 address, so only the chain ID tells them apart.
    const other = await startAnvil(11155111);
    try {
      const otherChain = defineChain({
        id: 11155111,
        name: "local sepolia",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [other.rpcUrl] } },
      });
      const otherPublic = createPublicClient({ chain: otherChain, transport: http(other.rpcUrl) });
      const account = privateKeyToAccount(ANVIL_KEYS[ALICE_INDEX]);
      const nonceBefore = await publicClient.getTransactionCount({ address: ALICE });

      // Public client on 84532, chainless wallet whose RPC is 11155111.
      const strayWallet = createWalletClient({ transport: http(other.rpcUrl), account });
      await expect(
        submitBundle({ publicClient, walletClient: strayWallet, deployment }, bundle),
      ).rejects.toThrow(/the wallet client is on chain 11155111/);

      // A wallet whose declared chain disagrees with its RPC's.
      const mislabelled = createWalletClient({
        chain: otherChain,
        transport: http(local.rpcUrl),
        account,
      });
      await expect(
        submitBundle({ publicClient, walletClient: mislabelled, deployment }, bundle),
      ).rejects.toThrow(/the wallet client's chain is 11155111/);

      // Both clients on the other chain.
      const otherWallet = createWalletClient({
        chain: otherChain,
        transport: http(other.rpcUrl),
        account,
      });
      await expect(
        submitBundle({ publicClient: otherPublic, walletClient: otherWallet, deployment }, bundle),
      ).rejects.toThrow(/the public client is on chain 11155111/);

      // A bundle relabelled for another chain than the deployment, or for a
      // deployment on another chain than its proof binds.
      await expect(
        submitBundle(
          { publicClient: otherPublic, walletClient: otherWallet, deployment },
          { ...bundle, chainId: 11155111 },
        ),
      ).rejects.toThrow(/bundle is for chain 11155111, not the deployment's chain 84532/);
      await expect(
        submitBundle(
          {
            publicClient: otherPublic,
            walletClient: otherWallet,
            deployment: { ...deployment, chainId: 11155111 },
          },
          { ...bundle, chainId: 11155111 },
        ),
      ).rejects.toThrow(/bundle proof binds chain 84532/);

      // Another Oracle with code: the deployment refuses it, for 0x04 too,
      // whose proof binds no Oracle.
      for (const landed of [bundle, credentialBundle]) {
        await expect(
          submitBundle(
            { publicClient, walletClient: wallet(), deployment },
            { ...landed, oracleAddress: deployment.contracts.SettlementRegistry },
          ),
        ).rejects.toThrow(/not the chain 84532 deployment's Oracle/);
      }

      // A proof whose jurisdiction or providerSetHash the bundle misstates.
      await expect(
        submitBundle(
          { publicClient, walletClient: wallet(), deployment },
          { ...bundle, jurisdictionId: 1 },
        ),
      ).rejects.toThrow(/bundle proof binds jurisdiction 0/);
      await expect(
        submitBundle(
          { publicClient, walletClient: wallet(), deployment },
          { ...bundle, providerSetHash: `0x${"0".repeat(63)}1` },
        ),
      ).rejects.toThrow(/bundle proof binds providerSetHash/);

      // A deployment whose Oracle has no code on the chain.
      const codeless = ANVIL_ADDRESSES[9] as Address;
      await expect(
        submitBundle(
          {
            publicClient,
            walletClient: wallet(),
            deployment: {
              ...deployment,
              contracts: { ...deployment.contracts, ERC8262Oracle: codeless },
            },
          },
          { ...credentialBundle, oracleAddress: codeless },
        ),
      ).rejects.toThrow(/no contract at Oracle/);

      // Nothing was sent on either chain.
      expect(await otherPublic.getTransactionCount({ address: ALICE })).toBe(0);
      expect(await publicClient.getTransactionCount({ address: ALICE })).toBe(nonceBefore);
    } finally {
      await other.stop();
    }
  });

  it("0x09: 2-of-3 slots from registered providers land the attestation", async () => {
    const timestamp = await chainNow();
    const shared = {
      chainId: BigInt(CHAIN_ID),
      oracleAddress: BigInt(local.deployment.contracts.ERC8262Oracle),
      jurisdictionId: 0,
      providerSetHash: BigInt(PROVIDER_SET_HASH),
      configHash: BigInt(local.deployment.providerConfig.configHash),
      signals: [25n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
      weights: [100n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
      timestamp,
      submitter: BigInt(ALICE),
    };
    const slot = async (index: number) => {
      const signed = await signSlotPayload(api, signers[index] as DestroyableDigestSigner, {
        ...shared,
        slotIndex: index,
      });
      return {
        signals: [25, 0, 0, 0, 0, 0, 0, 0],
        weights: [100, 0, 0, 0, 0, 0, 0, 0],
        pubkeyX: signed.pubkeyX,
        pubkeyY: signed.pubkeyY,
        signature: signed.signature,
        signerPubkeyHash: signed.signerPubkeyHash,
      };
    };
    const bundle = await bundler.complianceMultiSigned({
      jurisdictionId: 0,
      thresholdM: 2,
      providerSetHash: PROVIDER_SET_HASH,
      timestamp: timestamp.toString(),
      submitter: ALICE,
      slots: [await slot(0), await slot(1), null, null, null],
    });
    const decoded = decodeBundlePublicInputs(
      PROOF_TYPES.COMPLIANCE_MULTI_SIGNED,
      bundle.publicInputs,
    );
    expect(decoded).toMatchObject({ thresholdM: 2, chainId: BigInt(CHAIN_ID) });
    await submitAndCheck(bundle);
  });

  it("refuses a signer the deployment does not list, before proving", async () => {
    const stranger = await loadLocalSigner(
      new RawPrivateKeyLoader(
        Uint8Array.from({ length: 32 }, (_, i) => i + 0x70),
        "stranger",
      ),
    );
    try {
      const timestamp = await chainNow();
      const signed = await signSignals(api, stranger, {
        proofType: PROOF_TYPES.COMPLIANCE_SIGNED,
        chainId: BigInt(CHAIN_ID),
        oracleAddress: BigInt(local.deployment.contracts.ERC8262Oracle),
        providerSetHash: BigInt(PROVIDER_SET_HASH),
        signals: [25n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
        weights: [100n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
        timestamp,
        submitter: BigInt(ALICE),
      });
      await expect(
        bundler.complianceSigned({
          score: 25,
          jurisdictionId: 0,
          providerSetHash: PROVIDER_SET_HASH,
          timestamp: timestamp.toString(),
          submitter: ALICE,
          signedBundle: {
            ...signed,
            signerPubkeyHash: hexToBytes(bytesToHex(signed.signerPubkeyHash)),
          },
        }),
      ).rejects.toThrow(/is not registered in the chain 84532 deployment/);
    } finally {
      stranger.destroy();
    }
  });
});
