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
import type { IssuedCredential } from "@xochi/sdk";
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
  proveCredential,
  readCredentialStatus,
  requestCredential,
  submitCredential,
} from "../../widget/src/credential/flow.ts";
import {
  credentialRequestMessage,
  newCredentialRequestNonce,
  type UnsignedCredentialRequest,
} from "../../widget/src/credential/request.ts";
import {
  parseCredentialProofSettings,
  type CredentialProofConfig,
} from "../../widget/src/credential/settings.ts";
import { SigningDaemonClient } from "../src/daemon-client.ts";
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
const SPOOFED_IP = "203.0.113.9";
const PER_IP = 40;
const PER_HOLDER = 2;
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

  const walletFor = (index: number) =>
    createWalletClient({
      chain: publicClient.chain,
      transport: http(local.rpcUrl),
      account: privateKeyToAccount(ANVIL_KEYS[index]),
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
    index: number,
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
      headers: { "Content-Type": "application/json", ...headers },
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
    });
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
      ISSUER_CLIENT_IP_HEADER: "x-test-client-ip",
      ISSUER_RATE_LIMIT_PER_IP: String(PER_IP),
      ISSUER_RATE_LIMIT_PER_HOLDER: String(PER_HOLDER),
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

  it("issues through the widget flow; the holder proves and lands a 0x04 attestation", async () => {
    expect(await status()).toEqual({ state: "none" });
    const credential = await requestFor(HOLDER_INDEX);
    expect(credential.submitter).toBe(HOLDER);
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
      expect((await post(await signedRequest(RATE_HOLDER_INDEX))).status).toBe(200);
    }
    const refused = await post(await signedRequest(RATE_HOLDER_INDEX));
    expect(refused).toMatchObject({ status: 429, error: "rate limited" });
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("rate-limits per client IP before reading the body", async () => {
    const headers = { "x-test-client-ip": SPOOFED_IP };
    for (let n = 0; n < PER_IP; n += 1) {
      expect((await post("not json", headers)).status).toBe(400);
    }
    expect(await post(await signedRequest(HOLDER_INDEX), headers)).toMatchObject({
      status: 429,
      error: "rate limited",
    });
  });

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

  it("logs no holder address or client IP", () => {
    const logs = [...outputs, issuer.output()].join("\n").toLowerCase();
    expect(logs).toContain('"event":"credential_issued"');
    for (const index of [HOLDER_INDEX, RATE_HOLDER_INDEX]) {
      const address = privateKeyToAddress(ANVIL_KEYS[index]).toLowerCase();
      expect(logs).not.toContain(address.slice(2));
    }
    expect(logs).not.toContain(SPOOFED_IP);
  });
});
