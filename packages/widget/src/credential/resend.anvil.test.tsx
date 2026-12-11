// @vitest-environment jsdom
/**
 * A failed send keeps the proof (`useCredentialProof`), on a local ERC-8262
 * deployment: the real hook, wagmi's in-memory `mock` connector on an anvil
 * dev account (anvil signs and sends for it), the test issuer and bb.js. No
 * module is mocked.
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
import type { ReactNode } from "react";
import { createPublicClient, defineChain, numberToHex, type PublicClient } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { getBalance } from "viem/actions";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConfig, http, WagmiProvider, type Config } from "wagmi";
import { connect } from "wagmi/actions";
import { mock } from "wagmi/connectors";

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
    const credentialProof = {
      live: true,
      chainId: CHAIN_ID,
      rpcUrl: local.rpcUrl,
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
      rpcUrls: { default: { http: [local.rpcUrl] } },
    });
    publicClient = createPublicClient({ chain, transport: http(local.rpcUrl) });
    config = createConfig({
      chains: [chain],
      connectors: [mock({ accounts: [HOLDER] })],
      transports: { [CHAIN_ID]: http(local.rpcUrl) },
    });
  }, 300_000);

  afterAll(async () => {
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

  it("goes back to confirm with the same proof and a plain reason, then sends it", async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WagmiProvider config={config} reconnectOnMount={false}>
        <QueryClientProvider client={queries}>{children}</QueryClientProvider>
      </WagmiProvider>
    );
    const { result } = renderHook(() => useCredentialProof(settings), { wrapper });
    // Connected after the provider mounted (its hydration starts disconnected).
    const [connector] = config.connectors;
    if (connector === undefined) throw new Error("no connector");
    await act(() => connect(config, { connector }));
    await waitFor(() => expect(result.current.holder).toBe(HOLDER));

    let outcome: Promise<ProveOutcome> | undefined;
    act(() => {
      outcome = result.current.prove();
    });
    await waitFor(() => expect(result.current.phase).toBe("confirming"), { timeout: 240_000 });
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
  });
});
