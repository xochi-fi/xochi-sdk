/**
 * Both testnets, the way staging runs them, no mocks: ERC-8262 deployed by its
 * own scripts on two anvils (Base Sepolia 84532 and Ethereum Sepolia
 * 11155111), provider 1's one SoftHSM key as the credential signer on both (as
 * on the published erc8262-testnet-v3 Oracles), one reference daemon per chain
 * pinned to it, one issuer per chain with its own public origin and state, and
 * the publisher's one keystore on both.
 *
 * The widget's settings list both chains (`chains`); on Sepolia the holder
 * goes through the widget's own 0x04 flow, lands an attestation there only,
 * the receipt reads it back with the configured provider name, and a renewal
 * while the proof is valid (outside the renew window) lands too. Each
 * issuer refuses the other chain's requests.
 *
 * Needs anvil, forge, cast, softhsm2-util, pkcs11-tool and an ERC-8262
 * checkout (ERC_8262_PATH or beside the repo). Skips locally without them;
 * fails in CI.
 */

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { Barretenberg } from "@aztec-foundation/bb.js";
import {
  RawPrivateKeyLoader,
  bytesToHex,
  computeSignerPubkeyHash,
  loadLocalSigner,
  openPkcs11Signer,
} from "@xochi/provider";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  keccak256,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { getBlock } from "viem/actions";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ANVIL_KEYS,
  deployLocalErc8262,
  hasDeployScripts,
  type LocalErc8262,
} from "../../sdk/test/erc8262-local.ts";
import {
  CredentialIssuerRefusedError,
  proveCredential,
  readCredentialStatus,
  requestCredential,
  submitCredential,
} from "../../widget/src/credential/flow.ts";
import { findReceiptTx, readReceiptRecord } from "../../widget/src/credential/receipt.ts";
import { providerName } from "../../widget/src/credential/receiptView.ts";
import {
  forChain,
  parseCredentialProofSettings,
  type CredentialProofConfig,
} from "../../widget/src/credential/settings.ts";
import {
  REPO_ROOT,
  SOFTHSM_MODULE,
  foundryKeystore,
  freePort,
  provisionSoftHsm,
  startNodeService,
  writeSecret,
  type Service,
  type SoftHsm,
} from "./harness.ts";

const runCommand = promisify(execFile);

async function hasTool(name: string, args: string[]): Promise<boolean> {
  try {
    await runCommand(name, args);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

const CHAIN_IDS = [84532, 11155111] as const;
const HOLDER_INDEX = 7;
const HOLDER = privateKeyToAddress(ANVIL_KEYS[HOLDER_INDEX]);
const PUBLISHER_INDEX = 4;
const ROOT_KEY = "chains-test-credential-root-key";
const SIGNALS_KEY = "chains-test-signals-key";
const PUBLISHER_PASSWORD = "chains-test-publisher-password";
const OTHER_PROVIDER_KEYS = [0x42, 0x43].map((seed) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : i)),
);
const PROVIDER_NAMES = { "1": "Xochi test issuer", "2": "Test signer B", "3": "Test signer C" };

const available =
  hasDeployScripts() &&
  SOFTHSM_MODULE !== undefined &&
  (await hasTool("softhsm2-util", ["--version"])) &&
  (await hasTool("pkcs11-tool", ["--help"])) &&
  (await hasTool("cast", ["--version"]));
if (!available && process.env.CI) {
  throw new Error("ERC-8262 scripts, SoftHSM, OpenSC or foundry missing; CI must run this suite");
}

/** One chain's stack: its anvil, daemon and issuer. */
interface ChainStack {
  chainId: number;
  local: LocalErc8262;
  publicClient: PublicClient;
  daemon: Service;
  issuer: Service;
  issuerUrl: string;
}

describe.skipIf(!available)("hosted issuers on Base Sepolia and Ethereum Sepolia", () => {
  let api: Barretenberg;
  let hsm: SoftHsm;
  let scratch: string;
  const stacks = new Map<number, ChainStack>();
  let settings: CredentialProofConfig;

  const stack = (chainId: number): ChainStack => {
    const found = stacks.get(chainId);
    if (found === undefined) throw new Error(`no stack for ${String(chainId)}`);
    return found;
  };
  const wallet = (chainId: number) =>
    createWalletClient({
      chain: stack(chainId).publicClient.chain,
      transport: http(stack(chainId).local.rpcUrl),
      account: privateKeyToAccount(ANVIL_KEYS[HOLDER_INDEX]),
    });
  const chainNow = async (chainId: number) =>
    Number((await getBlock(stack(chainId).publicClient, { blockTag: "latest" })).timestamp);

  async function status(chainId: number) {
    const { publicClient } = stack(chainId);
    const head = await getBlock(publicClient, { blockTag: "latest" });
    return readCredentialStatus({
      publicClient,
      deployment: forChain(settings, chainId).deployment,
      holder: HOLDER,
      jurisdictionId: settings.jurisdictionId,
      blockNumber: head.number,
      now: Number(head.timestamp),
    });
  }

  /** The widget's 0x04 flow on `chainId`, against that chain's issuer. */
  async function proveOn(chainId: number): Promise<void> {
    const onChain = forChain(settings, chainId);
    const { publicClient } = stack(chainId);
    const credential = await requestCredential({
      issuerUrl: onChain.issuerUrl,
      deployment: onChain.deployment,
      holder: HOLDER,
      now: await chainNow(chainId),
      sign: (message) => wallet(chainId).signMessage({ message }),
    });
    const { bundle } = await proveCredential({
      deployment: onChain.deployment,
      credential,
      jurisdictionId: onChain.jurisdictionId,
      publicClient,
      proofTimestamp: await chainNow(chainId),
    });
    await submitCredential({
      bundle,
      deployment: onChain.deployment,
      publicClient,
      walletClient: wallet(chainId),
      onSent: () => undefined,
    });
  }

  beforeAll(async () => {
    api = await Barretenberg.new();
    scratch = mkdtempSync(join(tmpdir(), "issuer-chains-"));
    hsm = await provisionSoftHsm(SOFTHSM_MODULE as string);

    process.env.SOFTHSM2_CONF = hsm.conf;
    const hsmSigner = await openPkcs11Signer({
      modulePath: hsm.modulePath,
      tokenLabel: hsm.tokenLabel,
      pin: hsm.pin,
      keyLabel: hsm.keyLabel,
      label: "chains-e2e",
    });
    const hsmPubkeyHash = bytesToHex(
      await computeSignerPubkeyHash(api, hsmSigner.publicKeyX, hsmSigner.publicKeyY),
    );
    const credentialSigner = getAddress(
      `0x${keccak256(
        `0x${Buffer.from(hsmSigner.publicKeyX).toString("hex")}${Buffer.from(hsmSigner.publicKeyY).toString("hex")}`,
      ).slice(-40)}`,
    );
    hsmSigner.destroy();
    const others = await Promise.all(
      OTHER_PROVIDER_KEYS.map(async (key, index) => {
        const signer = await loadLocalSigner(
          new RawPrivateKeyLoader(key, `provider-${String(index + 2)}`),
        );
        const hash = bytesToHex(
          await computeSignerPubkeyHash(api, signer.publicKeyX, signer.publicKeyY),
        );
        signer.destroy();
        return {
          id: index + 2,
          publisherIndex: PUBLISHER_INDEX + 1 + index,
          credentialSigner: privateKeyToAddress(bytesToHex(key)),
          signerPubkeyHash: hash,
        };
      }),
    );

    const keystoreDir = join(scratch, "keystore");
    mkdirSync(keystoreDir, { mode: 0o700 });
    const keystore = await foundryKeystore(
      keystoreDir,
      "provider1-publisher",
      ANVIL_KEYS[PUBLISHER_INDEX],
      PUBLISHER_PASSWORD,
    );
    const rootKeyFile = writeSecret(join(scratch, "signer-root-api-key"), ROOT_KEY);
    const passwordFile = writeSecret(join(scratch, "publisher-password"), PUBLISHER_PASSWORD);

    // Sequential: each deploy clones ERC-8262 and runs forge.
    for (const chainId of CHAIN_IDS) {
      const local = await deployLocalErc8262({
        chainId,
        providers: [
          {
            id: 1,
            publisherIndex: PUBLISHER_INDEX,
            credentialSigner,
            signerPubkeyHash: hsmPubkeyHash,
          },
          ...others,
        ],
      });
      const publicClient = createPublicClient({
        chain: defineChain({
          id: chainId,
          name: `local ${String(chainId)}`,
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: { default: { http: [local.rpcUrl] } },
        }),
        transport: http(local.rpcUrl),
      });
      const dir = join(scratch, String(chainId));
      mkdirSync(dir);
      // The chain's daemon: the same token, pinned to this chain and Oracle.
      const daemonPort = await freePort();
      const daemonUrl = `http://127.0.0.1:${String(daemonPort)}`;
      const daemon = await startNodeService({
        name: `daemon-${String(chainId)}`,
        entry: "daemon/src/index.ts",
        cwd: join(REPO_ROOT, "packages/provider"),
        env: {
          SOFTHSM2_CONF: hsm.conf,
          SIGNER_PKCS11_MODULE: hsm.modulePath,
          SIGNER_PKCS11_TOKEN_LABEL: hsm.tokenLabel,
          SIGNER_PKCS11_PIN_FILE: hsm.pinFile,
          SIGNER_PKCS11_KEY_LABEL: hsm.keyLabel,
          SIGNER_API_KEY: SIGNALS_KEY,
          SIGNER_CREDENTIAL_ROOT_API_KEY: ROOT_KEY,
          SIGNER_CREDENTIAL_ROOT_LEDGER_DIR: join(dir, "ledger"),
          SIGNER_CHAIN_ID: String(chainId),
          SIGNER_ORACLE_ADDRESS: local.deployment.contracts.ERC8262Oracle,
          SIGNER_PROVIDER_ID: "1",
          SIGNER_HTTP_PORT: String(daemonPort),
          SIGNER_AUDIT_LOG: join(dir, "audit.jsonl"),
        },
        healthUrl: `${daemonUrl}/healthz`,
      });
      const stateDir = join(dir, "state");
      mkdirSync(stateDir, { mode: 0o750 });
      const deploymentFile = join(dir, `${String(chainId)}.json`);
      writeFileSync(deploymentFile, JSON.stringify(local.deploymentJson));
      const issuerPort = await freePort();
      const issuerUrl = `http://localhost:${String(issuerPort)}/`;
      const issuer = await startNodeService({
        name: `issuer-${String(chainId)}`,
        entry: "packages/issuer/src/main.ts",
        cwd: REPO_ROOT,
        env: {
          ISSUER_PUBLIC_ORIGIN: new URL(issuerUrl).origin,
          ISSUER_CORS_ORIGINS: "https://widget.example",
          ISSUER_HTTP_HOST: "127.0.0.1",
          ISSUER_HTTP_PORT: String(issuerPort),
          ISSUER_CHAIN_ID: String(chainId),
          ISSUER_RPC_URL: local.rpcUrl,
          ISSUER_DEPLOYMENT_FILE: deploymentFile,
          ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT: "1",
          ISSUER_PROVIDER_ID: "1",
          ISSUER_SIGNER_DAEMON_URL: daemonUrl,
          ISSUER_SIGNER_ROOT_API_KEY_FILE: rootKeyFile,
          ISSUER_PUBLISHER_KEYSTORE: keystore,
          ISSUER_PUBLISHER_PASSWORD_FILE: passwordFile,
          ISSUER_STATE_DIR: stateDir,
        },
        healthUrl: `http://127.0.0.1:${String(issuerPort)}/healthz`,
      });
      stacks.set(chainId, { chainId, local, publicClient, daemon, issuer, issuerUrl });
    }

    settings = parseCredentialProofSettings({
      live: true,
      chains: CHAIN_IDS.map((chainId) => ({
        chainId,
        rpcUrl: stack(chainId).local.rpcUrl,
        issuerUrl: stack(chainId).issuerUrl,
        deployment: stack(chainId).local.deploymentJson,
      })),
      providerNames: { "84532": PROVIDER_NAMES, "11155111": PROVIDER_NAMES },
    });
  }, 600_000);

  afterAll(async () => {
    for (const entry of stacks.values()) {
      if (process.env.ISSUER_E2E_LOGS === "1") console.log(entry.issuer.output());
      await entry.issuer.stop();
      await entry.daemon.stop();
      await entry.local.stop();
    }
    hsm?.cleanup();
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
    await api?.destroy();
  });

  it("runs one issuer per chain, each with the same HSM key as the Oracle's signer", async () => {
    for (const chainId of CHAIN_IDS) {
      const url = new URL("healthz", stack(chainId).issuerUrl).href.replace(
        "localhost",
        "127.0.0.1",
      );
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        status: "ok",
        chainId,
        providerId: 1,
        publisher: privateKeyToAddress(ANVIL_KEYS[PUBLISHER_INDEX]),
      });
    }
  });

  it("proves on Ethereum Sepolia through the widget flow; Base Sepolia stays untouched", async () => {
    expect(settings.chains.map((chain) => chain.chainId)).toEqual([84532, 11155111]);
    await proveOn(11155111);
    expect((await status(11155111)).state).toBe("valid");
    expect(await status(84532)).toEqual({ state: "none" });
  });

  it("reads the Sepolia receipt back and names the provider from config", async () => {
    const recorded = await status(11155111);
    if (recorded.state === "none") throw new Error("no attestation");
    const onChain = forChain(settings, 11155111);
    const key = {
      chainId: 11155111,
      oracle: onChain.deployment.contracts.ERC8262Oracle,
      jurisdictionId: onChain.jurisdictionId,
      holder: HOLDER,
    };
    const { publicClient } = stack(11155111);
    const txHash = await findReceiptTx({
      publicClient,
      key,
      proofHash: recorded.proofHash,
      recordedAt: recorded.recordedAt,
    });
    expect(txHash).not.toBeNull();
    const record = await readReceiptRecord({
      publicClient,
      key,
      txHash: txHash as `0x${string}`,
      publicInputsHash: recorded.publicInputsHash,
      providers: onChain.deployment.providers,
    });
    expect(record).toMatchObject({ proofType: 4, providerId: 1n, credentialType: 1 });
    if (record?.proofType !== 4) return;
    expect(providerName(record.providerId, onChain.providerNames).long).toBe(
      "Xochi test issuer #1",
    );
  });

  it("refuses the other chain's request at each issuer", async () => {
    for (const [asked, other] of [
      [84532, 11155111],
      [11155111, 84532],
    ] as const) {
      const refused = await requestCredential({
        issuerUrl: stack(asked).issuerUrl,
        deployment: forChain(settings, other).deployment,
        holder: HOLDER,
        now: await chainNow(other),
        sign: (message) => wallet(other).signMessage({ message }),
      }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(CredentialIssuerRefusedError);
      expect((refused as CredentialIssuerRefusedError).refusal.code).toBe("WRONG_DEPLOYMENT");
    }
  });

  it("renews on Sepolia while valid, outside the renew window", async () => {
    const before = await status(11155111);
    if (before.state !== "valid") throw new Error("expected a valid proof");
    const { publicClient } = stack(11155111);
    // A short step: the daemon bounds a root's notAfter by its own clock.
    await publicClient.request({ method: "evm_increaseTime" as never, params: [120] as never });
    await publicClient.request({ method: "evm_mine" as never, params: [] as never });
    expect(await status(11155111)).toMatchObject({ state: "valid", renewDue: false });
    await proveOn(11155111);
    const after = await status(11155111);
    if (after.state !== "valid") throw new Error("renewal did not land");
    expect(after.expiresAt).toBeGreaterThanOrEqual(before.expiresAt + 120);
    expect(after.publicInputsHash).not.toBe(before.publicInputsHash);
    // Each chain's daemon signed only its own chain's roots.
    for (const chainId of CHAIN_IDS) {
      const log = join(scratch, String(chainId), "audit.jsonl");
      const audit = (existsSync(log) ? readFileSync(log, "utf8") : "")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as { route: string; outcome: string });
      const signed = audit.filter(
        (entry) => entry.route === "/sign-credential-root" && entry.outcome === "signed",
      );
      expect(signed).toHaveLength(chainId === 11155111 ? 2 : 0);
    }
  });
});
