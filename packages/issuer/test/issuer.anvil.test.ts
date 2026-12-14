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
 * survive), rate limits, CORS, every refusal code read and worded by the
 * widget's own parser and copy, and the refresh timer's path: ERC-8262's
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

import { Barretenberg } from "@aztec-foundation/bb.js";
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
  CredentialIssuerRefusedError,
  proveCredential,
  readCredentialStatus,
  requestCredential,
  submitCredential,
} from "../../widget/src/credential/flow.ts";
import {
  TEST_CREDENTIAL_ATTRIBUTE,
  CREDENTIAL_REFUSAL_CODES,
  WORLD_ID_REFUSAL_CODES,
  credentialRequestMessage,
  credentialRequestTypedData,
  isTestCredential,
  newCredentialRequestNonce,
  readCredentialRefusal,
  type CredentialRefusalCode,
  type UnsignedCredentialRequest,
} from "../../widget/src/credential/request.ts";
import {
  credentialRefusalNotice,
  type CredentialRefusalNotice,
} from "../../widget/src/credential/summary.ts";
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
    form: "eip712" | "legacy" = "eip712",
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
    if (form === "legacy") {
      const signature = await wallet.signMessage({ message: credentialRequestMessage(unsigned) });
      return JSON.stringify({ ...unsigned, signature });
    }
    const signature = await wallet.signTypedData(credentialRequestTypedData(unsigned));
    return JSON.stringify({ ...unsigned, signature, format: "eip712" });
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

  /** Every refusal code this suite has seen from the issuer (all of them, by the end). */
  const seenCodes = new Set<CredentialRefusalCode>();
  /** Strings no refusal may carry: client addresses and holder addresses. */
  const secrets = () => [
    HOLDER_IP,
    SPOOFED_IP,
    "198.51.100",
    "2001:db8",
    ...[...ANVIL_KEYS, ...NEW_KEYS].map((key) => privateKeyToAddress(key).slice(2).toLowerCase()),
  ];

  /**
   * Check one answer against the version-1 refusal contract, then read it with
   * the widget's own parser and copy (`readCredentialRefusal`,
   * `credentialRefusalNotice`), as the credential panel does.
   */
  function expectRefusal(
    answer: { status: number; headers: Headers; body: unknown },
    status: number,
    code: CredentialRefusalCode,
  ): CredentialRefusalNotice {
    expect({ status: answer.status, code: (answer.body as { code?: string }).code }).toEqual({
      status,
      code,
    });
    const body = answer.body as Record<string, unknown>;
    const header = answer.headers.get("retry-after");
    const timed = status === 429 || code === "ISSUER_BUSY";
    expect(Object.keys(body).sort()).toEqual(
      timed
        ? ["code", "error", "message", "retryAfterSeconds", "version"]
        : ["code", "error", "message", "version"],
    );
    expect(body.version).toBe(1);
    expect(body.error).toBe(body.message);
    if (timed) {
      expect(Number(header)).toBeGreaterThan(0);
      expect(body.retryAfterSeconds).toBe(Number(header));
    } else {
      expect(header).toBeNull();
    }
    const text = JSON.stringify(body).toLowerCase();
    for (const secret of secrets()) expect(text).not.toContain(secret);

    const nowMs = Date.now();
    const refusal = readCredentialRefusal({ status, body, retryAfterHeader: header, nowMs });
    expect(refusal).toMatchObject({ status, code, rawCode: null });
    const notice = credentialRefusalNotice({
      refusal,
      retryAtMs:
        refusal.retryAfterSeconds === null ? null : nowMs + refusal.retryAfterSeconds * 1_000,
      nowMs,
      network: "Base Sepolia",
      formatTime: (seconds) => new Date(seconds * 1_000).toISOString(),
    });
    expect(notice.detail).toMatch(new RegExp(`^[A-Z][a-z ]+ · ${code} · HTTP ${String(status)}$`));
    seenCodes.add(code);
    return notice;
  }

  /** `requestCredential` (the widget flow) for `index`, expected to be refused with `code`. */
  async function expectFlowRefused(
    index: number | Hex,
    ip: string,
    code: CredentialRefusalCode,
  ): Promise<CredentialIssuerRefusedError> {
    const wallet = walletFor(index);
    const error = await requestCredential({
      issuerUrl: issuerUrl(),
      deployment: settings.deployment,
      holder: wallet.account.address,
      now: await chainNow(),
      sign: (typed) => wallet.signTypedData(typed),
      fetchImpl: (input, init) =>
        fetch(input, {
          ...init,
          headers: { ...(init?.headers as Record<string, string>), [IP_HEADER]: ip },
        }),
    }).then(
      () => {
        throw new Error(`expected ${code}, the issuer issued`);
      },
      (refused: unknown) => refused,
    );
    expect(error).toBeInstanceOf(CredentialIssuerRefusedError);
    const refused = error as CredentialIssuerRefusedError;
    expect(refused.refusal.code).toBe(code);
    seenCodes.add(code);
    return refused;
  }

  async function requestFor(index: number): Promise<IssuedCredential> {
    const wallet = walletFor(index);
    return requestCredential({
      issuerUrl: issuerUrl(),
      deployment: settings.deployment,
      holder: wallet.account.address,
      now: await chainNow(),
      sign: (typed) => wallet.signTypedData(typed),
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
      onSent: (hash) => console.log(`[issuer e2e] 0x04 sent ${hash}`),
    });
  }

  /** Start the issuer; `change` overrides env for this run, `anyHealth` accepts a 503 /healthz. */
  async function startIssuer(
    change: Record<string, string> = {},
    anyHealth = false,
  ): Promise<void> {
    issuer = await startNodeService({
      name: "issuer",
      entry: "packages/issuer/src/main.ts",
      cwd: REPO_ROOT,
      env: { ...issuerEnv, ...change },
      healthUrl: `${listenOrigin()}/healthz`,
      ...(anyHealth ? { ready: (code: number) => code === 200 || code === 503 } : {}),
    });
  }

  /** Restart the issuer with `change` (rate windows start afresh). */
  async function restartIssuer(change: Record<string, string> = {}, anyHealth = false) {
    await stopIssuer();
    await startIssuer(change, anyHealth);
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
    // A config provider is pinned by the deployment file, as before: no
    // Oracle-pinned provider check (that is for providers outside the config).
    expect(body.checks as Record<string, string>).not.toHaveProperty("oracleProvider");
    expect(issuer.output()).toMatch(/"event":"started".*"providerSource":"deployment"/);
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
    const answer = await post(await signedRequest(HOLDER_INDEX, { issuer: listenOrigin() }));
    expect(answer.error).toBe("request is for another issuer");
    expectRefusal(answer, 403, "WRONG_ISSUER");
  });

  it("refuses another deployment, a stale request and a foreign signature", async () => {
    expect(
      expectRefusal(
        await post(await signedRequest(HOLDER_INDEX, { chainId: 11155111 })),
        403,
        "WRONG_DEPLOYMENT",
      ).message,
    ).toBe("The credential service does not serve Base Sepolia.");
    expectRefusal(
      await post(await signedRequest(HOLDER_INDEX, { issuedAt: (await chainNow()) - 301 })),
      403,
      "REQUEST_EXPIRED",
    );
    const forged = JSON.parse(await signedRequest(RATE_HOLDER_INDEX)) as Record<string, unknown>;
    forged.holder = HOLDER;
    expectRefusal(await post(JSON.stringify(forged)), 403, "BAD_SIGNATURE");
    // A typed signature read as the legacy text, and one under another chain's domain.
    const unmarked = JSON.parse(await signedRequest(RATE_HOLDER_INDEX)) as Record<string, unknown>;
    delete unmarked.format;
    const otherIp = { [IP_HEADER]: "198.51.100.10" };
    expectRefusal(await post(JSON.stringify(unmarked), otherIp), 403, "BAD_SIGNATURE");
    const wallet = walletFor(RATE_HOLDER_INDEX);
    const moved = JSON.parse(await signedRequest(RATE_HOLDER_INDEX)) as Record<string, unknown>;
    moved.signature = await wallet.signTypedData(
      credentialRequestTypedData({
        ...(moved as unknown as UnsignedCredentialRequest),
        chainId: 11155111,
      }),
    );
    expectRefusal(await post(JSON.stringify(moved), otherIp), 403, "BAD_SIGNATURE");
    // Through the widget flow: a wallet that signs as someone else (its own
    // address, so the holder's reject budget stays for the tests below).
    const stranger = walletFor(RATE_HOLDER_INDEX);
    const refused = await requestCredential({
      issuerUrl: issuerUrl(),
      deployment: settings.deployment,
      holder: HOLDER,
      now: await chainNow(),
      sign: (typed) => stranger.signTypedData(typed),
      fetchImpl: (input, init) =>
        fetch(input, {
          ...init,
          headers: { ...(init?.headers as Record<string, string>), [IP_HEADER]: "198.51.100.9" },
        }),
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CredentialIssuerRefusedError);
    expect((refused as CredentialIssuerRefusedError).refusal.code).toBe("BAD_SIGNATURE");
    expect((refused as CredentialIssuerRefusedError).retryAtMs).toBeNull();
  });

  it("accepts each nonce once, also across a restart; holders survive the restart", async () => {
    const body = await signedRequest(HOLDER_INDEX);
    expect((await post(body)).status).toBe(200);
    expectRefusal(await post(body), 409, "NONCE_REPLAYED");

    await stopIssuer();
    await startIssuer();

    expectRefusal(await post(body), 409, "NONCE_REPLAYED");
    expect(holdersState().holders.map((holder) => holder.submitter)).toEqual([HOLDER]);
    // A renewal after the restart proves against the new root.
    await proveAndSubmit(await requestFor(HOLDER_INDEX));
    expect((await status()).state).toBe("valid");
  });

  it("accepts the legacy EIP-191 request for one release", async () => {
    expect((await post(await signedRequest(HOLDER_INDEX, {}, "legacy"))).status).toBe(200);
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
    expect(refused.error).toBe("rate limited");
    expect(expectRefusal(refused, 429, "RATE_LIMITED_HOLDER").message).toMatch(
      /^Too many requests for this wallet; try again after /,
    );
    // The widget flow carries the retry time, so the panel can hold the button until then.
    const flow = await expectFlowRefused(RATE_HOLDER_INDEX, "198.51.100.8", "RATE_LIMITED_HOLDER");
    expect(flow.retryAtMs).toBeGreaterThan(Date.now());
  });

  it("refuses a request without the proxy's client address", async () => {
    const response = await fetch(new URL("credentials", issuerUrl()), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: await signedRequest(HOLDER_INDEX),
    });
    expectRefusal(
      { status: response.status, headers: response.headers, body: await response.json() },
      400,
      "CLIENT_ADDRESS_MISSING",
    );
  });

  it("charges refused requests to the sender's small reject budget only", async () => {
    const spoofed = { [IP_HEADER]: SPOOFED_IP };
    for (let n = 0; n < REJECTS; n += 1) {
      expectRefusal(await post("not json", spoofed), 400, "MALFORMED");
    }
    expect(
      expectRefusal(await post("not json", spoofed), 429, "RATE_LIMITED_REJECTS").message,
    ).toMatch(/^Too many failed requests from your network; try again /);
    // Cross-origin, the browser lets the widget read Retry-After only because it is exposed.
    const crossOrigin = await post("not json", { ...spoofed, Origin: "https://widget.example" });
    expectRefusal(crossOrigin, 429, "RATE_LIMITED_REJECTS");
    expect(crossOrigin.headers.get("access-control-allow-origin")).toBe("https://widget.example");
    expect(crossOrigin.headers.get("access-control-expose-headers")).toBe("Retry-After");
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
    const refused = await post(await signedRequest(NEW_KEYS[2]), ip);
    expect(refused.error).toBe("rate limited");
    const notice = expectRefusal(refused, 429, "RATE_LIMITED_IP_DAILY_NEW_HOLDER");
    expect(notice.message).toMatch(
      /^Too many new credentials from your network today; try again after \d{4}-/,
    );
    // The window is a day: the retry time is hours away, not the hourly window's.
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(3_600);
    expect((await post(await signedRequest(NEW_KEYS[0]), ip)).status).toBe(200);
  });

  it("reports a full tree on /healthz and /metrics, then reclaims unproven holders", async () => {
    // Operator holder, the proved holder, the rate-limit holder and two new holders.
    expect(holdersState().holders).toHaveLength(MAX_HOLDERS - 1);
    const ip = { [IP_HEADER]: "198.51.100.30" };
    const refused = await post(await signedRequest(NEW_KEYS[2]), ip);
    expect(refused.error).toBe("issuer is full");
    expectRefusal(refused, 503, "ISSUER_FULL");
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
        chainId: settings.deployment.chainId,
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
    expect(allowed.headers.get("access-control-expose-headers")).toBe("Retry-After");
    expectRefusal(
      await post(await signedRequest(HOLDER_INDEX), { Origin: "https://evil.example" }),
      403,
      "ORIGIN_NOT_ALLOWED",
    );
  });

  it("refuses an oversized body and an unknown path with a code", async () => {
    expectRefusal(
      await post(JSON.stringify({ pad: "x".repeat(17 * 1024) }), {
        [IP_HEADER]: "198.51.100.50",
      }),
      413,
      "MALFORMED",
    );
    const missing = await fetch(new URL("nope", issuerUrl()), {
      method: "POST",
      headers: { Origin: "https://widget.example" },
    });
    expectRefusal(
      { status: missing.status, headers: missing.headers, body: await missing.json() },
      404,
      "NOT_FOUND",
    );
    // An allowed origin can read the code of a 404 too.
    expect(missing.headers.get("access-control-allow-origin")).toBe("https://widget.example");
  });

  it("rate-limits per client address, with the widget holding the retry time", async () => {
    await restartIssuer({ ISSUER_RATE_LIMIT_PER_IP: "1" });
    const ip = "198.51.100.60";
    expect((await post(await signedRequest(HOLDER_INDEX), { [IP_HEADER]: ip })).status).toBe(200);
    expectRefusal(
      await post(await signedRequest(RATE_HOLDER_INDEX), { [IP_HEADER]: ip }),
      429,
      "RATE_LIMITED_IP",
    );
    const flow = await expectFlowRefused(RATE_HOLDER_INDEX, ip, "RATE_LIMITED_IP");
    expect(flow.retryAtMs).toBeGreaterThan(Date.now() + 60_000);
  });

  it("rate-limits globally", async () => {
    await restartIssuer({ ISSUER_RATE_LIMIT_GLOBAL: "1" });
    expect(
      (await post(await signedRequest(HOLDER_INDEX), { [IP_HEADER]: "198.51.100.61" })).status,
    ).toBe(200);
    expect(
      expectRefusal(
        await post(await signedRequest(HOLDER_INDEX), { [IP_HEADER]: "198.51.100.62" }),
        429,
        "RATE_LIMITED_GLOBAL",
      ).message,
    ).toMatch(/^The credential service is at capacity; try again after /);
  });

  it("answers ISSUER_BUSY with a short Retry-After when the queue is full", async () => {
    await restartIssuer({ ISSUER_MAX_PENDING: "1" });
    // Three verified requests at once: one is issuing (seconds) while the others arrive.
    const answers = await Promise.all(
      [70, 71, 72].map(async (n) =>
        post(await signedRequest(HOLDER_INDEX), { [IP_HEADER]: `198.51.100.${String(n)}` }),
      ),
    );
    const busy = answers.filter((answer) => answer.status !== 200);
    expect(busy.length).toBeGreaterThan(0);
    expect(busy.length).toBeLessThan(answers.length);
    for (const answer of busy) {
      expect(answer.headers.get("retry-after")).toBe("5");
      expect(expectRefusal(answer, 503, "ISSUER_BUSY").message).toBe(
        "The credential service is busy; try again in a few seconds.",
      );
    }
  });

  it("answers UNAVAILABLE when the daemon's key is not the provider's Oracle signer", async () => {
    // Provider 2's signer is another key; the daemon holds provider 1's.
    writeFileSync(
      join(scratch, "no-issuance.json"),
      JSON.stringify({ providerId: 2, credentials: [] }),
    );
    await restartIssuer(
      {
        ISSUER_PROVIDER_ID: "2",
        ISSUER_STATE_DIR: join(scratch, "state-provider-2"),
        ISSUER_BASE_ISSUANCE_FILE: join(scratch, "no-issuance.json"),
      },
      true,
    );
    expectRefusal(
      await post(await signedRequest(HOLDER_INDEX), { [IP_HEADER]: "198.51.100.80" }),
      503,
      "UNAVAILABLE",
    );
  });

  it("re-checks freshness after the queue: a request that aged while waiting is REQUEST_EXPIRED", async () => {
    // A gate in front of the daemon holds the first request's signature, so the
    // second waits in the queue while chain time moves on.
    let open = true;
    const held: (() => void)[] = [];
    const gate = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const forward = () => {
          const headers = Object.fromEntries(
            Object.entries(req.headers).filter(
              (entry): entry is [string, string] =>
                typeof entry[1] === "string" &&
                entry[0] !== "host" &&
                entry[0] !== "content-length",
            ),
          );
          fetch(`${daemonUrl}${req.url ?? ""}`, {
            method: req.method,
            headers,
            body: req.method === "GET" ? undefined : Buffer.concat(chunks),
          })
            .then(async (upstream) => {
              res
                .writeHead(upstream.status, { "Content-Type": "application/json" })
                .end(await upstream.text());
            })
            .catch((error: unknown) => res.writeHead(502).end(String(error)));
        };
        if (!open && req.url === "/sign-credential-root") held.push(forward);
        else forward();
      });
    });
    await new Promise<void>((resolve) => gate.listen(0, "127.0.0.1", () => resolve()));
    const gateUrl = `http://127.0.0.1:${String((gate.address() as AddressInfo).port)}`;
    const settle = () => new Promise((done) => setTimeout(done, 1_500));
    try {
      await restartIssuer({ ISSUER_SIGNER_DAEMON_URL: gateUrl });
      open = false;
      const first = post(await signedRequest(HOLDER_INDEX), { [IP_HEADER]: "198.51.100.90" });
      await settle();
      expect(held).toHaveLength(1);
      // Fresh by 10 s when verified; it then waits behind the first.
      const aging = post(
        await signedRequest(RATE_HOLDER_INDEX, { issuedAt: (await chainNow()) - 290 }),
        { [IP_HEADER]: "198.51.100.91" },
      );
      await settle();
      // Chain time moves on 30 s; a later request shows the issuer the new time.
      await advance(30);
      const later = post(await signedRequest(HOLDER_INDEX), { [IP_HEADER]: "198.51.100.92" });
      await settle();
      open = true;
      for (const release of held.splice(0)) release();
      expect((await first).status).toBe(200);
      const expired = await aging;
      expect(expired.error).toBe("request is stale or from the future");
      expectRefusal(expired, 403, "REQUEST_EXPIRED");
      expect((await later).status).toBe(200);
    } finally {
      open = true;
      for (const release of held.splice(0)) release();
      await new Promise<void>((resolve, reject) =>
        gate.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("answers INTERNAL when issuing fails or anything else does, with CORS", async () => {
    await restartIssuer(
      { ISSUER_SIGNER_DAEMON_URL: `http://127.0.0.1:${String(await freePort())}` },
      true,
    );
    // Issuing fails (daemon unreachable): "issuing failed".
    expectRefusal(
      await post(await signedRequest(HOLDER_INDEX), { [IP_HEADER]: "198.51.100.81" }),
      500,
      "INTERNAL",
    );
    // An unexpected failure outside issuing (RPC unreachable while verifying)
    // reaches the catch-all: still INTERNAL, and readable cross-origin.
    await restartIssuer({ ISSUER_RPC_URL: `http://127.0.0.1:${String(await freePort())}` }, true);
    const failed = await post(await signedRequest(HOLDER_INDEX), {
      [IP_HEADER]: "198.51.100.82",
      Origin: "https://widget.example",
    });
    expect(failed.error).toBe("internal error");
    expectRefusal(failed, 500, "INTERNAL");
    expect(failed.headers.get("access-control-allow-origin")).toBe("https://widget.example");
    expect(await metrics()).toContain('xochi_issuer_requests_total{status="500"} 1\n');
    await restartIssuer();
  });

  it("has produced every refusal code, each read by the widget", () => {
    // PROVIDER_UNAVAILABLE is 0x09's alone (multi.anvil.test.ts produces it), and
    // the WORLD_ID_* codes the World ID instance's (world.anvil.test.ts).
    const elsewhere = new Set<string>(["PROVIDER_UNAVAILABLE", ...WORLD_ID_REFUSAL_CODES]);
    expect([...seenCodes].sort()).toEqual(
      CREDENTIAL_REFUSAL_CODES.filter((code) => !elsewhere.has(code)).sort(),
    );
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
