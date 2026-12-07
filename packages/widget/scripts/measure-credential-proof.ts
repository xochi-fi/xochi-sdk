/**
 * Measure the widget's 0x04 credential proof in a real browser.
 *
 * Deploys ERC-8262 with its own scripts on an anvil running as Base Sepolia
 * (84532), starts the test credential issuer, serves
 * scripts/credential-proof-harness with Vite, and drives Chromium (Playwright)
 * through the widget's flow: request the credential, prove it with bb.js in
 * the page `RUNS` times, submit the last proof, read the attestation back.
 *
 * Two pages: without cross-origin isolation (an embedded widget frame's usual
 * state, so bb.js proves single-threaded) and with COOP/COEP (SharedArrayBuffer,
 * multi-threaded bb.js).
 *
 *   ERC_8262_PATH=../ERC-8262 RUNS=3 npm run measure:credential-proof -w @xochi/widget
 *
 * Needs anvil, forge, an ERC-8262 checkout with the deploy scripts, and
 * Playwright's Chromium (`npx playwright install chromium`).
 */

import { fileURLToPath } from "node:url";

import { Barretenberg } from "@aztec-foundation/bb.js";
import {
  RawPrivateKeyLoader,
  bytesToHex,
  computeSignerPubkeyHash,
  loadLocalSigner,
} from "@xochi/provider";
import { chromium } from "playwright";
import { createServer, type Plugin } from "vite";
import { privateKeyToAddress } from "viem/accounts";

import { ANVIL_KEYS, deployLocalErc8262 } from "../../sdk/test/erc8262-local.js";
import { startTestCredentialIssuer } from "../src/test/credentialIssuer.js";

const RUNS = Number(process.env.RUNS ?? "3");
const PROVIDER_KEYS = [0x51, 0x52, 0x53].map((seed) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : i)),
);

function configPlugin(config: unknown, isolated: boolean): Plugin {
  return {
    name: "credential-proof-harness",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (isolated) {
          res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
          res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
          res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        }
        if (req.url === "/harness-config.json") {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(config));
          return;
        }
        next();
      });
    },
  };
}

interface HarnessResult {
  crossOriginIsolated: boolean;
  hardwareConcurrency: number;
  userAgent: string;
  proveMs: number[];
  txHash: string;
  status: string;
}

async function measure(
  config: unknown,
  isolated: boolean,
  holderKey: string,
): Promise<HarnessResult> {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("./credential-proof-harness/", import.meta.url)),
    server: {
      port: 0,
      host: "127.0.0.1",
      fs: { allow: [fileURLToPath(new URL("../../../", import.meta.url))] },
    },
    logLevel: "warn",
    optimizeDeps: {
      exclude: [
        "@aztec-foundation/bb.js",
        "@noir-lang/noir_js",
        "@noir-lang/acvm_js",
        "@noir-lang/noirc_abi",
      ],
    },
    plugins: [configPlugin({ ...(config as object), holderKey }, isolated)],
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (url === undefined) throw new Error("vite did not report a URL");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.on("console", (message) => {
      if (message.type() === "error") process.stderr.write(`[browser] ${message.text()}\n`);
    });
    await page.goto(`${url}?runs=${String(RUNS)}`);
    await page.waitForFunction(() => window.__credentialProofResult !== undefined, undefined, {
      timeout: 15 * 60_000,
    });
    const outcome = (await page.evaluate(() => window.__credentialProofResult)) as
      | { ok: true; result: HarnessResult }
      | { ok: false; error: string };
    if (!outcome.ok) throw new Error(`browser flow failed: ${outcome.error}`);
    return outcome.result;
  } finally {
    await browser.close();
    await server.close();
  }
}

async function main(): Promise<void> {
  const api = await Barretenberg.new();
  const signers = await Promise.all(
    PROVIDER_KEYS.map((key, index) =>
      loadLocalSigner(new RawPrivateKeyLoader(key, `p${String(index + 1)}`)),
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
  const local = await deployLocalErc8262({ chainId: 84532, providers });
  const issuer = await startTestCredentialIssuer({
    api,
    deployment: local.deployment,
    rpcUrl: local.rpcUrl,
    providerId: 1,
    credentialSigner: signers[0] as (typeof signers)[number],
    publisherKey: ANVIL_KEYS[4],
  });
  try {
    const config = {
      rpcUrl: local.rpcUrl,
      issuerUrl: issuer.url,
      deployment: local.deploymentJson,
    };
    // Two holders: one Oracle attestation per (holder, jurisdiction, type) and time.
    for (const [isolated, holderKey] of [
      [false, ANVIL_KEYS[7]],
      [true, ANVIL_KEYS[8]],
    ] as const) {
      const result = await measure(config, isolated, holderKey);
      const [cold, ...warm] = result.proveMs;
      const warmMean =
        warm.length === 0 ? Number.NaN : warm.reduce((a, b) => a + b, 0) / warm.length;
      process.stdout.write(
        `${JSON.stringify({
          crossOriginIsolated: result.crossOriginIsolated,
          hardwareConcurrency: result.hardwareConcurrency,
          userAgent: result.userAgent,
          coldMs: Math.round(cold ?? Number.NaN),
          warmMeanMs: Math.round(warmMean),
          proveMs: result.proveMs.map(Math.round),
          submitted: result.txHash,
          status: result.status,
        })}\n`,
      );
    }
  } finally {
    await issuer.close();
    await local.stop();
    for (const signer of signers) signer.destroy();
    await api.destroy();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `measure-credential-proof failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
