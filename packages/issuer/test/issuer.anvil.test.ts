/**
 * The hostable issuer end to end, no mocks:
 *
 * - ERC-8262 deployed by its own scripts on an anvil running as Base Sepolia
 *   (84532, `@xochi/sdk` test/erc8262-local.ts);
 * - provider 1's credential signer is a key generated on a SoftHSM token and
 *   used only by the `@xochi/provider` reference daemon, run as its own
 *   process over loopback; the publisher is a Foundry keystore;
 * - this service runs as its own process from `src/main.ts`, with a public
 *   origin that is not its listen address;
 * - the holder goes through the widget's own 0x04 flow (`requestCredential`,
 *   bb.js `proveCredential`, `submitCredential`).
 *
 * Then: origin and replay checks, a restart (spent nonces and holders
 * survive), rate limits, CORS, and the refresh timer's path: ERC-8262's
 * `credential-tree.ts` over the issuance this service exports, signed by the
 * daemon, published by ERC-8262's `PublishCredentialRoot.s.sol`, and proved
 * by the holder.
 *
 * Needs anvil, forge, cast, softhsm2-util, pkcs11-tool and an ERC-8262
 * checkout with credential-tree.ts (ERC_8262_PATH or beside the repo). Skips
 * locally without them; fails in CI.
 */

import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { Barretenberg } from "@aztec/bb.js";
import {
  RawPrivateKeyLoader,
  bytesToHex,
  computeSignerPubkeyHash,
  loadLocalSigner,
  openPkcs11Signer,
} from "@xochi/provider";
import { ERC8262Oracle, type IssuedCredential } from "@xochi/sdk";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  keccak256,
  type Chain,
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
  proveCredential,
  readCredentialStatus,
  requestCredential,
  submitCredential,
} from "../../widget/src/credential/flow.ts";
import {
  TEST_CREDENTIAL_ATTRIBUTE,
  credentialRequestMessage,
  isTestCredential,
  newCredentialRequestNonce,
  type UnsignedCredentialRequest,
} from "../../widget/src/credential/request.ts";
import {
  parseCredentialProofSettings,
  type CredentialProofConfig,
} from "../../widget/src/credential/settings.ts";
import { SigningDaemonClient } from "../src/daemon-client.ts";
import { createLogger } from "../src/log.ts";
import { RootPublisher } from "../src/publisher.ts";
import { buildEpochTree } from "../src/tree.ts";
import { hasCredentialTreeScript, runErc8262CredentialTree } from "./erc8262.ts";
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
    // Missing tool: the suite skips locally (and fails in CI, below).
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

const CHAIN_ID = 84532;
const HOLDER_INDEX = 7;
const HOLDER = privateKeyToAddress(ANVIL_KEYS[HOLDER_INDEX]);
const RATE_HOLDER_INDEX = 8;
const PUBLISHER_INDEX = 4;
const SIGNALS_KEY = "issuer-test-signals-key";
const ROOT_KEY = "issuer-test-credential-root-key";
const PUBLISHER_PASSWORD = "issuer-test-publisher-password";
const OPERATOR_HOLDER = "0x000000000000000000000000000000000000dEaD";
const IP_HEADER = "x-test-client-ip";
/** The address the proxy reports for the main holder's requests. */
const HOLDER_IP = "198.51.100.7";
const SPOOFED_IP = "203.0.113.9";
const PER_HOLDER = 2;
const REJECTS = 5;
const NEW_PER_DAY = 2;
const MAX_HOLDERS = 5;
const GLOBAL = 30;
const GRACE = 600;
/** Fresh holder wallets (test keys) for the new-holder and capacity tests. */
const NEW_KEYS = [0x51, 0x52, 0x53].map(
  (seed) => `0x${seed.toString(16).padStart(64, "0")}` as Hex,
);
const OTHER_PROVIDER_KEYS = [0x42, 0x43].map((seed) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : i)),
);

const available =
  hasDeployScripts() &&
  hasCredentialTreeScript() &&
  SOFTHSM_MODULE !== undefined &&
  (await hasTool("softhsm2-util", ["--version"])) &&
  (await hasTool("pkcs11-tool", ["--help"])) &&
  (await hasTool("cast", ["--version"]));
if (!available && process.env.CI) {
  throw new Error(
    "ERC-8262 scripts, SoftHSM, OpenSC or foundry missing; CI must run the issuer suite",
  );
}

describe.skipIf(!available)("hosted credential issuer on a local ERC-8262 deployment", () => {
  let api: Barretenberg;
  let hsm: SoftHsm;
  let local: LocalErc8262;
  let scratch: string;
  let stateDir: string;
  let daemon: Service;
  let daemonUrl: string;
  let issuer: Service;
  let issuerEnv: Record<string, string>;
  let issuerPort: number;
  let settings: CredentialProofConfig;
  let publicClient: PublicClient;
  let credentialSigner: `0x${string}`;
  const outputs: string[] = [];

  const issuerUrl = () => `http://localhost:${String(issuerPort)}/`;
  const listenOrigin = () => `http://127.0.0.1:${String(issuerPort)}`;

  /** A wallet for an anvil account index, or for a raw test key. */
  const walletFor = (who: number | Hex) =>
    createWalletClient({
      chain: publicClient.chain,
      transport: http(local.rpcUrl),
      account: privateKeyToAccount(typeof who === "number" ? ANVIL_KEYS[who] : who),
    });

  async function chainNow(): Promise<number> {
    return Number((await getBlock(publicClient, { blockTag: "latest" })).timestamp);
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

  async function signedRequest(
    index: number | Hex,
    change: Partial<UnsignedCredentialRequest> = {},
  ): Promise<string> {
    const wallet = walletFor(index);
    const unsigned: UnsignedCredentialRequest = {
      issuer: new URL(issuerUrl()).origin,
      chainId: CHAIN_ID,
      oracle: settings.deployment.contracts.ERC8262Oracle,
      holder: wallet.account.address,
      nonce: newCredentialRequestNonce(),
      issuedAt: await chainNow(),
      ...change,
    };
    const signature = await wallet.signMessage({ message: credentialRequestMessage(unsigned) });
    return JSON.stringify({ ...unsigned, signature });
  }

  async function post(
    body: string,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; error?: string; headers: Headers; body: unknown }> {
    const response = await fetch(new URL("credentials", issuerUrl()), {
      method: "POST",
      headers: { "Content-Type": "application/json", [IP_HEADER]: HOLDER_IP, ...headers },
      body,
    });
    const answer = (await response.json()) as { error?: string };
    return {
      status: response.status,
      error: answer.error,
      headers: response.headers,
      body: answer,
    };
  }

  async function requestFor(index: number): Promise<IssuedCredential> {
    const wallet = walletFor(index);
    return requestCredential({
      issuerUrl: issuerUrl(),
      deployment: settings.deployment,
      holder: wallet.account.address,
      now: await chainNow(),
      sign: (message) => wallet.signMessage({ message }),
      // The proxy's client-address header, as Cloudflare would set it.
      fetchImpl: (input, init) =>
        fetch(input, {
          ...init,
          headers: { ...(init?.headers as Record<string, string>), [IP_HEADER]: HOLDER_IP },
        }),
    });
  }

  async function advance(seconds: number): Promise<void> {
    await publicClient.request({ method: "evm_increaseTime" as never, params: [seconds] as never });
    await publicClient.request({ method: "evm_mine" as never, params: [] as never });
  }

  async function health(): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await fetch(`${listenOrigin()}/healthz`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  async function metrics(): Promise<string> {
    return (await fetch(`${listenOrigin()}/metrics`)).text();
  }

  async function proveAndSubmit(credential: IssuedCredential): Promise<void> {
    const { bundle } = await proveCredential({
      deployment: settings.deployment,
      credential,
      jurisdictionId: settings.jurisdictionId,
      publicClient,
      proofTimestamp: await chainNow(),
    });
    await submitCredential({
      bundle,
      deployment: settings.deployment,
      publicClient,
      walletClient: walletFor(HOLDER_INDEX),
    });
  }

  async function startIssuer(): Promise<void> {
    issuer = await startNodeService({
      name: "issuer",
      entry: "packages/issuer/src/main.ts",
      cwd: REPO_ROOT,
      env: issuerEnv,
      healthUrl: `${listenOrigin()}/healthz`,
    });
  }

  async function stopIssuer(): Promise<void> {
    await issuer.stop();
    outputs.push(issuer.output());
  }

  const holdersState = () =>
    JSON.parse(readFileSync(join(stateDir, "issuer/holders.json"), "utf8")) as {
      lastPublication: { epoch: string; root: Hex } | null;
      holders: { submitter: string }[];
    };

  beforeAll(async () => {
    api = await Barretenberg.new();
    scratch = mkdtempSync(join(tmpdir(), "issuer-e2e-"));
    hsm = await provisionSoftHsm(SOFTHSM_MODULE as string);

    // The HSM key's identity, read once through PKCS#11 (the daemon re-reads it).
    process.env.SOFTHSM2_CONF = hsm.conf;
    const hsmSigner = await openPkcs11Signer({
      modulePath: hsm.modulePath,
      tokenLabel: hsm.tokenLabel,
      pin: hsm.pin,
      keyLabel: hsm.keyLabel,
      label: "issuer-e2e",
    });
    const hsmPubkeyHash = bytesToHex(
      await computeSignerPubkeyHash(api, hsmSigner.publicKeyX, hsmSigner.publicKeyY),
    );
    credentialSigner = getAddress(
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
    local = await deployLocalErc8262({
      chainId: CHAIN_ID,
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
    publicClient = createPublicClient({
      chain: defineChain({
        id: CHAIN_ID,
        name: "local base-sepolia",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [local.rpcUrl] } },
      }),
      transport: http(local.rpcUrl),
    });

    // The signing daemon: PKCS#11 on SoftHSM, pinned to this chain, Oracle and provider.
    const daemonPort = await freePort();
    daemonUrl = `http://127.0.0.1:${String(daemonPort)}`;
    const ledgerDir = join(scratch, "ledger");
    daemon = await startNodeService({
      name: "daemon",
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
        SIGNER_CREDENTIAL_ROOT_LEDGER_DIR: ledgerDir,
        SIGNER_CHAIN_ID: String(CHAIN_ID),
        SIGNER_ORACLE_ADDRESS: local.deployment.contracts.ERC8262Oracle,
        SIGNER_PROVIDER_ID: "1",
        SIGNER_HTTP_PORT: String(daemonPort),
        SIGNER_AUDIT_LOG: join(scratch, "audit.jsonl"),
      },
      healthUrl: `${daemonUrl}/healthz`,
    });

    // Publisher keystore, secrets and the operator issuance file, as the role lays them out.
    const keystoreDir = join(scratch, "keystore");
    mkdirSync(keystoreDir, { mode: 0o700 });
    const keystore = await foundryKeystore(
      keystoreDir,
      "provider1-publisher",
      ANVIL_KEYS[PUBLISHER_INDEX],
      PUBLISHER_PASSWORD,
    );
    stateDir = join(scratch, "state");
    mkdirSync(stateDir, { mode: 0o750 });
    writeFileSync(
      join(stateDir, "issuance.json"),
      JSON.stringify({
        providerId: 1,
        credentials: [
          {
            submitter: OPERATOR_HOLDER,
            credentialType: 1,
            credentialAttribute: "1",
            expiryTimestamp: 4_102_444_800,
          },
        ],
      }),
    );
    const deploymentFile = join(scratch, "84532.json");
    writeFileSync(deploymentFile, JSON.stringify(local.deploymentJson));

    issuerPort = await freePort();
    issuerEnv = {
      ISSUER_PUBLIC_ORIGIN: new URL(issuerUrl()).origin,
      ISSUER_CORS_ORIGINS: "https://widget.example",
      ISSUER_HTTP_HOST: "127.0.0.1",
      ISSUER_HTTP_PORT: String(issuerPort),
      ISSUER_CHAIN_ID: String(CHAIN_ID),
      ISSUER_RPC_URL: local.rpcUrl,
      ISSUER_DEPLOYMENT_FILE: deploymentFile,
      ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT: "1",
      ISSUER_PROVIDER_ID: "1",
      ISSUER_SIGNER_DAEMON_URL: daemonUrl,
      ISSUER_SIGNER_ROOT_API_KEY_FILE: writeSecret(join(scratch, "signer-root-api-key"), ROOT_KEY),
      ISSUER_PUBLISHER_KEYSTORE: keystore,
      ISSUER_PUBLISHER_PASSWORD_FILE: writeSecret(
        join(scratch, "publisher-password"),
        PUBLISHER_PASSWORD,
      ),
      ISSUER_STATE_DIR: stateDir,
      ISSUER_CLIENT_IP_HEADER: IP_HEADER,
      ISSUER_TRUST_PROXY: "1",
      ISSUER_RATE_LIMIT_PER_HOLDER: String(PER_HOLDER),
      ISSUER_RATE_LIMIT_REJECTS_PER_IP: String(REJECTS),
      ISSUER_NEW_HOLDERS_PER_IP_PER_DAY: String(NEW_PER_DAY),
      ISSUER_RATE_LIMIT_GLOBAL: String(GLOBAL),
      ISSUER_MAX_HOLDERS: String(MAX_HOLDERS),
      ISSUER_PROOF_GRACE_SECONDS: String(GRACE),
    };
    await startIssuer();

    settings = parseCredentialProofSettings({
      live: true,
      chainId: CHAIN_ID,
      rpcUrl: local.rpcUrl,
      issuerUrl: issuerUrl(),
      deployment: local.deploymentJson,
    });
  }, 300_000);

  afterAll(async () => {
    if (issuer !== undefined) await stopIssuer();
    await daemon?.stop();
    await local?.stop();
    hsm?.cleanup();
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
    await api?.destroy();
  });

  it("reports healthy with the HSM key as the Oracle's credential signer", async () => {
    const response = await fetch(`${listenOrigin()}/healthz`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      status: "ok",
      chainId: CHAIN_ID,
      providerId: 1,
      publisher: privateKeyToAddress(ANVIL_KEYS[PUBLISHER_INDEX]),
      credentialSigner,
    });
  });

  it("issues a test credential through the widget flow; the holder proves and lands a 0x04 attestation", async () => {
    expect(await status()).toEqual({ state: "none" });
    const credential = await requestFor(HOLDER_INDEX);
    expect(credential.submitter).toBe(HOLDER);
    // Type 1 is the only public type the circuit and Oracle take for it; the
    // private attribute marks it as issued without KYC.
    expect(credential.credentialType).toBe(1);
    expect(credential.credentialAttribute.toString()).toBe(TEST_CREDENTIAL_ATTRIBUTE);
    expect(isTestCredential(credential.credentialAttribute)).toBe(true);
    expect(
      await publicClient.readContract({
        address: settings.deployment.contracts.ERC8262Oracle,
        abi: [
          {
            type: "function",
            name: "isValidCredentialRoot",
            stateMutability: "view",
            inputs: [{ name: "root", type: "bytes32" }],
            outputs: [{ name: "", type: "bool" }],
          },
        ],
        functionName: "isValidCredentialRoot",
        args: [credential.credentialRoot],
      }),
    ).toBe(true);
    await proveAndSubmit(credential);
    expect((await status()).state).toBe("valid");
  });

  it("signs only through the daemon: its audit log and ledger hold the publication", () => {
    const audit = readFileSync(join(scratch, "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { route: string; outcome: string });
    expect(
      audit.filter((e) => e.route === "/sign-credential-root" && e.outcome === "signed"),
    ).toHaveLength(1);
  });

  it("exports the merged issuance; ERC-8262's builder reproduces the published root", async () => {
    const state = holdersState();
    expect(state.holders.map((holder) => holder.submitter)).toEqual([HOLDER]);
    const exported = join(stateDir, "issuer/issuance.json");
    const issuance = JSON.parse(readFileSync(exported, "utf8")) as {
      credentials: { submitter: string }[];
    };
    expect(issuance.credentials.map((entry) => entry.submitter)).toEqual([OPERATOR_HOLDER, HOLDER]);
    const publication = state.lastPublication;
    expect(publication).not.toBeNull();
    const tree = await runErc8262CredentialTree(exported, BigInt(publication?.epoch ?? "0"));
    expect(tree.root).toBe(publication?.root);
  });

  it("binds the public origin, not the listen address", async () => {
    expect(await post(await signedRequest(HOLDER_INDEX, { issuer: listenOrigin() }))).toMatchObject(
      { status: 403, error: "request is for another issuer" },
    );
  });

  it("refuses another deployment, a stale request and a foreign signature", async () => {
    expect(await post(await signedRequest(HOLDER_INDEX, { chainId: 11155111 }))).toMatchObject({
      status: 403,
      error: "request is for another deployment",
    });
    expect(
      await post(await signedRequest(HOLDER_INDEX, { issuedAt: (await chainNow()) - 301 })),
    ).toMatchObject({ status: 403, error: "request is stale or from the future" });
    const forged = JSON.parse(await signedRequest(RATE_HOLDER_INDEX)) as Record<string, unknown>;
    forged.holder = HOLDER;
    expect(await post(JSON.stringify(forged))).toMatchObject({
      status: 403,
      error: "signature does not match the holder",
    });
  });

  it("accepts each nonce once, also across a restart; holders survive the restart", async () => {
    const body = await signedRequest(HOLDER_INDEX);
    expect((await post(body)).status).toBe(200);
    expect(await post(body)).toMatchObject({ status: 409, error: "nonce already used" });

    await stopIssuer();
    await startIssuer();

    expect(await post(body)).toMatchObject({ status: 409, error: "nonce already used" });
    expect(holdersState().holders.map((holder) => holder.submitter)).toEqual([HOLDER]);
    // A renewal after the restart proves against the new root.
    await proveAndSubmit(await requestFor(HOLDER_INDEX));
    expect((await status()).state).toBe("valid");
  });

  it("rate-limits per holder", async () => {
    for (let n = 0; n < PER_HOLDER; n += 1) {
      const answer = await post(await signedRequest(RATE_HOLDER_INDEX), {
        [IP_HEADER]: "198.51.100.8",
      });
      expect(answer.status).toBe(200);
    }
    const refused = await post(await signedRequest(RATE_HOLDER_INDEX), {
      [IP_HEADER]: "198.51.100.8",
    });
    expect(refused).toMatchObject({ status: 429, error: "rate limited" });
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("refuses a request without the proxy's client address", async () => {
    const response = await fetch(new URL("credentials", issuerUrl()), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: await signedRequest(HOLDER_INDEX),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "missing client address" });
  });

  it("charges refused requests to the sender's small reject budget only", async () => {
    const spoofed = { [IP_HEADER]: SPOOFED_IP };
    for (let n = 0; n < REJECTS; n += 1) {
      expect((await post("not json", spoofed)).status).toBe(400);
    }
    expect(await post("not json", spoofed)).toMatchObject({ status: 429, error: "rate limited" });
    expect(await post(await signedRequest(HOLDER_INDEX), spoofed)).toMatchObject({
      status: 429,
    });
    // IPv6 is keyed on its /64: another address in it shares the budget.
    for (let n = 0; n < REJECTS; n += 1) {
      const unsigned = JSON.parse(await signedRequest(HOLDER_INDEX)) as Record<string, unknown>;
      unsigned.signature = "0x00";
      expect(
        (await post(JSON.stringify(unsigned), { [IP_HEADER]: "2001:db8:1:2::1" })).status,
      ).toBe(403);
    }
    expect((await post("{}", { [IP_HEADER]: "2001:db8:1:2:ffff::9" })).status).toBe(429);
    expect((await post("{}", { [IP_HEADER]: "2001:db8:1:3::1" })).status).toBe(400);
  });

  it("spends no global or per-client budget on junk from many addresses", async () => {
    for (let n = 1; n <= GLOBAL + 10; n += 1) {
      expect((await post("{}", { [IP_HEADER]: `10.9.0.${String(n)}` })).status).toBe(400);
    }
    // The global budget (30 publishes per window) is untouched by 40 refusals.
    expect((await post(await signedRequest(HOLDER_INDEX))).status).toBe(200);
  });

  it("caps new holders per client address per day; renewals are not capped", async () => {
    const ip = { [IP_HEADER]: "198.51.100.20" };
    expect((await post(await signedRequest(NEW_KEYS[0]), ip)).status).toBe(200);
    expect((await post(await signedRequest(NEW_KEYS[1]), ip)).status).toBe(200);
    expect(await post(await signedRequest(NEW_KEYS[2]), ip)).toMatchObject({
      status: 429,
      error: "rate limited",
    });
    expect((await post(await signedRequest(NEW_KEYS[0]), ip)).status).toBe(200);
  });

  it("reports a full tree on /healthz and /metrics, then reclaims unproven holders", async () => {
    // Operator holder, the proved holder, the rate-limit holder and two new holders.
    expect(holdersState().holders).toHaveLength(MAX_HOLDERS - 1);
    const ip = { [IP_HEADER]: "198.51.100.30" };
    expect(await post(await signedRequest(NEW_KEYS[2]), ip)).toMatchObject({
      status: 503,
      error: "issuer is full",
    });
    const full = await health();
    expect(full.status).toBe(503);
    expect(full.body).toMatchObject({ holders: MAX_HOLDERS, maxHolders: MAX_HOLDERS });
    expect((full.body.checks as Record<string, string>).capacity).toBe("full");
    const text = await metrics();
    expect(text).toContain("xochi_issuer_capacity_refusals_total 1\n");
    expect(text).toContain("xochi_issuer_capacity_full 1\n");

    // Past the grace period, holders that never proved give their slots back.
    await advance(GRACE + 60);
    expect((await post(await signedRequest(NEW_KEYS[2]), ip)).status).toBe(200);
    expect(holdersState().holders.map((holder) => holder.submitter)).toEqual([
      HOLDER,
      privateKeyToAddress(NEW_KEYS[2]),
    ]);
    const proved = JSON.parse(readFileSync(join(stateDir, "issuer/holders.json"), "utf8")) as {
      holders: { submitter: string; provedAt: number | null }[];
    };
    expect(proved.holders[0]?.provedAt).toBeGreaterThan(0);
    expect((await health()).status).toBe(200);
    expect(await metrics()).toContain(
      'xochi_issuer_holders_reclaimed_total{reason="unproven"} 3\n',
    );
  });

  /**
   * Publish one fresh root through a proxy in front of anvil that misbehaves on
   * the first eth_sendRawTransaction, as a real network or RPC gateway can.
   */
  async function publishThroughFaultyRpc(
    fault: "lost-answer" | "gateway-retry",
  ): Promise<{ tx: Hex; root: Hex; sends: number; found: Hex | null }> {
    let sends = 0;
    const forward = async (body: string) => {
      const upstream = await fetch(local.rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      return { status: upstream.status, text: await upstream.text() };
    };
    const proxy = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const faulty = body.includes('"eth_sendRawTransaction"') && (sends += 1) === 1;
        const answer = async () => {
          const first = await forward(body);
          if (!faulty) return first;
          // lost-answer: anvil mined it, the client sees a 503.
          if (fault === "lost-answer") return { status: 503, text: "upstream lost" };
          // gateway-retry: the gateway sends the same bytes again and reports
          // anvil's answer to the duplicate (a nonce error).
          return forward(body);
        };
        answer().then(
          ({ status, text }) => {
            res.writeHead(status, { "Content-Type": "application/json" }).end(text);
          },
          (error: unknown) => {
            res.writeHead(502).end(String(error));
          },
        );
      });
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve()));
    const proxyUrl = `http://127.0.0.1:${String((proxy.address() as AddressInfo).port)}`;
    try {
      const chain = publicClient.chain as Chain;
      const flakyPublic = createPublicClient({ chain, transport: http(proxyUrl) });
      const flakyWallet = createWalletClient({
        chain,
        transport: http(proxyUrl),
        account: privateKeyToAccount(ANVIL_KEYS[PUBLISHER_INDEX]),
      });
      const oracleAddress = settings.deployment.contracts.ERC8262Oracle;
      const finder = new RootPublisher({
        publicClient: flakyPublic as PublicClient,
        oracle: new ERC8262Oracle(oracleAddress, flakyPublic as PublicClient, flakyWallet, chain),
        oracleAddress,
        providerId: 1,
        logger: createLogger(Buffer.alloc(32), () => undefined),
        pollIntervalMs: 200,
        confirmTimeoutMs: 20_000,
      });
      const tree = await buildEpochTree(
        api,
        {
          providerId: 1,
          credentials: [
            {
              submitter: getAddress(OPERATOR_HOLDER),
              credentialType: 1,
              credentialAttribute: "1",
              expiryTimestamp: 4_102_444_800,
            },
          ],
        },
        BigInt(Date.now()) * 1_000n + BigInt(fault.length),
      );
      const now = BigInt(await chainNow());
      const publication = {
        root: tree.root,
        cid: tree.cid,
        notBefore: now - 60n,
        notAfter: now + 1_800n,
      };
      const signature = await new SigningDaemonClient(daemonUrl, ROOT_KEY).signCredentialRoot(
        { ...publication, chainId: CHAIN_ID, oracle: oracleAddress, providerId: 1 },
        credentialSigner,
      );
      const tx = await finder.publish({ ...publication, signature });
      return { tx, root: tree.root, sends, found: await finder.findPublication(tree.root) };
    } finally {
      await new Promise<void>((resolve, reject) =>
        proxy.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }

  it.each(["lost-answer", "gateway-retry"] as const)(
    "confirms a publish on chain when the send fails uncertainly (%s)",
    async (fault) => {
      const { tx, root, sends, found } = await publishThroughFaultyRpc(fault);
      // One send only: the root was found on chain, so nothing was re-sent.
      expect(sends).toBe(1);
      expect((await publicClient.getTransactionReceipt({ hash: tx })).status).toBe("success");
      expect(found).toBe(tx);
      expect(
        await publicClient.readContract({
          address: settings.deployment.contracts.ERC8262Oracle,
          abi: ORACLE_ABI,
          functionName: "isValidCredentialRoot",
          args: [root],
        }),
      ).toBe(true);
    },
  );

  it("answers CORS only for the configured origins", async () => {
    const allowed = await fetch(new URL("credentials", issuerUrl()), {
      method: "OPTIONS",
      headers: { Origin: "https://widget.example" },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://widget.example");
    expect(
      await post(await signedRequest(HOLDER_INDEX), { Origin: "https://evil.example" }),
    ).toMatchObject({ status: 403, error: "origin not allowed" });
  });

  it("feeds the refresh timer: ERC-8262 tree + daemon + PublishCredentialRoot.s.sol", async () => {
    const epoch = BigInt(await chainNow());
    const tree = await runErc8262CredentialTree(join(stateDir, "issuer/issuance.json"), epoch);
    const now = BigInt(await chainNow());
    const publication = {
      chainId: CHAIN_ID,
      oracle: settings.deployment.contracts.ERC8262Oracle,
      providerId: 1,
      root: tree.root as Hex,
      cid: tree.cid,
      notBefore: now - 60n,
      notAfter: now + 1_800n,
    };
    const signature = await new SigningDaemonClient(daemonUrl, ROOT_KEY).signCredentialRoot(
      publication,
      credentialSigner,
    );
    await local.publishCredentialRoot({ ...publication, signature });

    const entry = tree.credentials.find((candidate) => getAddress(candidate.submitter) === HOLDER);
    expect(entry).toBeDefined();
    if (entry === undefined) return;
    await proveAndSubmit({
      providerId: 1n,
      submitter: HOLDER,
      credentialType: entry.credentialType,
      credentialAttribute: BigInt(entry.credentialAttribute),
      expiryTimestamp: BigInt(entry.expiryTimestamp),
      credentialRoot: tree.root as Hex,
      merkleIndex: BigInt(entry.index),
      merklePath: entry.merklePath as Hex[],
    });
    expect((await status()).state).toBe("valid");
  });

  it("refuses to start on a non-loopback bind without the client-address header", async () => {
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      ...issuerEnv,
      ISSUER_HTTP_HOST: "0.0.0.0",
      ISSUER_TRUST_PROXY: "0",
    };
    delete env.ISSUER_CLIENT_IP_HEADER;
    const outcome = await runCommand(
      process.execPath,
      ["--experimental-strip-types", "packages/issuer/src/main.ts"],
      { cwd: REPO_ROOT, env },
    ).then(
      () => ({ code: 0, stderr: "" }),
      (error: unknown) => error as { code: number; stderr: string },
    );
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(/ISSUER_CLIENT_IP_HEADER is required/);
  });

  it("logs no holder address or client IP", () => {
    const logs = [...outputs, issuer.output()].join("\n").toLowerCase();
    expect(logs).toContain('"event":"credential_issued"');
    for (const index of [HOLDER_INDEX, RATE_HOLDER_INDEX]) {
      const address = privateKeyToAddress(ANVIL_KEYS[index]).toLowerCase();
      expect(logs).not.toContain(address.slice(2));
    }
    for (const ip of [SPOOFED_IP, HOLDER_IP, "2001:db8:1:2"]) expect(logs).not.toContain(ip);
    expect(logs).not.toContain("merkleindex");
  });
});
