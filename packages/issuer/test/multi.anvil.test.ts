/**
 * Compliance signals (0x09, 2 of 3 providers for US) end to end, no mocks:
 *
 * - ERC-8262 deployed by its own scripts on an anvil running as Base Sepolia
 *   (84532), providers 1, 2 and 3 registered with keys generated on three
 *   SoftHSM tokens, one per provider;
 * - three `@xochi/provider` reference daemons, each its own process on
 *   loopback with its own token and signals bearer key (provider 1's also
 *   signs credential roots, as on the host);
 * - this service as its own process, asking the three daemons;
 * - the holder goes through the widget's own 0x09 flow
 *   (`requestComplianceSignals`, bb.js `proveComplianceSignals`,
 *   `submitCredential`), then the receipt is read back from the transaction
 *   (`readReceiptRecord`) and rendered (`receiptView`).
 *
 * Then: a daemon answering with a key not registered for its provider is
 * left out; with provider 3 down the proof is 2 of 3; with 2 and 3 down a US
 * request is `PROVIDER_UNAVAILABLE` (an EU request, floor 1, still signs).
 *
 * Needs what `issuer.anvil.test.ts` needs; skips locally without it, fails in CI.
 */

import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { Barretenberg } from "@aztec-foundation/bb.js";
import { bytesToHex, computeSignerPubkeyHash } from "@xochi/provider";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  keccak256,
  type Hex,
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
  COMPLIANCE_MULTI_PROOF_TYPE,
  CredentialIssuerRefusedError,
  proveComplianceSignals,
  readCredentialStatus,
  requestComplianceSignals,
  submitCredential,
  type ComplianceSignals,
} from "../../widget/src/credential/flow.ts";
import { readReceiptRecord, type ReceiptKey } from "../../widget/src/credential/receipt.ts";
import { receiptView } from "../../widget/src/credential/receiptView.ts";
import { credentialRefusalNotice } from "../../widget/src/credential/summary.ts";
import {
  parseCredentialProofSettings,
  type CredentialProofConfig,
} from "../../widget/src/credential/settings.ts";
import {
  REPO_ROOT,
  SOFTHSM_MODULE,
  foundryKeystore,
  freePort,
  provisionSoftHsm,
  softHsmPublicKey,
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
    // Missing tool: the suite skips locally (and fails in CI, below).
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

const CHAIN_ID = 84532;
const US = 1;
const EU = 0;
const PUBLISHER_INDEX = 4;
const HOLDER_INDEX = 7;
const SECOND_HOLDER_INDEX = 8;
const ROOT_KEY = "multi-test-credential-root-key";
const PUBLISHER_PASSWORD = "multi-test-publisher-password";
const PROVIDERS = [1, 2, 3] as const;
/**
 * ERC-8262's canonical provider set of the testnet config (weights
 * `[100, 0, ...]`, expansion `[1, 2, 3]`), which its Bootstrap registers.
 */
const TESTNET_CANONICAL_SET = "0x1e31e80def51dadadb4125509d0359354b07c3b09f6ff28f555e0db6ff236f5b";
const EXPANSION_ABI = [
  {
    type: "function",
    name: "getProviderConfigExpansion",
    stateMutability: "view",
    inputs: [{ name: "configHash", type: "bytes32" }],
    outputs: [{ name: "providerIds", type: "uint256[]" }],
  },
] as const;
const signalsKey = (id: number) => `multi-test-signals-key-${String(id)}`;

const available =
  hasDeployScripts() &&
  SOFTHSM_MODULE !== undefined &&
  (await hasTool("softhsm2-util", ["--version"])) &&
  (await hasTool("pkcs11-tool", ["--help"])) &&
  (await hasTool("cast", ["--version"]));
if (!available && process.env.CI) {
  throw new Error("ERC-8262 scripts, SoftHSM, OpenSC or foundry missing; CI must run this suite");
}

describe.skipIf(!available)("compliance signals from three provider daemons (0x09)", () => {
  let api: Barretenberg;
  let scratch: string;
  let local: LocalErc8262;
  let publicClient: PublicClient;
  let settings: CredentialProofConfig;
  let issuer: Service;
  let issuerEnv: Record<string, string>;
  let issuerPort: number;
  const hsms = new Map<number, SoftHsm>();
  const daemons = new Map<number, Service>();
  const daemonUrls = new Map<number, string>();
  const outputs: string[] = [];

  const issuerUrl = () => `http://127.0.0.1:${String(issuerPort)}/`;

  const walletFor = (index: number) =>
    createWalletClient({
      chain: publicClient.chain,
      transport: http(local.rpcUrl),
      account: privateKeyToAccount(ANVIL_KEYS[index]),
    });

  async function chainNow(): Promise<number> {
    return Number((await getBlock(publicClient, { blockTag: "latest" })).timestamp);
  }

  async function requestFor(index: number, jurisdictionId = US): Promise<ComplianceSignals> {
    const wallet = walletFor(index);
    return requestComplianceSignals({
      issuerUrl: issuerUrl(),
      deployment: settings.deployment,
      holder: wallet.account.address,
      jurisdictionId,
      now: await chainNow(),
      sign: (message) => wallet.signMessage({ message }),
    });
  }

  async function startIssuer(change: Record<string, string> = {}): Promise<void> {
    issuer = await startNodeService({
      name: "issuer",
      entry: "packages/issuer/src/main.ts",
      cwd: REPO_ROOT,
      env: { ...issuerEnv, ...change },
      healthUrl: `${issuerUrl()}healthz`,
      ready: (code) => code === 200 || code === 503,
    });
  }

  async function stopIssuer(): Promise<void> {
    await issuer.stop();
    outputs.push(issuer.output());
  }

  async function stopDaemon(id: number): Promise<void> {
    const daemon = daemons.get(id);
    if (daemon === undefined) return;
    await daemon.stop();
    outputs.push(daemon.output());
    daemons.delete(id);
  }

  /** Prove, submit from the holder's wallet, and read the receipt back from the tx. */
  async function proveSubmitAndRead(index: number, signals: ComplianceSignals) {
    const { bundle } = await proveComplianceSignals({
      deployment: settings.deployment,
      signals,
      publicClient,
    });
    expect(bundle.proofType).toBe(COMPLIANCE_MULTI_PROOF_TYPE);
    const sent: Hex[] = [];
    const txHash = await submitCredential({
      bundle,
      deployment: settings.deployment,
      publicClient,
      walletClient: walletFor(index),
      onSent: (hash) => sent.push(hash),
    });
    const head = await getBlock(publicClient, { blockTag: "latest" });
    const holder = walletFor(index).account.address;
    const status = await readCredentialStatus({
      publicClient,
      deployment: settings.deployment,
      holder,
      jurisdictionId: US,
      proofType: COMPLIANCE_MULTI_PROOF_TYPE,
      blockNumber: head.number,
      now: Number(head.timestamp),
    });
    expect(status.state).toBe("valid");
    if (status.state !== "valid") throw new Error("not valid");
    const key: ReceiptKey = {
      chainId: CHAIN_ID,
      oracle: settings.deployment.contracts.ERC8262Oracle,
      jurisdictionId: US,
      proofType: COMPLIANCE_MULTI_PROOF_TYPE,
      holder,
    };
    const record = await readReceiptRecord({
      publicClient,
      key,
      txHash,
      publicInputsHash: status.publicInputsHash,
      providers: settings.deployment.providers,
    });
    const view = receiptView({
      proofType: 9,
      jurisdictionId: US,
      providerCount: settings.deployment.providers.length,
      status,
      phase: "idle",
      phaseElapsedMs: 0,
      checkedAt: Number(head.timestamp),
      network: "Base Sepolia",
      testnet: true,
      oracle: settings.deployment.contracts.ERC8262Oracle,
      explorerUrl: null,
      record,
      recordError: false,
      providerNames: {},
      unlocks: null,
      trustEconomicsLive: false,
      formatTime: String,
    });
    return { record, view, txHash, sent };
  }

  beforeAll(async () => {
    api = await Barretenberg.new();
    scratch = mkdtempSync(join(tmpdir(), "issuer-multi-e2e-"));

    // One token and key per provider; identities read with pkcs11-tool.
    const identities = await Promise.all(
      PROVIDERS.map(async (id) => {
        const hsm = await provisionSoftHsm(SOFTHSM_MODULE as string, id);
        hsms.set(id, hsm);
        const { x, y } = await softHsmPublicKey(hsm);
        return {
          id,
          publisherIndex: PUBLISHER_INDEX + id - 1,
          credentialSigner: getAddress(
            `0x${keccak256(`0x${Buffer.from(x).toString("hex")}${Buffer.from(y).toString("hex")}`).slice(-40)}`,
          ),
          signerPubkeyHash: bytesToHex(await computeSignerPubkeyHash(api, x, y)),
        };
      }),
    );
    local = await deployLocalErc8262({ chainId: CHAIN_ID, providers: identities });
    publicClient = createPublicClient({
      chain: defineChain({
        id: CHAIN_ID,
        name: "local base-sepolia",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [local.rpcUrl] } },
      }),
      transport: http(local.rpcUrl),
    });

    // Three daemons, as on the host: loopback, PKCS#11, one per provider.
    for (const id of PROVIDERS) {
      const hsm = hsms.get(id) as SoftHsm;
      const port = await freePort();
      const url = `http://127.0.0.1:${String(port)}`;
      daemonUrls.set(id, url);
      daemons.set(
        id,
        await startNodeService({
          name: `daemon ${String(id)}`,
          entry: "daemon/src/index.ts",
          cwd: join(REPO_ROOT, "packages/provider"),
          env: {
            SOFTHSM2_CONF: hsm.conf,
            SIGNER_PKCS11_MODULE: hsm.modulePath,
            SIGNER_PKCS11_TOKEN_LABEL: hsm.tokenLabel,
            SIGNER_PKCS11_PIN_FILE: hsm.pinFile,
            SIGNER_PKCS11_KEY_LABEL: hsm.keyLabel,
            SIGNER_API_KEY: signalsKey(id),
            ...(id === 1
              ? {
                  SIGNER_CREDENTIAL_ROOT_API_KEY: ROOT_KEY,
                  SIGNER_CREDENTIAL_ROOT_LEDGER_DIR: join(scratch, "ledger"),
                  SIGNER_PROVIDER_ID: "1",
                }
              : {}),
            SIGNER_CHAIN_ID: String(CHAIN_ID),
            SIGNER_ORACLE_ADDRESS: local.deployment.contracts.ERC8262Oracle,
            SIGNER_HTTP_PORT: String(port),
            SIGNER_AUDIT_LOG: join(scratch, `audit-${String(id)}.jsonl`),
          },
          healthUrl: `${url}/healthz`,
        }),
      );
    }

    const keystoreDir = join(scratch, "keystore");
    mkdirSync(keystoreDir, { mode: 0o700 });
    const keystore = await foundryKeystore(
      keystoreDir,
      "provider1-publisher",
      ANVIL_KEYS[PUBLISHER_INDEX],
      PUBLISHER_PASSWORD,
    );
    const stateDir = join(scratch, "state");
    mkdirSync(stateDir, { mode: 0o750 });
    const deploymentFile = join(scratch, "84532.json");
    writeFileSync(deploymentFile, JSON.stringify(local.deploymentJson));

    issuerPort = await freePort();
    issuerEnv = {
      ISSUER_PUBLIC_ORIGIN: new URL(issuerUrl()).origin,
      ISSUER_HTTP_HOST: "127.0.0.1",
      ISSUER_HTTP_PORT: String(issuerPort),
      ISSUER_CHAIN_ID: String(CHAIN_ID),
      ISSUER_RPC_URL: local.rpcUrl,
      ISSUER_DEPLOYMENT_FILE: deploymentFile,
      ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT: "1",
      ISSUER_PROVIDER_ID: "1",
      ISSUER_SIGNER_DAEMON_URL: daemonUrls.get(1) as string,
      ISSUER_SIGNER_ROOT_API_KEY_FILE: writeSecret(join(scratch, "root-key"), ROOT_KEY),
      ISSUER_PUBLISHER_KEYSTORE: keystore,
      ISSUER_PUBLISHER_PASSWORD_FILE: writeSecret(
        join(scratch, "publisher-password"),
        PUBLISHER_PASSWORD,
      ),
      ISSUER_STATE_DIR: stateDir,
      ISSUER_SIGNAL_DAEMONS: PROVIDERS.map(
        (id) => `${String(id)}=${String(daemonUrls.get(id))}`,
      ).join(","),
      ISSUER_SIGNAL_API_KEY_FILES: PROVIDERS.map(
        (id) =>
          `${String(id)}=${writeSecret(join(scratch, `signals-key-${String(id)}`), signalsKey(id))}`,
      ).join(","),
    };
    await startIssuer();

    settings = parseCredentialProofSettings({
      live: true,
      chainId: CHAIN_ID,
      rpcUrl: local.rpcUrl,
      issuerUrl: issuerUrl(),
      deployment: local.deploymentJson,
      jurisdictionId: US,
      proofTypes: [4, 9],
    });
  }, 300_000);

  afterAll(async () => {
    if (issuer !== undefined) await stopIssuer();
    for (const id of [...daemons.keys()]) await stopDaemon(id);
    await local?.stop();
    for (const hsm of hsms.values()) hsm.cleanup();
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
    await api?.destroy();
  });

  it("reports each signal provider's daemon on /healthz", async () => {
    const response = await fetch(`${issuerUrl()}healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "ok",
      signalProviders: { "1": "ok", "2": "ok", "3": "ok" },
    });
  });

  it("collects three slots for US; the holder proves 3 of 3 and lands a 0x09 attestation", async () => {
    const signals = await requestFor(HOLDER_INDEX);
    expect(signals).toMatchObject({
      jurisdictionId: US,
      thresholdM: 2,
      providerCount: 3,
      configHash: settings.deployment.providerConfig.configHash,
    });
    // The set hash is one the Oracle accepts: listed by a schema-2 deployment
    // (an Oracle with the provider-set registry), else the value ERC-8262
    // Bootstrap registers for this config, pinned here.
    const accepted = settings.deployment.providerConfig.providerSetHashes?.map(
      (set) => set.hash,
    ) ?? [TESTNET_CANONICAL_SET];
    expect(accepted).toContain(signals.providerSetHash);
    // Its input, the config's provider expansion, as the Oracle holds it.
    expect(
      await publicClient.readContract({
        address: settings.deployment.contracts.ERC8262Oracle,
        abi: EXPANSION_ABI,
        functionName: "getProviderConfigExpansion",
        args: [settings.deployment.providerConfig.configHash],
      }),
    ).toEqual([1n, 2n, 3n]);
    expect(signals.signers).toEqual([1n, 2n, 3n]);
    expect(signals.slots.map((slot) => slot.slotIndex)).toEqual([0, 1, 2]);

    const { record, view, txHash, sent } = await proveSubmitAndRead(HOLDER_INDEX, signals);
    expect(sent).toContain(txHash);
    expect(record).toEqual({ proofType: 9, txHash, signers: [1n, 2n, 3n], thresholdM: 2 });
    expect(view.card?.by.provider).toBe("Providers 1, 2, 3 (3 of 3)");
    expect(view.line).toMatchObject({
      claim: "Compliance US (test)",
      provider: "Providers 1, 2, 3",
    });
  });

  it("leaves out a daemon whose key is not its provider's", async () => {
    await stopIssuer();
    // Provider 3's slot asked of provider 1's daemon: it signs, but with key 1.
    await startIssuer({
      ISSUER_SIGNAL_DAEMONS: `1=${String(daemonUrls.get(1))},2=${String(daemonUrls.get(2))},3=${String(daemonUrls.get(1))}`,
      ISSUER_SIGNAL_API_KEY_FILES: issuerEnv.ISSUER_SIGNAL_API_KEY_FILES.replace(
        /3=[^,]+/,
        `3=${join(scratch, "signals-key-1")}`,
      ),
    });
    const signals = await requestFor(SECOND_HOLDER_INDEX);
    expect(signals.signers).toEqual([1n, 2n]);
    const lines = issuer
      .output()
      .split("\n")
      .filter((line) => line.includes("signal_provider_failed"));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      providerId: 3,
      error: expect.stringContaining("not the provider's registered signer") as unknown,
    });
    await stopIssuer();
    await startIssuer();
  });

  it("with provider 3 down, proves 2 of 3; the receipt names providers 1 and 2", async () => {
    await stopDaemon(3);
    // /healthz is cached for 10 s: wait for the next report.
    let health: { signalProviders?: Record<string, string> } = {};
    for (let attempt = 0; attempt < 30; attempt += 1) {
      health = (await (await fetch(`${issuerUrl()}healthz`)).json()) as typeof health;
      if (health.signalProviders?.["3"] !== "ok") break;
      await new Promise((done) => setTimeout(done, 500));
    }
    // A provider down does not stop 0x04 issuing: it is reported apart from `checks`.
    expect(health).toMatchObject({
      status: "ok",
      signalProviders: { "1": "ok", "2": "ok", "3": "unreachable" },
    });

    const signals = await requestFor(SECOND_HOLDER_INDEX);
    expect(signals.signers).toEqual([1n, 2n]);
    expect(signals.thresholdM).toBe(2);
    const { record, view, txHash } = await proveSubmitAndRead(SECOND_HOLDER_INDEX, signals);
    expect(record).toEqual({ proofType: 9, txHash, signers: [1n, 2n], thresholdM: 2 });
    expect(view.card?.by.provider).toBe("Providers 1, 2 (2 of 3)");
    expect(view.line).toMatchObject({
      claim: "Compliance US (test)",
      provider: "Providers 1, 2",
    });
  });

  it("with providers 2 and 3 down, refuses US with PROVIDER_UNAVAILABLE; EU (floor 1) still signs", async () => {
    await stopDaemon(2);
    const refused = await requestFor(HOLDER_INDEX).then(
      () => {
        throw new Error("expected PROVIDER_UNAVAILABLE, the issuer signed");
      },
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(CredentialIssuerRefusedError);
    const { refusal, retryAtMs } = refused as CredentialIssuerRefusedError;
    expect(refusal).toMatchObject({ status: 503, code: "PROVIDER_UNAVAILABLE", rawCode: null });
    expect(refusal.retryAfterSeconds).toBeGreaterThan(0);
    const notice = credentialRefusalNotice({
      refusal,
      retryAtMs,
      nowMs: Date.now(),
      network: "Base Sepolia",
      formatTime: (seconds) => new Date(seconds * 1_000).toISOString(),
    });
    expect(notice.message).toBe("Too few providers could sign; try again in a minute.");
    expect(notice.detail).toBe("Providers down · PROVIDER_UNAVAILABLE · HTTP 503");

    const eu = await requestFor(HOLDER_INDEX, EU);
    expect(eu).toMatchObject({ jurisdictionId: EU, thresholdM: 1 });
    expect(eu.signers).toEqual([1n]);

    const metrics = await (await fetch(`${issuerUrl()}metrics`)).text();
    expect(metrics).toContain(
      'xochi_issuer_signal_requests_total{outcome="provider_unavailable"} 1',
    );
  });

  it("never logs a holder address or a signals key", () => {
    const logs = [...outputs, issuer.output()].join("\n");
    for (const index of [HOLDER_INDEX, SECOND_HOLDER_INDEX]) {
      const address = privateKeyToAddress(ANVIL_KEYS[index]);
      expect(logs.toLowerCase()).not.toContain(address.slice(2).toLowerCase());
    }
    for (const id of PROVIDERS) expect(logs).not.toContain(signalsKey(id));
    expect(readFileSync(join(scratch, "audit-2.jsonl"), "utf8")).toContain('"route":"/sign-multi"');
  });
});
