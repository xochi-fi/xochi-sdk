// @vitest-environment jsdom
/**
 * A failed send keeps the proof (`useCredentialProof`), on a local ERC-8262
 * deployment: the real hook, the test issuer and bb.js, and a wallet that is
 * an anvil dev account: wagmi's built-in in-memory connector (wagmi names it
 * `mock`) forwards its requests to anvil, which signs and sends for the
 * unlocked account. No module or code of this widget is replaced.
 *
 * Once a send is broadcast it is never offered again: a mined revert ends the
 * run with the hash kept, and a receipt the node cannot serve leaves it
 * pending. The node is reached through a forwarding proxy here so that the
 * receipt read can fail like a real RPC outage.
 *
 * The holder proves, then sends with no ETH: the panel says so plainly and
 * goes back to confirm with the same proof. With ETH, Send records that
 * proof, without a second credential request, signature or proof.
 */

import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Barretenberg } from "@aztec-foundation/bb.js";
import {
  RawPrivateKeyLoader,
  bytesToHex,
  computeSignerPubkeyHash,
  loadLocalSigner,
  type DestroyableDigestSigner,
} from "@xochi/provider";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ReactNode } from "react";
import { createPublicClient, defineChain, numberToHex, type PublicClient } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { getBalance, getBlock, getTransactionCount, getTransactionReceipt } from "viem/actions";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConfig, http, WagmiProvider, type Config } from "wagmi";
import { connect, disconnect, getAccount } from "wagmi/actions";
// wagmi's in-memory connector: real wagmi code, its requests go to anvil.
import { mock as devAccountConnector } from "wagmi/connectors";

import {
  ANVIL_ADDRESSES,
  ANVIL_KEYS,
  deployLocalErc8262,
  hasDeployScripts,
  type LocalErc8262,
} from "../../../sdk/test/erc8262-local.js";
import { configureWidget } from "../config.js";
import { startTestCredentialIssuer, type TestCredentialIssuer } from "../test/credentialIssuer.js";
import { parseCredentialProofSettings, type CredentialProofConfig } from "./settings.js";
import { useCredentialProof, type ProveOutcome } from "./useCredentialProof.js";

const CHAIN_ID = 84532;
const HOLDER = ANVIL_ADDRESSES[8];
const PROVIDER_KEYS = [0x41, 0x42, 0x43].map((seed) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : i)),
);

const available = hasDeployScripts();
if (!available && process.env.CI) {
  throw new Error("ERC-8262 deploy scripts missing from the checkout; CI must run this suite");
}

describe.skipIf(!available)("a failed send keeps the proof (local 84532)", () => {
  let api: Barretenberg;
  let signers: DestroyableDigestSigner[];
  let local: LocalErc8262;
  let issuer: TestCredentialIssuer;
  let settings: CredentialProofConfig;
  let publicClient: PublicClient;
  let config: Config;
  let proxy: Server;
  /** The proxy answers HTTP 503 to every receipt read while set. */
  const outage = { receipts: false };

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
    // The widget's RPC: anvil through a proxy that can fail receipt reads.
    proxy = createServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = Buffer.concat(chunks).toString("utf8");
        if (outage.receipts && body.includes("eth_getTransactionReceipt")) {
          res.writeHead(503).end();
          return;
        }
        const answer = await fetch(local.rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(await answer.text());
      })().catch((error: unknown) => {
        console.error("[rpc proxy]", error);
        res.writeHead(502).end();
      });
    });
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    const rpcUrl = `http://127.0.0.1:${String((proxy.address() as AddressInfo).port)}/`;
    const credentialProof = {
      live: true,
      chainId: CHAIN_ID,
      rpcUrl,
      issuerUrl: issuer.url,
      deployment: local.deploymentJson,
    };
    // The proof's chain comes from the widget's settings, as in a staging build.
    configureWidget({
      apiUrl: "https://api.example.test",
      solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
      depositAttestationSigner: "",
      peerEnvironment: "staging",
      credentialProof,
    });
    settings = parseCredentialProofSettings(credentialProof, { staging: true });
    const chain = defineChain({
      id: CHAIN_ID,
      name: "local base-sepolia",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [rpcUrl] } },
    });
    publicClient = createPublicClient({ chain, transport: http(local.rpcUrl) });
    config = createConfig({
      chains: [chain],
      connectors: [devAccountConnector({ accounts: [HOLDER] })],
      transports: { [CHAIN_ID]: http(rpcUrl) },
    });
  }, 300_000);

  afterAll(async () => {
    proxy?.closeAllConnections();
    await new Promise((done) => proxy?.close(done));
    await issuer?.close();
    await local?.stop();
    for (const signer of signers ?? []) signer.destroy();
    await api?.destroy();
  });

  const setBalance = (wei: bigint) =>
    publicClient.request({
      method: "anvil_setBalance" as never,
      params: [HOLDER, numberToHex(wei)] as never,
    });

  const anvil = (method: string, params: unknown[] = []) =>
    publicClient.request({ method: method as never, params: params as never });

  /** The hook, connected, run up to its confirm step. */
  async function toConfirm() {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WagmiProvider config={config} reconnectOnMount={false}>
        <QueryClientProvider client={queries}>{children}</QueryClientProvider>
      </WagmiProvider>
    );
    // Each run connects afresh: a provider's hydration starts disconnected.
    if (getAccount(config).isConnected) await disconnect(config);
    const { result, unmount } = renderHook(() => useCredentialProof(settings), { wrapper });
    // Connected after the provider mounted (its hydration starts disconnected).
    const [connector] = config.connectors;
    if (connector === undefined) throw new Error("no connector");
    await act(() => connect(config, { connector }));
    await waitFor(() => expect(result.current.holder).toBe(HOLDER));
    // A credential root is fixed by the chain second it is issued in.
    await anvil("evm_increaseTime", [1]);
    await anvil("evm_mine");
    let outcome: Promise<ProveOutcome> | undefined;
    act(() => {
      outcome = result.current.prove();
    });
    await waitFor(() => expect(result.current.phase).toBe("confirming"), { timeout: 240_000 });
    if (outcome === undefined) throw new Error("not started");
    return { result, outcome, unmount };
  }

  it("goes back to confirm with the same proof and a plain reason, then sends it", async () => {
    const { result, outcome, unmount } = await toConfirm();
    const proof = result.current.pending;
    expect(proof).not.toBeNull();
    const credentialRequests = issuer.requests;

    const funds = await getBalance(publicClient, { address: HOLDER });
    await setBalance(0n);
    act(() => result.current.answerSubmit(true));
    await waitFor(() => expect(result.current.error).not.toBeNull(), { timeout: 60_000 });
    expect(result.current.error).toBe(
      "Not enough ETH on Base Sepolia to pay the gas. Add some, then send again.",
    );
    await waitFor(() => expect(result.current.phase).toBe("confirming"));
    // The same proof, still on offer: nothing asked of the issuer again.
    expect(result.current.pending).toEqual(proof);
    expect(issuer.requests).toBe(credentialRequests);

    await setBalance(funds);
    act(() => result.current.answerSubmit(true));
    expect(await outcome).toEqual({ kind: "sent" });
    expect(result.current.error).toBeNull();
    expect(issuer.requests).toBe(credentialRequests);
    await waitFor(() => expect(result.current.status?.state).toBe("valid"), { timeout: 60_000 });
    unmount();
  });

  it("ends a mined revert with its hash, never offering Send proof again", async () => {
    const { result, outcome, unmount } = await toConfirm();
    const nonce = await getTransactionCount(publicClient, { address: HOLDER });
    // Held in the pool, then mined two days on: the proof is stale by then,
    // so the Oracle reverts the transaction the gas estimate passed.
    await anvil("evm_setAutomine", [false]);
    act(() => result.current.answerSubmit(true));
    try {
      await waitFor(
        async () =>
          expect(
            await getTransactionCount(publicClient, { address: HOLDER, blockTag: "pending" }),
          ).toBe(nonce + 1),
        { timeout: 60_000 },
      );
      await anvil("evm_increaseTime", [2 * 86_400]);
      await anvil("evm_mine");
    } finally {
      await anvil("evm_setAutomine", [true]);
    }
    const head = await getBlock(publicClient, { blockTag: "latest" });
    const [hash] = head.transactions;
    if (typeof hash !== "string") throw new Error("no transaction mined");
    expect((await getTransactionReceipt(publicClient, { hash })).status).toBe("reverted");

    // Resolves (no confirm loop), with the reverted hash named and kept.
    expect(await outcome).toMatchObject({ kind: "failed", stage: "proof" });
    await waitFor(() => expect(result.current.phase).toBe("idle"));
    expect(result.current.pending).toBeNull();
    expect(result.current.error).toBe(
      `Sent, but it reverted on chain (tx ${hash.slice(0, 6)}..${hash.slice(-4)}). Nothing was recorded; prove again.`,
    );
    expect(await getTransactionCount(publicClient, { address: HOLDER })).toBe(nonce + 1);
    unmount();
  });

  it("leaves a send pending when the node cannot serve its receipt", async () => {
    const { result, outcome, unmount } = await toConfirm();
    const nonce = await getTransactionCount(publicClient, { address: HOLDER });
    outage.receipts = true;
    try {
      act(() => result.current.answerSubmit(true));
      // Sent and kept: the run ends as sent, never back at confirm.
      expect(await outcome).toEqual({ kind: "sent" });
    } finally {
      outage.receipts = false;
    }
    await waitFor(() => expect(result.current.phase).toBe("idle"));
    expect(result.current.pending).toBeNull();
    expect(result.current.error).toBe(
      "Sent, not confirmed yet. The receipt updates once it lands.",
    );
    // One transaction, recorded on chain.
    expect(await getTransactionCount(publicClient, { address: HOLDER })).toBe(nonce + 1);
    await waitFor(() => expect(result.current.status?.state).toBe("valid"), { timeout: 60_000 });
    unmount();
  });
});
