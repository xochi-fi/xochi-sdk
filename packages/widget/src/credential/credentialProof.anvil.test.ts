/**
 * The widget's credential proof (0x04) end to end, no mocks: ERC-8262
 * deployed by its own scripts on an anvil running as Base Sepolia (84532,
 * `@xochi/sdk` test/erc8262-local.ts), a real test issuer publishing roots
 * signed by `@xochi/provider`, bb.js proving, and the holder's own key
 * submitting to the Oracle. Then the 24 h attestation is aged on-chain to
 * check the renew window, expiry and renewal.
 *
 * Needs anvil, forge and an ERC-8262 checkout with the per-chain deploy
 * scripts (ERC_8262_PATH or beside the repo). Skips locally without them;
 * fails in CI.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Barretenberg } from "@aztec-foundation/bb.js";
import {
  RawPrivateKeyLoader,
  bytesToHex,
  computeSignerPubkeyHash,
  loadLocalSigner,
  type DestroyableDigestSigner,
} from "@xochi/provider";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  numberToHex,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { getBalance, getBlock, readContract } from "viem/actions";

import {
  ANVIL_ADDRESSES,
  ANVIL_KEYS,
  deployLocalErc8262,
  hasDeployScripts,
  type LocalErc8262,
} from "../../../sdk/test/erc8262-local.js";
import { startTestCredentialIssuer, type TestCredentialIssuer } from "../test/credentialIssuer.js";
import {
  CredentialIssuerRefusedError,
  CredentialTxPendingError,
  RENEW_WINDOW_SECONDS,
  proveCredential,
  readCredentialStatus,
  requestCredential,
  submitCredential,
} from "./flow.js";
import {
  credentialRequestMessage,
  issuerOrigin,
  newCredentialRequestNonce,
  readCredentialRefusal,
  type UnsignedCredentialRequest,
} from "./request.js";
import { findReceiptTx, readReceiptRecord, type ReceiptKey } from "./receipt.js";
import { describeProofError } from "./proofError.js";
import { parseCredentialProofSettings, type CredentialProofConfig } from "./settings.js";

const CHAIN_ID = 84532;
const HOLDER_INDEX = 7;
const HOLDER = ANVIL_ADDRESSES[HOLDER_INDEX];
const PROVIDER_KEYS = [0x41, 0x42, 0x43].map((seed) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : i)),
);
const DAY = 86_400;

const available = hasDeployScripts();
if (!available && process.env.CI) {
  throw new Error("ERC-8262 deploy scripts missing from the checkout; CI must run this suite");
}

describe.skipIf(!available)("credential proof on a local ERC-8262 deployment (84532)", () => {
  let api: Barretenberg;
  let signers: DestroyableDigestSigner[];
  let local: LocalErc8262;
  let issuer: TestCredentialIssuer;
  let settings: CredentialProofConfig;
  let publicClient: PublicClient;

  const holderWallet = () =>
    createWalletClient({
      chain: publicClient.chain,
      transport: http(local.rpcUrl),
      account: privateKeyToAccount(ANVIL_KEYS[HOLDER_INDEX]),
    });

  async function chainNow(): Promise<number> {
    return Number((await getBlock(publicClient, { blockTag: "latest" })).timestamp);
  }

  async function advance(seconds: number): Promise<void> {
    await publicClient.request({ method: "evm_increaseTime" as never, params: [seconds] as never });
    await publicClient.request({ method: "evm_mine" as never, params: [] as never });
  }

  async function status() {
    const head = await getBlock(publicClient, { blockTag: "latest" });
    return readCredentialStatus({
      publicClient,
      deployment: settings.deployment,
      holder: HOLDER,
      jurisdictionId: settings.jurisdictionId,
      blockNumber: head.number,
      now: Number(head.timestamp),
    });
  }

  /** A signed request body for the issuer, built by hand to probe its checks. */
  async function signedRequest(change: Partial<UnsignedCredentialRequest> = {}) {
    const unsigned: UnsignedCredentialRequest = {
      issuer: issuerOrigin(settings.issuerUrl),
      chainId: CHAIN_ID,
      oracle: settings.deployment.contracts.ERC8262Oracle,
      holder: HOLDER,
      nonce: newCredentialRequestNonce(),
      issuedAt: await chainNow(),
      ...change,
    };
    const signature = await holderWallet().signMessage({
      message: credentialRequestMessage(unsigned),
    });
    return JSON.stringify({ ...unsigned, signature });
  }

  /** Status, legacy `error`, and the version-1 code as the widget reads it. */
  async function post(body: string): Promise<{ status: number; error?: string; code: string }> {
    const response = await fetch(new URL("credentials", settings.issuerUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    const answer = (await response.json()) as { error?: string };
    const refusal = readCredentialRefusal({
      status: response.status,
      body: answer,
      retryAfterHeader: response.headers.get("retry-after"),
      nowMs: Date.now(),
    });
    return { status: response.status, error: answer.error, code: refusal.code };
  }

  const txHashes: Hex[] = [];
  const sent: Hex[] = [];
  const receiptKey = (): ReceiptKey => ({
    chainId: CHAIN_ID,
    oracle: settings.deployment.contracts.ERC8262Oracle,
    jurisdictionId: settings.jurisdictionId,
    holder: HOLDER,
  });

  async function proveOnce(
    timeoutMs?: number,
    beforeSubmit?: () => Promise<unknown>,
  ): Promise<number> {
    const wallet = holderWallet();
    const credential = await requestCredential({
      issuerUrl: settings.issuerUrl,
      deployment: settings.deployment,
      holder: HOLDER,
      now: await chainNow(),
      sign: (message) => wallet.signMessage({ message }),
    });
    const { bundle, proveMs } = await proveCredential({
      deployment: settings.deployment,
      credential,
      jurisdictionId: settings.jurisdictionId,
      publicClient,
      proofTimestamp: await chainNow(),
    });
    await beforeSubmit?.();
    txHashes.push(
      await submitCredential({
        bundle,
        deployment: settings.deployment,
        publicClient,
        walletClient: wallet,
        onSent: (hash) => sent.push(hash),
        timeoutMs,
      }),
    );
    return proveMs;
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
    issuer = await startTestCredentialIssuer({
      api,
      deployment: local.deployment,
      rpcUrl: local.rpcUrl,
      providerId: 1,
      credentialSigner: signers[0] as DestroyableDigestSigner,
      publisherKey: ANVIL_KEYS[4],
    });
    settings = parseCredentialProofSettings({
      live: true,
      chainId: CHAIN_ID,
      rpcUrl: local.rpcUrl,
      issuerUrl: issuer.url,
      deployment: local.deploymentJson,
    });
    publicClient = createPublicClient({
      chain: defineChain({
        id: CHAIN_ID,
        name: "local base-sepolia",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [local.rpcUrl] } },
      }),
      transport: http(local.rpcUrl),
    });
  }, 300_000);

  afterAll(async () => {
    await issuer?.close();
    await local?.stop();
    for (const signer of signers ?? []) signer.destroy();
    await api?.destroy();
  });

  it("starts with no credential proof", async () => {
    expect(await status()).toEqual({ state: "none" });
  });

  it("gets a credential, proves it with bb.js and lands a 24 h attestation", async () => {
    const proveMs = await proveOnce();
    expect(proveMs).toBeGreaterThan(0);
    console.log(`[credential-proof] node bb.js 0x04 proving: ${proveMs.toFixed(0)} ms`);
    const after = await status();
    expect(after.state).toBe("valid");
    if (after.state !== "valid") return;
    expect(after.expiresAt - after.recordedAt).toBe(DAY);
    expect(after.renewDue).toBe(false);
  });

  it("reads the receipt's provider, type and root back from the recording tx", async () => {
    const live = await status();
    if (live.state === "none") throw new Error("no attestation");
    const record = await readReceiptRecord({
      publicClient,
      key: receiptKey(),
      txHash: txHashes[0] as Hex,
      publicInputsHash: live.publicInputsHash,
    });
    expect(record).toMatchObject({ txHash: txHashes[0], providerId: 1n, credentialType: 1 });
    // The hash was handed over before the wait, and it is the one that landed.
    expect(sent[0]).toBe(txHashes[0]);
    expect(
      await readContract(publicClient, {
        address: settings.deployment.contracts.ERC8262Oracle,
        abi: ORACLE_ABI,
        functionName: "isValidCredentialRoot",
        args: [(record?.proofType === 4 ? record.credentialRoot : "0x") as Hex],
      }),
    ).toBe(true);
  });

  it("finds the recording tx from the Oracle's log on a device that kept none", async () => {
    const live = await status();
    if (live.state === "none") throw new Error("no attestation");
    const txHash = await findReceiptTx({
      publicClient,
      key: receiptKey(),
      proofHash: live.proofHash,
      recordedAt: live.recordedAt,
    });
    expect(txHash).toBe(txHashes[0]);
    const record = await readReceiptRecord({
      publicClient,
      key: receiptKey(),
      txHash: txHash as Hex,
      publicInputsHash: live.publicInputsHash,
    });
    expect(record).toMatchObject({ proofType: 4, providerId: 1n, credentialType: 1 });
    // Another holder's or jurisdiction's key finds nothing.
    expect(
      await findReceiptTx({
        publicClient,
        key: { ...receiptKey(), jurisdictionId: receiptKey().jurisdictionId + 1 },
        proofHash: live.proofHash,
        recordedAt: live.recordedAt,
      }),
    ).toBeNull();
  });

  it("offers renewal inside the window, then reports expiry", async () => {
    await advance(DAY - RENEW_WINDOW_SECONDS + 60);
    const due = await status();
    expect(due).toMatchObject({ state: "valid", renewDue: true });
    await advance(RENEW_WINDOW_SECONDS);
    expect((await status()).state).toBe("expired");
  });

  it("renews with a fresh credential and proof", async () => {
    const before = await status();
    await proveOnce();
    const renewed = await status();
    expect(renewed).toMatchObject({ state: "valid", renewDue: false });
    if (renewed.state !== "valid" || before.state === "none") return;
    expect(renewed.expiresAt).toBeGreaterThan(before.expiresAt);
    // The first tx no longer matches the live attestation; the renewal's does.
    const read = (txHash: Hex) =>
      readReceiptRecord({
        publicClient,
        key: receiptKey(),
        txHash,
        publicInputsHash: renewed.publicInputsHash,
      });
    expect(await read(txHashes[0] as Hex)).toBeNull();
    expect(await read(txHashes[1] as Hex)).toMatchObject({ providerId: 1n, credentialType: 1 });
    // A new device finds the renewal's tx, not the first one, from the log.
    expect(
      await findReceiptTx({
        publicClient,
        key: receiptKey(),
        proofHash: renewed.proofHash,
        recordedAt: renewed.recordedAt,
      }),
    ).toBe(txHashes[1]);
  });

  it("keeps the sent hash when the receipt wait times out, and reads it once it lands", async () => {
    const setAutomine = (on: boolean) =>
      publicClient.request({ method: "evm_setAutomine" as never, params: [on] as never });
    const before = sent.length;
    // The test issuer's root is fixed by the chain second it issues in (the
    // expiry is now + lifetime): step past the renewal's second, and below
    // past this one, so no two issuances publish the same root.
    await advance(1);
    // Requesting the credential publishes its root, which needs a block.
    const pending = await proveOnce(1_000, () => setAutomine(false))
      .catch((error: unknown) => error)
      .finally(() => setAutomine(true));
    expect(pending).toBeInstanceOf(CredentialTxPendingError);
    const { hash } = pending as CredentialTxPendingError;
    expect(sent.slice(before)).toEqual([hash]);
    await publicClient.request({ method: "evm_mine" as never, params: [] as never });
    const live = await status();
    if (live.state === "none") throw new Error("no attestation");
    expect(
      await readReceiptRecord({
        publicClient,
        key: receiptKey(),
        txHash: hash,
        publicInputsHash: live.publicInputsHash,
      }),
    ).toMatchObject({ txHash: hash, providerId: 1n, credentialType: 1 });
    await advance(1);
  });

  it("says plainly that a send lacked gas, and sends the same proof once there is gas", async () => {
    // A credential root is fixed by the chain second it is issued in.
    await advance(1);
    const wallet = holderWallet();
    const credential = await requestCredential({
      issuerUrl: settings.issuerUrl,
      deployment: settings.deployment,
      holder: HOLDER,
      now: await chainNow(),
      sign: (message) => wallet.signMessage({ message }),
    });
    const { bundle } = await proveCredential({
      deployment: settings.deployment,
      credential,
      jurisdictionId: settings.jurisdictionId,
      publicClient,
      proofTimestamp: await chainNow(),
    });
    const funds = await getBalance(publicClient, { address: HOLDER });
    const setBalance = (wei: bigint) =>
      publicClient.request({
        method: "anvil_setBalance" as never,
        params: [HOLDER, numberToHex(wei)] as never,
      });
    const send = () =>
      submitCredential({
        bundle,
        deployment: settings.deployment,
        publicClient,
        walletClient: wallet,
        onSent: (hash) => sent.push(hash),
      });
    await setBalance(0n);
    const failed = await send().then(
      () => null,
      (error: unknown) => error,
    );
    await setBalance(funds);
    expect(failed).toBeInstanceOf(Error);
    // The panel's words for it: never viem's lead-in line alone.
    expect(describeProofError(failed, "Base Sepolia")).toBe(
      "Not enough ETH on Base Sepolia to pay the gas. Add some, then send again.",
    );
    // The kept proof is still good: sending it again records it.
    txHashes.push(await send());
    const live = await status();
    expect(live).toMatchObject({ state: "valid" });
    await advance(1);
  });

  it("refuses a request signed by another key, or for another deployment", async () => {
    const stranger = createWalletClient({
      chain: publicClient.chain,
      transport: http(local.rpcUrl),
      account: privateKeyToAccount(ANVIL_KEYS[8]),
    });
    const refused = await requestCredential({
      issuerUrl: settings.issuerUrl,
      deployment: settings.deployment,
      holder: HOLDER,
      now: await chainNow(),
      sign: (message) => stranger.signMessage({ message }),
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CredentialIssuerRefusedError);
    expect((refused as Error).message).toBe(
      "The credential issuer refused the request (403 BAD_SIGNATURE) signature does not match the holder",
    );
    expect((refused as CredentialIssuerRefusedError).refusal).toMatchObject({
      status: 403,
      code: "BAD_SIGNATURE",
      retryAfterSeconds: null,
    });

    expect(await post(await signedRequest({ chainId: 11155111 }))).toEqual({
      status: 403,
      error: "request is for another deployment",
      code: "WRONG_DEPLOYMENT",
    });
  });

  it("refuses a request signed for another issuer", async () => {
    expect(await post(await signedRequest({ issuer: "https://issuer.example" }))).toEqual({
      status: 403,
      error: "request is for another issuer",
      code: "WRONG_ISSUER",
    });
  });

  it("accepts each nonce once: a replayed request is refused", async () => {
    const body = await signedRequest();
    expect((await post(body)).status).toBe(200);
    expect(await post(body)).toEqual({
      status: 409,
      error: "nonce already used",
      code: "NONCE_REPLAYED",
    });
  });

  it("refuses a request older than the freshness window", async () => {
    const body = await signedRequest({ issuedAt: (await chainNow()) - 301 });
    expect(await post(body)).toEqual({
      status: 403,
      error: "request is stale or from the future",
      code: "REQUEST_EXPIRED",
    });
  });

  it("reports a guardian-revoked attestation as revoked, not expired", async () => {
    // A credential issued in the same chain second (the nonce test's) would
    // have the same root, which the Oracle refuses to publish twice.
    await advance(1);
    await proveOnce();
    expect((await status()).state).toBe("valid");
    const [, attestation] = await publicClient.readContract({
      address: settings.deployment.contracts.ERC8262Oracle,
      abi: ORACLE_ABI,
      functionName: "checkComplianceByType",
      args: [HOLDER, settings.jurisdictionId, 0x04],
    });
    // The guardian is whoever the deployment records; anvil acts as it.
    const guardian = settings.deployment.roles.guardian;
    await publicClient.request({
      method: "anvil_impersonateAccount" as never,
      params: [guardian] as never,
    });
    await publicClient.request({
      method: "anvil_setBalance" as never,
      params: [guardian, "0xde0b6b3a7640000"] as never,
    });
    const hash = await createWalletClient({
      chain: publicClient.chain,
      transport: http(local.rpcUrl),
      account: guardian,
    }).writeContract({
      chain: publicClient.chain,
      address: settings.deployment.contracts.ERC8262Oracle,
      abi: ORACLE_ABI,
      functionName: "invalidateAttestation",
      args: [attestation.proofHash],
    });
    expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success");
    await publicClient.request({
      method: "anvil_stopImpersonatingAccount" as never,
      params: [guardian] as never,
    });
    const revoked = await status();
    expect(revoked.state).toBe("revoked");
    if (revoked.state !== "revoked") return;
    expect(revoked.expiresAt).toBeGreaterThan(await chainNow());

    await proveOnce();
    expect((await status()).state).toBe("valid");
  });
});
