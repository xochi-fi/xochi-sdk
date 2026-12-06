/**
 * Browser harness for scripts/measure-credential-proof.ts: runs the widget's
 * own credential-proof flow (src/credential/flow.ts) in the page against the
 * local deployment, with an anvil test key standing in for the wallet, and
 * publishes timings on `window.__credentialProofResult`.
 */

import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getBlock } from "viem/actions";

import {
  proveCredential,
  readCredentialStatus,
  requestCredential,
  submitCredential,
} from "../../src/credential/flow.js";
import { parseCredentialProofSettings } from "../../src/credential/settings.js";

declare global {
  interface Window {
    __credentialProofResult?: unknown;
  }
}

const log = (line: string): void => {
  const element = document.getElementById("log");
  if (element) element.textContent += `${line}\n`;
};

async function run(): Promise<unknown> {
  const params = new URLSearchParams(window.location.search);
  const config = (await (await fetch("/harness-config.json")).json()) as {
    rpcUrl: string;
    issuerUrl: string;
    deployment: unknown;
    holderKey: Hex;
  };
  const runs = Number(params.get("runs") ?? "3");
  const settings = parseCredentialProofSettings({
    live: true,
    chainId: 84532,
    rpcUrl: config.rpcUrl,
    issuerUrl: config.issuerUrl,
    deployment: config.deployment,
  });
  const chain = defineChain({
    id: 84532,
    name: "local base-sepolia",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(config.rpcUrl) });
  const account = privateKeyToAccount(config.holderKey);
  const walletClient = createWalletClient({ chain, transport: http(config.rpcUrl), account });
  const now = async (): Promise<number> =>
    Number((await getBlock(publicClient, { blockTag: "latest" })).timestamp);

  const credential = await requestCredential({
    issuerUrl: settings.issuerUrl,
    deployment: settings.deployment,
    holder: account.address,
    now: await now(),
    sign: (message) => walletClient.signMessage({ message }),
  });
  log("credential issued");

  const proveMs: number[] = [];
  let lastBundle;
  for (let index = 0; index < runs; index += 1) {
    const proved = await proveCredential({
      deployment: settings.deployment,
      credential,
      jurisdictionId: settings.jurisdictionId,
      publicClient,
      proofTimestamp: await now(),
    });
    proveMs.push(proved.proveMs);
    lastBundle = proved.bundle;
    log(`proof ${String(index + 1)}: ${proved.proveMs.toFixed(0)} ms`);
  }
  if (lastBundle === undefined) throw new Error("no proof");
  const hash = await submitCredential({
    bundle: lastBundle,
    deployment: settings.deployment,
    publicClient,
    walletClient,
    onSent: (sent) => log(`sent ${sent}`),
  });
  const head = await getBlock(publicClient, { blockTag: "latest" });
  const status = await readCredentialStatus({
    publicClient,
    deployment: settings.deployment,
    holder: account.address,
    jurisdictionId: settings.jurisdictionId,
    blockNumber: head.number,
    now: Number(head.timestamp),
  });
  log(`submitted ${hash}: ${status.state}`);
  return {
    crossOriginIsolated: window.crossOriginIsolated,
    hardwareConcurrency: navigator.hardwareConcurrency,
    userAgent: navigator.userAgent,
    proveMs,
    txHash: hash,
    status: status.state,
  };
}

run().then(
  (result) => {
    window.__credentialProofResult = { ok: true, result };
  },
  (error: unknown) => {
    console.error("[credential-proof harness]", error);
    window.__credentialProofResult = {
      ok: false,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    };
  },
);
