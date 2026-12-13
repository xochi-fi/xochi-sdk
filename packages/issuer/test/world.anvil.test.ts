/**
 * The World ID instance end to end, no mocks: ERC-8262 deployed by its own
 * scripts on anvil (84532), the credential signer a SoftHSM key behind the
 * reference daemon, this service as its own process with every
 * `ISSUER_WORLD_ID_*` variable set, and World played by a local fake over
 * HTTP (`world-fake.ts`), whose checks use World's own IDKit code.
 *
 * The holder runs the staging widget's flow by hand: `POST
 * /world-id/rp-context`, World App (`orbLegacy({ signal: wallet })`), the
 * wallet-signed `POST /world-id/credentials`, then the widget's own 0x04
 * prove and submit. Then: a proof for another wallet or environment is
 * refused before World is asked, one human cannot take a second wallet, a
 * World ID holder renews (both paths) while other wallets cannot use the
 * plain path, a World outage is retryable with the same proof, a bad RP
 * signature and a context this issuer never signed are refused, a crash's
 * reservations are resolved at restart, and no log or state file names a
 * nullifier next to a wallet.
 *
 * The instance runs as provider 4, as on staging: registered on the Oracle
 * (`setProviderPublisher`, `setCredentialSigner`) but outside the config's
 * providers 1 to 3, so absent from the deployment file the issuer is given.
 * Its publisher and signer are pinned from the Oracle: startup refuses a
 * zero, wrong-publisher or wrong-signer registration, and the provider check
 * timer stops issuing while the Oracle disagrees.
 *
 * Needs anvil, forge, cast, softhsm2-util, pkcs11-tool and an ERC-8262
 * checkout (ERC_8262_PATH or beside the repo). Skips locally without them;
 * fails in CI.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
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
import type { IssuedCredential } from "@xochi/sdk";
import { ORACLE_ABI } from "@xochi/sdk/abis";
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
  ANVIL_ADDRESSES,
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
  CredentialIssuerRefusedError,
} from "../../widget/src/credential/flow.ts";
import {
  IssuedCredentialResponseSchema,
  newCredentialRequestNonce,
  readCredentialRefusal,
} from "../../widget/src/credential/request.ts";
import {
  parseCredentialProofSettings,
  type CredentialProofConfig,
} from "../../widget/src/credential/settings.ts";
import { worldIdRefusalKind } from "../../widget/src/credential/worldIdRefusal.ts";
import { SigningDaemonClient } from "../src/daemon-client.ts";
import { NullifierStore, parseNullifier } from "../src/world-id/nullifiers.ts";
import {
  WORLD_ORB_CREDENTIAL_ATTRIBUTE,
  worldIdCredentialRequestMessage,
  type RpContextResponse,
} from "../src/world-id/request.ts";
import { RpNonceBook, RpSigner } from "../src/world-id/rp.ts";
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
import { FakeWorld, type FakeIdkitResult } from "./world-fake.ts";

const runCommand = promisify(execFile);

async function hasTool(name: string, args: string[]): Promise<boolean> {
  try {
    await runCommand(name, args);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

const CHAIN_ID = 84532;
/** Config providers 1 to 3 publish from anvil accounts 4 to 6 (Bootstrap registers them). */
const PUBLISHER_INDEX = 4;
/** World ID's provider: on the Oracle, outside the deployment config. */
const WORLD_PROVIDER_ID = 4;
/** Provider 4's publisher, a key of its own (Bootstrap refuses keys shared across providers). */
const WORLD_PUBLISHER_KEY = `0x${"4d".repeat(32)}` as Hex;
const WORLD_PUBLISHER = privateKeyToAddress(WORLD_PUBLISHER_KEY);
const ROOT_KEY = "world-test-credential-root-key";
const SIGNALS_KEY = "world-test-signals-key";
const PUBLISHER_PASSWORD = "world-test-publisher-password";
const RP_SIGNING_KEY = `0x${"5a".repeat(32)}` as Hex;
const WRONG_RP_SIGNING_KEY = `0x${"6b".repeat(32)}` as Hex;
const APP_ID = "app_staging_xochi";
const RP_ID = "rp_0123456789abcdef";
const ACTION = "xochi-personhood-84532";
const OTHER_PROVIDER_KEYS = [0x41, 0x42, 0x43].map((seed) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : i)),
);
/** Holder wallets: anvil accounts 7, 8, 9 and fresh test keys. */
const WALLETS = {
  alice: ANVIL_KEYS[7] as Hex,
  aliceSecond: ANVIL_KEYS[8] as Hex,
  bob: ANVIL_KEYS[9] as Hex,
  plain: `0x${"71".repeat(32)}` as Hex,
  carol: `0x${"72".repeat(32)}` as Hex,
  dave: `0x${"73".repeat(32)}` as Hex,
  gina: `0x${"74".repeat(32)}` as Hex,
  hank: `0x${"75".repeat(32)}` as Hex,
  hankSecond: `0x${"76".repeat(32)}` as Hex,
  ivy: `0x${"77".repeat(32)}` as Hex,
  jack: `0x${"78".repeat(32)}` as Hex,
  kate: `0x${"79".repeat(32)}` as Hex,
  kateSecond: `0x${"7a".repeat(32)}` as Hex,
  lena: `0x${"7b".repeat(32)}` as Hex,
  mia: `0x${"7c".repeat(32)}` as Hex,
  miaSecond: `0x${"7d".repeat(32)}` as Hex,
  ned: `0x${"7e".repeat(32)}` as Hex,
  olga: `0x${"7f".repeat(32)}` as Hex,
  pia: `0x${"80".repeat(32)}` as Hex,
};

const available =
  hasDeployScripts() &&
  SOFTHSM_MODULE !== undefined &&
  (await hasTool("softhsm2-util", ["--version"])) &&
  (await hasTool("pkcs11-tool", ["--help"])) &&
  (await hasTool("cast", ["--version"]));
if (!available && process.env.CI) {
  throw new Error("ERC-8262 scripts, SoftHSM, OpenSC or foundry missing; CI must run this suite");
}

interface Answer {
  status: number;
  headers: Headers;
  body: Record<string, unknown>;
}

describe.skipIf(!available)("World ID issuer instance on a local ERC-8262 deployment", () => {
  let api: Barretenberg;
  let hsm: SoftHsm;
  let local: LocalErc8262;
  let scratch: string;
  let stateDir: string;
  let daemon: Service;
  /** Start provider 4's signing daemon (same port, token and ledger each time). */
  let startDaemon: () => Promise<Service>;
  let issuer: Service;
  let issuerEnv: Record<string, string>;
  let issuerPort: number;
  let publicClient: PublicClient;
  let settings: CredentialProofConfig;
  let daemonUrl: string;
  let credentialSigner: Hex;
  const world = new FakeWorld(APP_ID, "staging");
  const outputs: string[] = [];

  const issuerUrl = () => `http://localhost:${String(issuerPort)}/`;
  const listenOrigin = () => `http://127.0.0.1:${String(issuerPort)}`;
  const walletFor = (key: Hex) =>
    createWalletClient({
      chain: publicClient.chain,
      transport: http(local.rpcUrl),
      account: privateKeyToAccount(key),
    });
  const chainNow = async () =>
    Number((await getBlock(publicClient, { blockTag: "latest" })).timestamp);

  /** As the registrar (anvil account 1): set provider 4's publisher and credential signer. */
  async function registerWorldProvider(publisher: Hex, signer: Hex): Promise<void> {
    const registrar = walletFor(ANVIL_KEYS[1] as Hex);
    for (const [functionName, value] of [
      ["setProviderPublisher", publisher],
      ["setCredentialSigner", signer],
    ] as const) {
      await publicClient.waitForTransactionReceipt({
        hash: await registrar.writeContract({
          address: local.deployment.contracts.ERC8262Oracle,
          abi: ORACLE_ABI,
          functionName,
          args: [BigInt(WORLD_PROVIDER_ID), value],
          chain: publicClient.chain,
        }),
      });
    }
  }

  async function post(path: string, body: unknown): Promise<Answer> {
    const response = await fetch(new URL(path, issuerUrl()), {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://widget.example" },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      headers: response.headers,
      body: (await response.json()) as Record<string, unknown>,
    };
  }

  async function rpContext(action = ACTION): Promise<Answer> {
    return post("world-id/rp-context", { action });
  }

  /** World App's answer for `human`, made for `signal` (default: the posting wallet). */
  async function prove(
    human: string,
    signal: Hex,
    change: { environment?: string } = {},
  ): Promise<FakeIdkitResult> {
    const answer = await rpContext();
    expect(answer.status).toBe(200);
    const context = answer.body as unknown as RpContextResponse;
    expect(context).toMatchObject({ app_id: APP_ID, action: ACTION, environment: "staging" });
    return world.prove({
      action: ACTION,
      rpContext: context.rp_context,
      signal: privateKeyToAddress(signal),
      human,
      ...change,
    });
  }

  /** The wallet-signed `POST /world-id/credentials` carrying `result`. */
  async function submitWorld(wallet: Hex, result: FakeIdkitResult): Promise<Answer> {
    const client = walletFor(wallet);
    const unsigned = {
      issuer: new URL(issuerUrl()).origin,
      chainId: CHAIN_ID,
      oracle: settings.deployment.contracts.ERC8262Oracle,
      holder: client.account.address,
      nonce: newCredentialRequestNonce(),
      issuedAt: await chainNow(),
    };
    const signature = await client.signMessage({
      message: worldIdCredentialRequestMessage({
        ...unsigned,
        worldIdAction: result.action,
        worldIdNonce: result.nonce as Hex,
      }),
    });
    return post("world-id/credentials", { ...unsigned, signature, idkitResult: result });
  }

  function expectRefused(answer: Answer, status: number, code: string): void {
    expect({ status: answer.status, code: answer.body.code }).toEqual({ status, code });
    expect(answer.body).toMatchObject({ version: 1, error: answer.body.message });
    // The widget reads every code by name, the World ID ones included.
    const refusal = readCredentialRefusal({
      status,
      body: answer.body,
      retryAfterHeader: answer.headers.get("retry-after"),
      nowMs: Date.now(),
    });
    expect(refusal).toMatchObject({ code, rawCode: null });
  }

  async function startIssuer(
    change: Record<string, string> = {},
    anyHealth = false,
  ): Promise<void> {
    issuer = await startNodeService({
      name: "world-issuer",
      entry: "packages/issuer/src/main.ts",
      cwd: REPO_ROOT,
      env: { ...issuerEnv, ...change },
      healthUrl: `${listenOrigin()}/healthz`,
      ...(anyHealth ? { ready: (code: number) => code === 200 || code === 503 } : {}),
    });
  }

  /** Poll `check` until it holds (the recovery timer runs every second in these tests). */
  async function eventually(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await check()) return;
      await new Promise((done) => setTimeout(done, 250));
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  /** How many `event` lines the running issuer has logged. */
  const events = (event: string) => issuer.output().split(`"event":"${event}"`).length - 1;

  const nullifiersState = () =>
    JSON.parse(readFileSync(join(stateDir, "issuer/nullifiers.json"), "utf8")) as {
      pending: { holder: string; root?: string; notAfter?: number }[];
    };
  const worldHolders = () =>
    (
      JSON.parse(readFileSync(join(stateDir, "issuer/holders.json"), "utf8")) as {
        worldId: { holders: string[] };
      }
    ).worldId.holders;

  async function stopIssuer(): Promise<void> {
    await issuer.stop();
    outputs.push(issuer.output());
  }

  async function proveAndSubmit(wallet: Hex, credential: IssuedCredential): Promise<void> {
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
      walletClient: walletFor(wallet),
      onSent: () => undefined,
    });
  }

  beforeAll(async () => {
    api = await Barretenberg.new();
    scratch = mkdtempSync(join(tmpdir(), "issuer-world-"));
    hsm = await provisionSoftHsm(SOFTHSM_MODULE as string);
    process.env.SOFTHSM2_CONF = hsm.conf;
    const hsmSigner = await openPkcs11Signer({
      modulePath: hsm.modulePath,
      tokenLabel: hsm.tokenLabel,
      pin: hsm.pin,
      keyLabel: hsm.keyLabel,
      label: "world-e2e",
    });
    credentialSigner = getAddress(
      `0x${keccak256(
        `0x${Buffer.from(hsmSigner.publicKeyX).toString("hex")}${Buffer.from(hsmSigner.publicKeyY).toString("hex")}`,
      ).slice(-40)}`,
    );
    hsmSigner.destroy();
    const others = await Promise.all(
      OTHER_PROVIDER_KEYS.map(async (key, index) => {
        const signer = await loadLocalSigner(
          new RawPrivateKeyLoader(key, `provider-${String(index + 1)}`),
        );
        const hash = bytesToHex(
          await computeSignerPubkeyHash(api, signer.publicKeyX, signer.publicKeyY),
        );
        signer.destroy();
        return {
          id: index + 1,
          publisherIndex: PUBLISHER_INDEX + index,
          credentialSigner: privateKeyToAddress(bytesToHex(key)),
          signerPubkeyHash: hash,
        };
      }),
    );
    // The config's providers 1 to 3 (Bootstrap); none of them is World ID's.
    local = await deployLocalErc8262({ chainId: CHAIN_ID, providers: others });
    publicClient = createPublicClient({
      chain: defineChain({
        id: CHAIN_ID,
        name: "local 84532",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [local.rpcUrl] } },
      }),
      transport: http(local.rpcUrl),
    });
    // Provider 4 on the Oracle only: the registrar sets its publisher and signer.
    await publicClient.request({
      method: "anvil_setBalance" as never,
      params: [WORLD_PUBLISHER, "0x56bc75e2d63100000"] as never,
    });
    await registerWorldProvider(WORLD_PUBLISHER, credentialSigner);
    expect(local.deployment.providers.map((provider) => provider.id)).toEqual([1, 2, 3]);
    expect(local.deployment.providerConfig.providerIds).not.toContain(WORLD_PROVIDER_ID);
    const daemonPort = await freePort();
    daemonUrl = `http://127.0.0.1:${String(daemonPort)}`;
    startDaemon = () =>
      startNodeService({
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
          SIGNER_CREDENTIAL_ROOT_LEDGER_DIR: join(scratch, "ledger"),
          SIGNER_CHAIN_ID: String(CHAIN_ID),
          SIGNER_ORACLE_ADDRESS: local.deployment.contracts.ERC8262Oracle,
          SIGNER_PROVIDER_ID: String(WORLD_PROVIDER_ID),
          SIGNER_HTTP_PORT: String(daemonPort),
          SIGNER_AUDIT_LOG: join(scratch, "audit.jsonl"),
        },
        healthUrl: `${daemonUrl}/healthz`,
      });
    daemon = await startDaemon();

    await world.start();
    world.registerRp(RP_ID, new RpSigner(RP_SIGNING_KEY, RP_ID).address);

    const keystoreDir = join(scratch, "keystore");
    mkdirSync(keystoreDir, { mode: 0o700 });
    stateDir = join(scratch, "state");
    mkdirSync(stateDir, { mode: 0o750 });
    const deploymentFile = join(scratch, `${String(CHAIN_ID)}.json`);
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
      ISSUER_PROVIDER_ID: String(WORLD_PROVIDER_ID),
      ISSUER_PROVIDER_CHECK_INTERVAL_SECONDS: "1",
      ISSUER_SIGNER_DAEMON_URL: daemonUrl,
      ISSUER_SIGNER_ROOT_API_KEY_FILE: writeSecret(join(scratch, "root-key"), ROOT_KEY),
      ISSUER_PUBLISHER_KEYSTORE: await foundryKeystore(
        keystoreDir,
        "provider4-publisher",
        WORLD_PUBLISHER_KEY,
        PUBLISHER_PASSWORD,
      ),
      ISSUER_PUBLISHER_PASSWORD_FILE: writeSecret(join(scratch, "password"), PUBLISHER_PASSWORD),
      ISSUER_STATE_DIR: stateDir,
      ISSUER_RATE_LIMIT_PER_IP: "200",
      ISSUER_RATE_LIMIT_REJECTS_PER_IP: "200",
      ISSUER_NEW_HOLDERS_PER_IP_PER_DAY: "50",
      ISSUER_RATE_LIMIT_PER_HOLDER: "20",
      ISSUER_WORLD_ID_APP_ID: APP_ID,
      ISSUER_WORLD_ID_RP_ID: RP_ID,
      ISSUER_WORLD_ID_ACTION: ACTION,
      ISSUER_WORLD_ID_ENVIRONMENT: "staging",
      ISSUER_WORLD_ID_SIGNING_KEY_FILE: writeSecret(
        join(scratch, "world-id-signing-key"),
        RP_SIGNING_KEY,
      ),
      ISSUER_WORLD_ID_SIGNER_ADDRESS: privateKeyToAddress(RP_SIGNING_KEY),
      ISSUER_WORLD_ID_VERIFY_URL: world.url,
    };
    await startIssuer();
    settings = parseCredentialProofSettings({
      live: true,
      chains: [
        {
          chainId: CHAIN_ID,
          rpcUrl: local.rpcUrl,
          issuerUrl: issuerUrl(),
          deployment: local.deploymentJson,
        },
      ],
    });
  }, 600_000);

  afterAll(async () => {
    if (issuer !== undefined) await stopIssuer();
    if (process.env.ISSUER_E2E_LOGS === "1") console.log(outputs.join("\n"));
    await daemon?.stop();
    await world.stop();
    await local?.stop();
    hsm?.cleanup();
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
    await api?.destroy();
  });

  it("reports World's reachability on /healthz and serves no compliance signals", async () => {
    const health = (await (await fetch(`${listenOrigin()}/healthz`)).json()) as Record<
      string,
      unknown
    >;
    expect(health).toMatchObject({ status: "ok", worldId: "ok" });
    expectRefused(await post("compliance-signals", {}), 404, "NOT_FOUND");
    expectRefused(await rpContext("another-action"), 403, "WORLD_ID_INVALID");
  });

  it("issues to an Orb-verified wallet, which proves 0x04 on chain", async () => {
    const answer = await submitWorld(WALLETS.alice, await prove("alice", WALLETS.alice));
    expect(answer.status).toBe(200);
    const issued = IssuedCredentialResponseSchema.parse(answer.body);
    expect(issued).toMatchObject({
      providerId: String(WORLD_PROVIDER_ID),
      submitter: privateKeyToAddress(WALLETS.alice),
      credentialType: 1,
      credentialAttribute: WORLD_ORB_CREDENTIAL_ATTRIBUTE,
    });
    const credential: IssuedCredential = {
      providerId: BigInt(issued.providerId),
      submitter: issued.submitter,
      credentialType: issued.credentialType,
      credentialAttribute: BigInt(issued.credentialAttribute),
      expiryTimestamp: BigInt(issued.expiryTimestamp),
      credentialRoot: issued.credentialRoot,
      merkleIndex: BigInt(issued.merkleIndex),
      merklePath: issued.merklePath,
    };
    await proveAndSubmit(WALLETS.alice, credential);
    const head = await getBlock(publicClient, { blockTag: "latest" });
    expect(
      (
        await readCredentialStatus({
          publicClient,
          deployment: settings.deployment,
          holder: privateKeyToAddress(WALLETS.alice),
          jurisdictionId: settings.jurisdictionId,
          blockNumber: head.number,
          now: Number(head.timestamp),
        })
      ).state,
    ).toBe("valid");
  });

  it("refuses a proof for another wallet or environment before asking World", async () => {
    const calls = world.verifyCalls.length;
    // Bob's proof, made for Bob's wallet, posted by another wallet.
    expectRefused(
      await submitWorld(WALLETS.carol, await prove("bob", WALLETS.bob)),
      403,
      "WORLD_ID_INVALID",
    );
    expectRefused(
      await submitWorld(
        WALLETS.carol,
        await prove("carol", WALLETS.carol, { environment: "production" }),
      ),
      403,
      "WORLD_ID_INVALID",
    );
    expect(world.verifyCalls.length).toBe(calls);
  });

  it("refuses a second wallet for the same human, which the widget reads as already used", async () => {
    const answer = await submitWorld(
      WALLETS.aliceSecond,
      await prove("alice", WALLETS.aliceSecond),
    );
    expectRefused(answer, 409, "WORLD_ID_ALREADY_USED");
    // The World ID row's reading of this issuer's own nullifier refusal.
    const refusal = readCredentialRefusal({
      status: answer.status,
      body: answer.body,
      retryAfterHeader: answer.headers.get("retry-after"),
      nowMs: Date.now(),
    });
    expect(refusal === null ? null : worldIdRefusalKind(refusal)).toBe("used");
  });

  it("renews a World ID holder on both paths; other wallets need World ID", async () => {
    const again = await submitWorld(WALLETS.alice, await prove("alice", WALLETS.alice));
    expect(again.status).toBe(200);
    const wallet = walletFor(WALLETS.alice);
    const renewed = await requestCredential({
      issuerUrl: issuerUrl(),
      deployment: settings.deployment,
      holder: wallet.account.address,
      now: await chainNow(),
      sign: (message) => wallet.signMessage({ message }),
    });
    expect(renewed.credentialAttribute).toBe(BigInt(WORLD_ORB_CREDENTIAL_ATTRIBUTE));
    const plain = walletFor(WALLETS.plain);
    const refused = await requestCredential({
      issuerUrl: issuerUrl(),
      deployment: settings.deployment,
      holder: plain.account.address,
      now: await chainNow(),
      sign: (message) => plain.signMessage({ message }),
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CredentialIssuerRefusedError);
    expect((refused as CredentialIssuerRefusedError).refusal).toMatchObject({
      status: 403,
      code: "WORLD_ID_REQUIRED",
      rawCode: null,
    });
  });

  it("answers a World outage with a retry, and the same proof issues once World is back", async () => {
    const result = await prove("bob", WALLETS.bob);
    world.mode = "down";
    const down = await submitWorld(WALLETS.bob, result);
    world.mode = "ok";
    expectRefused(down, 503, "WORLD_ID_UNAVAILABLE");
    expect(down.headers.get("retry-after")).toBe("30");
    expect(down.body.retryAfterSeconds).toBe(30);
    const retried = await submitWorld(WALLETS.bob, result);
    expect(retried.status).toBe(200);
    // Its RP context is used now.
    expectRefused(await submitWorld(WALLETS.bob, result), 403, "WORLD_ID_EXPIRED");
  });

  it("refuses a context it never signed and a result World refuses for its RP signature", async () => {
    // A context signed with another key: World App refuses it; a broken app's result World refuses.
    const forged = await new RpSigner(WRONG_RP_SIGNING_KEY, RP_ID).sign(
      ACTION,
      new RpNonceBook(),
      Math.floor(Date.now() / 1_000),
    );
    await expect(
      world.prove({
        action: ACTION,
        rpContext: forged,
        signal: privateKeyToAddress(WALLETS.carol),
        human: "carol",
      }),
    ).rejects.toThrow(/invalid_rp_signature/);
    const brokenApp = await world.prove({
      action: ACTION,
      rpContext: forged,
      signal: privateKeyToAddress(WALLETS.carol),
      human: "carol",
      acceptBadRpSignature: true,
    });
    expectRefused(await submitWorld(WALLETS.carol, brokenApp), 403, "WORLD_ID_EXPIRED");

    // A key that is not the configured signer address stops startup.
    await stopIssuer();
    await expect(
      startIssuer({
        ISSUER_WORLD_ID_SIGNING_KEY_FILE: writeSecret(
          join(scratch, "unexpected-world-id-signing-key"),
          WRONG_RP_SIGNING_KEY,
        ),
      }),
    ).rejects.toThrow(/not ISSUER_WORLD_ID_SIGNER_ADDRESS/);
    // An issuer whose key (pinned to its own address) is not the RP's registered signer:
    // World refuses what its contexts produce.
    await startIssuer({
      ISSUER_WORLD_ID_SIGNER_ADDRESS: privateKeyToAddress(WRONG_RP_SIGNING_KEY),
      ISSUER_WORLD_ID_SIGNING_KEY_FILE: writeSecret(
        join(scratch, "wrong-world-id-signing-key"),
        WRONG_RP_SIGNING_KEY,
      ),
    });
    const context = (await rpContext()).body as unknown as RpContextResponse;
    await expect(
      world.prove({
        action: ACTION,
        rpContext: context.rp_context,
        signal: privateKeyToAddress(WALLETS.carol),
        human: "carol",
      }),
    ).rejects.toThrow(/invalid_rp_signature/);
    const refusedByWorld = await world.prove({
      action: ACTION,
      rpContext: context.rp_context,
      signal: privateKeyToAddress(WALLETS.carol),
      human: "carol",
      acceptBadRpSignature: true,
    });
    expectRefused(await submitWorld(WALLETS.carol, refusedByWorld), 403, "WORLD_ID_INVALID");
    await stopIssuer();
    await startIssuer();
  });

  it("resolves a crash's nullifier reservations at restart", async () => {
    const nullifierOf = async (human: string) =>
      parseNullifier(
        (
          await world.prove({
            action: ACTION,
            rpContext: ((await rpContext()).body as unknown as RpContextResponse).rp_context,
            signal: privateKeyToAddress(WALLETS.dave),
            human,
          })
        ).responses[0]?.nullifier as string,
      );
    const carol = await nullifierOf("carol");
    const dave = await nullifierOf("dave");
    await stopIssuer();
    // As if two requests died after reserving: carol's never published, dave's
    // reservation names Bob's wallet, whose publication committed.
    const store = await NullifierStore.open(
      join(stateDir, "issuer"),
      {
        providerId: WORLD_PROVIDER_ID,
        chainId: CHAIN_ID,
        oracle: getAddress(settings.deployment.contracts.ERC8262Oracle),
      },
      ACTION,
      { worldIdHolders: 2, published: true },
    );
    store.reserve(store.ref(carol), privateKeyToAddress(WALLETS.carol));
    store.reserve(store.ref(dave), privateKeyToAddress(WALLETS.bob));
    await startIssuer();
    expect(issuer.output()).toContain('"event":"world_id_reservations_recovered"');
    expect((await submitWorld(WALLETS.carol, await prove("carol", WALLETS.carol))).status).toBe(
      200,
    );
    expectRefused(
      await submitWorld(WALLETS.dave, await prove("dave", WALLETS.dave)),
      409,
      "WORLD_ID_ALREADY_USED",
    );
  });

  it("refunds a context once on an outage, never twice", async () => {
    const result = await prove("gina", WALLETS.gina);
    world.mode = "down";
    try {
      expectRefused(await submitWorld(WALLETS.gina, result), 503, "WORLD_ID_UNAVAILABLE");
      expectRefused(await submitWorld(WALLETS.gina, result), 503, "WORLD_ID_UNAVAILABLE");
    } finally {
      world.mode = "ok";
    }
    // The second outage kept the context spent: World is not asked for it again.
    const calls = world.verifyCalls.length;
    expectRefused(await submitWorld(WALLETS.gina, result), 403, "WORLD_ID_EXPIRED");
    expect(world.verifyCalls.length).toBe(calls);
    expect((await submitWorld(WALLETS.gina, await prove("gina", WALLETS.gina))).status).toBe(200);
  });

  it("binds one wallet when one human posts for two at once", async () => {
    const [first, second] = await Promise.all([
      prove("hank", WALLETS.hank).then((result) => submitWorld(WALLETS.hank, result)),
      prove("hank", WALLETS.hankSecond).then((result) => submitWorld(WALLETS.hankSecond, result)),
    ]);
    // World verified both (it is asked outside the queue); the queue binds one.
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const refused = first.status === 409 ? first : second;
    expectRefused(refused, 409, "WORLD_ID_ALREADY_USED");
  });

  it("never holds a queue slot during a World call; a full queue after World refunds once", async () => {
    await stopIssuer();
    await startIssuer({ ISSUER_MAX_PENDING: "1" });
    // A slow World call does not block a plain renewal (the queue holds one request).
    const ivy = await prove("ivy", WALLETS.ivy);
    world.delays = [5_000];
    let ivyDone = false;
    const ivyAnswer = submitWorld(WALLETS.ivy, ivy).then((answer) => {
      ivyDone = true;
      return answer;
    });
    await new Promise((done) => setTimeout(done, 300));
    const alice = walletFor(WALLETS.alice);
    await requestCredential({
      issuerUrl: issuerUrl(),
      deployment: settings.deployment,
      holder: alice.account.address,
      now: await chainNow(),
      sign: (message) => alice.signMessage({ message }),
    });
    expect(ivyDone).toBe(false);
    expect((await ivyAnswer).status).toBe(200);

    // The queue's one slot is held by a publish waiting for its block (automine
    // off); a request World verified meanwhile gets ISSUER_BUSY and its context
    // back once.
    const jack = await prove("jack", WALLETS.jack);
    const pia = await prove("pia", WALLETS.pia);
    const rpc = (method: string, params: unknown[] = []) =>
      publicClient.request({ method: method as never, params: params as never });
    await rpc("evm_setAutomine", [false]);
    let first: Promise<Answer> | undefined;
    try {
      first = submitWorld(WALLETS.jack, jack);
      await eventually(
        async () => ((await rpc("txpool_status")) as { pending: string }).pending !== "0x0",
        "jack's publish to wait for a block",
      );
      expectRefused(await submitWorld(WALLETS.pia, pia), 503, "ISSUER_BUSY");
    } finally {
      await rpc("evm_setAutomine", [true]);
      await rpc("evm_mine");
    }
    expect((await first).status).toBe(200);
    expect((await submitWorld(WALLETS.pia, pia)).status).toBe(200);
    await stopIssuer();
    await startIssuer();
  });

  it("refunds once when issuing is refused after World verified", async () => {
    const oracle = settings.deployment.contracts.ERC8262Oracle;
    const signer = await publicClient.readContract({
      address: oracle,
      abi: ORACLE_ABI,
      functionName: "getCredentialSigner",
      args: [BigInt(WORLD_PROVIDER_ID)],
    });
    const registrar = walletFor(ANVIL_KEYS[1] as Hex);
    const setSigner = async (address: Hex) => {
      const hash = await registrar.writeContract({
        address: oracle,
        abi: ORACLE_ABI,
        functionName: "setCredentialSigner",
        args: [BigInt(WORLD_PROVIDER_ID), address],
        chain: publicClient.chain,
      });
      await publicClient.waitForTransactionReceipt({ hash });
    };
    const lena = await prove("lena", WALLETS.lena);
    const calls = world.verifyCalls.length;
    // The Oracle's signer is no longer the daemon's: the issuer cannot issue (UNAVAILABLE).
    await setSigner(privateKeyToAddress(`0x${"42".repeat(32)}`));
    try {
      expectRefused(await submitWorld(WALLETS.lena, lena), 503, "UNAVAILABLE");
    } finally {
      await setSigner(signer);
    }
    // The provider check timer (1 s here) may have seen the change too: two
    // ticks after the restore it has seen the restored signer.
    await new Promise((done) => setTimeout(done, 2_500));
    expect(events("provider_restored")).toBe(events("provider_mismatch"));
    expect(world.verifyCalls.length).toBe(calls + 1);
    // Refunded once: the same context issues now, and no nullifier was kept.
    expect((await submitWorld(WALLETS.lena, lena)).status).toBe(200);
  });

  it("keeps the nullifier when a write after the holder commit fails", async () => {
    const issuancePath = join(stateDir, "issuer/issuance.json");
    const saved = readFileSync(issuancePath);
    rmSync(issuancePath);
    // A non-empty directory in its place: the issuance write after holders.json fails.
    mkdirSync(join(issuancePath, "blocked"), { recursive: true });
    const kate = privateKeyToAddress(WALLETS.kate);
    try {
      expectRefused(
        await submitWorld(WALLETS.kate, await prove("kate", WALLETS.kate)),
        500,
        "INTERNAL",
      );
    } finally {
      rmSync(issuancePath, { recursive: true, force: true });
      writeFileSync(issuancePath, saved, { mode: 0o600 });
    }
    const holders = JSON.parse(readFileSync(join(stateDir, "issuer/holders.json"), "utf8")) as {
      worldId: { holders: string[] };
    };
    expect(holders.worldId.holders).toContain(kate);
    const nullifiers = JSON.parse(
      readFileSync(join(stateDir, "issuer/nullifiers.json"), "utf8"),
    ) as { pending: unknown[] };
    expect(nullifiers.pending).toEqual([]);
    // Kept: the same human cannot take another wallet, and kate renews.
    expectRefused(
      await submitWorld(WALLETS.kateSecond, await prove("kate", WALLETS.kateSecond)),
      409,
      "WORLD_ID_ALREADY_USED",
    );
    expect((await submitWorld(WALLETS.kate, await prove("kate", WALLETS.kate))).status).toBe(200);
  });

  it("settles held reservations on the timer: kept once the root lands, freed past notAfter", async () => {
    const nullifierOf = async (human: string, wallet: Hex) =>
      parseNullifier((await prove(human, wallet)).responses[0]?.nullifier as string);
    const mia = await nullifierOf("mia", WALLETS.mia);
    const ned = await nullifierOf("ned", WALLETS.ned);
    await stopIssuer();
    const now = await chainNow();
    const fieldRoot = () => `0x00${randomBytes(31).toString("hex")}` as Hex;
    const miaRoot = fieldRoot();
    const nedRoot = fieldRoot();
    // As if two publishes failed uncertainly (a receipt timeout): each nullifier
    // held with its root and notAfter.
    const store = await NullifierStore.open(
      join(stateDir, "issuer"),
      {
        providerId: WORLD_PROVIDER_ID,
        chainId: CHAIN_ID,
        oracle: getAddress(settings.deployment.contracts.ERC8262Oracle),
      },
      ACTION,
      { worldIdHolders: worldHolders().length, published: true },
    );
    store.reserve(store.ref(mia), privateKeyToAddress(WALLETS.mia));
    store.hold(store.ref(mia), miaRoot, now + 600);
    store.reserve(store.ref(ned), privateKeyToAddress(WALLETS.ned));
    store.hold(store.ref(ned), nedRoot, now + 20);
    await startIssuer({ ISSUER_WORLD_ID_RECOVERY_INTERVAL_SECONDS: "1" });
    // Both roots absent and chain time not past either notAfter (as a lagging
    // node would also answer): both stay held, never freed.
    expect(issuer.output()).toMatch(/"event":"world_id_reservations_recovered".*"held":2/);
    expect(nullifiersState().pending).toHaveLength(2);
    expectRefused(
      await submitWorld(WALLETS.miaSecond, await prove("mia", WALLETS.miaSecond)),
      409,
      "WORLD_ID_ALREADY_USED",
    );

    // Mia's root lands after the restart: the timer keeps her nullifier and records her wallet.
    const publication = {
      chainId: CHAIN_ID,
      oracle: settings.deployment.contracts.ERC8262Oracle,
      providerId: WORLD_PROVIDER_ID,
      root: miaRoot,
      cid: "world-e2e-held-root",
      notBefore: BigInt(now - 60),
      notAfter: BigInt(now + 600),
    };
    const signature = await new SigningDaemonClient(daemonUrl, ROOT_KEY).signCredentialRoot(
      publication,
      credentialSigner,
    );
    // Published as the staging timer would, by provider 4's publisher (not a
    // config provider, so not through the local deployment's helper).
    await publicClient.waitForTransactionReceipt({
      hash: await walletFor(WORLD_PUBLISHER_KEY).writeContract({
        address: settings.deployment.contracts.ERC8262Oracle,
        abi: ORACLE_ABI,
        functionName: "publishCredentialRoot",
        chain: publicClient.chain,
        args: [
          BigInt(publication.providerId),
          publication.root,
          publication.cid,
          publication.notBefore,
          publication.notAfter,
          signature,
        ],
      }),
    });
    await eventually(
      () => worldHolders().includes(privateKeyToAddress(WALLETS.mia)),
      "the timer to adopt mia's wallet",
    );
    expect(nullifiersState().pending.map((entry) => entry.holder)).toEqual([
      privateKeyToAddress(WALLETS.ned),
    ]);
    // Her wallet renews; her nullifier stays bound to it.
    expect((await submitWorld(WALLETS.mia, await prove("mia", WALLETS.mia))).status).toBe(200);
    expectRefused(
      await submitWorld(WALLETS.miaSecond, await prove("mia", WALLETS.miaSecond)),
      409,
      "WORLD_ID_ALREADY_USED",
    );

    // Ned's root never lands: once chain time is past its notAfter the timer frees it.
    await publicClient.request({ method: "evm_increaseTime" as never, params: [60] as never });
    await publicClient.request({ method: "evm_mine" as never, params: [] as never });
    await eventually(() => nullifiersState().pending.length === 0, "the timer to free ned's hold");
    expect(worldHolders()).not.toContain(privateKeyToAddress(WALLETS.ned));
    expect((await submitWorld(WALLETS.ned, await prove("ned", WALLETS.ned))).status).toBe(200);
    await stopIssuer();
    await startIssuer();
  });

  it("checks a full issuer's requests cheaply and reclaims at most once a minute", async () => {
    const health = (await (await fetch(`${listenOrigin()}/healthz`)).json()) as {
      holders: number;
    };
    await stopIssuer();
    await startIssuer(
      { ISSUER_MAX_HOLDERS: String(health.holders), ISSUER_RATE_LIMIT_REJECTS_PER_IP: "3" },
      true,
    );
    const calls = world.verifyCalls.length;
    const passes = () => issuer.output().split('"event":"capacity_reclaim_pass"').length - 1;
    expectRefused(
      await submitWorld(WALLETS.olga, await prove("olga", WALLETS.olga)),
      503,
      "ISSUER_FULL",
    );
    expect(passes()).toBe(1);
    expectRefused(
      await submitWorld(WALLETS.olga, await prove("olga", WALLETS.olga)),
      503,
      "ISSUER_FULL",
    );
    expect(passes()).toBe(1);
    // A context this issuer never signed is refused before any reclaim pass.
    const forged = await world.prove({
      action: ACTION,
      rpContext: await new RpSigner(RP_SIGNING_KEY, RP_ID).sign(
        ACTION,
        new RpNonceBook(),
        Math.floor(Date.now() / 1_000),
      ),
      signal: privateKeyToAddress(WALLETS.olga),
      human: "olga",
    });
    expectRefused(await submitWorld(WALLETS.olga, forged), 403, "WORLD_ID_EXPIRED");
    // Every refusal while full spent the reject budget (3): the next is refused unread.
    expectRefused(await post("world-id/credentials", {}), 429, "RATE_LIMITED_REJECTS");
    expect(passes()).toBe(1);
    expect(world.verifyCalls.length).toBe(calls);
    await stopIssuer();
    await startIssuer();
  });

  it("never writes a nullifier, or a nullifier beside a wallet", async () => {
    await stopIssuer();
    await startIssuer();
    const nullifiers = world.verifyCalls.map((call) =>
      ((call.body as FakeIdkitResult).responses[0]?.nullifier ?? "").slice(2).toLowerCase(),
    );
    const logs = [...outputs, issuer.output()].join("\n").toLowerCase();
    const state = readFileSync(join(stateDir, "issuer/nullifiers.json"), "utf8").toLowerCase();
    for (const nullifier of nullifiers) {
      expect(nullifier).not.toBe("");
      expect(logs).not.toContain(nullifier.replace(/^0+/, ""));
      expect(state).not.toContain(nullifier.replace(/^0+/, ""));
    }
    expect(logs).not.toContain(RP_SIGNING_KEY.slice(2));
    expect(JSON.parse(state)).toMatchObject({ pending: [] });
    for (const key of Object.values(WALLETS)) {
      expect(state).not.toContain(privateKeyToAddress(key).slice(2).toLowerCase());
    }
  });

  it("limits RP contexts per client address", async () => {
    await stopIssuer();
    await startIssuer({ ISSUER_RATE_LIMIT_PER_IP: "2" });
    expect((await rpContext()).status).toBe(200);
    expect((await rpContext()).status).toBe(200);
    const limited = await rpContext();
    expectRefused(limited, 429, "RATE_LIMITED_IP");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    await stopIssuer();
    await startIssuer();
  });

  it("refuses to start with World ID holders but no nullifier file or key", async () => {
    await stopIssuer();
    const directory = join(stateDir, "issuer");
    const keyPath = join(directory, "nullifier-key");
    const key = readFileSync(keyPath);
    rmSync(keyPath);
    await expect(startIssuer()).rejects.toThrow(/without .*nullifier-key/);
    writeFileSync(keyPath, key, { mode: 0o600 });
    const filePath = join(directory, "nullifiers.json");
    const file = readFileSync(filePath);
    rmSync(filePath);
    await expect(startIssuer()).rejects.toThrow(/missing while holders.json has World ID holders/);
    writeFileSync(filePath, file, { mode: 0o600 });
    await startIssuer();
    // Still one wallet per human after the restores.
    expectRefused(
      await submitWorld(WALLETS.aliceSecond, await prove("alice", WALLETS.aliceSecond)),
      409,
      "WORLD_ID_ALREADY_USED",
    );
  });
  it("refuses to start unless the Oracle pins provider 4 to this publisher and the daemon's key", async () => {
    await stopIssuer();
    const publisher = WORLD_PUBLISHER;
    const other = ANVIL_ADDRESSES[6] as Hex;
    const zero = `0x${"00".repeat(20)}` as Hex;
    const cases: [Hex, Hex, RegExp][] = [
      [zero, credentialSigner, /provider 4 has no publisher on the Oracle at block \d+/],
      [publisher, zero, /provider 4 has no credential signer on the Oracle at block \d+/],
      [
        other,
        credentialSigner,
        /provider 4's publisher on the Oracle is 0x\w+ at block \d+, not the configured/,
      ],
      [
        publisher,
        other,
        /provider 4's credential signer on the Oracle is 0x\w+ at block \d+, not the daemon's/,
      ],
    ];
    try {
      for (const [setPublisher, setSigner, refusal] of cases) {
        await registerWorldProvider(setPublisher, setSigner);
        await expect(startIssuer()).rejects.toThrow(refusal);
      }
    } finally {
      await registerWorldProvider(publisher, credentialSigner);
    }
    await startIssuer();
    expect(issuer.output()).toMatch(/"event":"started".*"providerSource":"oracle"/);
  });

  /** Alice (a World ID holder) renews on the plain path; the refusal is returned, not thrown. */
  const renewAlice = async () => {
    const wallet = walletFor(WALLETS.alice);
    return requestCredential({
      issuerUrl: issuerUrl(),
      deployment: settings.deployment,
      holder: wallet.account.address,
      now: await chainNow(),
      sign: (message) => wallet.signMessage({ message }),
    }).catch((error: unknown) => error);
  };
  const expectUnavailable = (refused: unknown) => {
    expect(refused).toBeInstanceOf(CredentialIssuerRefusedError);
    expect((refused as CredentialIssuerRefusedError).refusal).toMatchObject({
      status: 503,
      code: "UNAVAILABLE",
    });
  };
  const healthChecks = async () =>
    (
      (await (await fetch(`${listenOrigin()}/healthz`)).json()) as {
        checks: Record<string, string>;
      }
    ).checks;

  /** Change provider 4's pins on chain, see issuing stop on the timer's gate, restore them. */
  async function expectGateWhileMismatched(publisher: Hex, signer: Hex, what: string) {
    expect((await healthChecks()).oracleProvider).toBe("ok");
    const mismatches = events("provider_mismatch");
    const restores = events("provider_restored");
    const refusals = events("issue_refused_provider_mismatch");
    await registerWorldProvider(publisher, signer);
    try {
      await eventually(
        () => events("provider_mismatch") > mismatches,
        `the provider check timer to see the new ${what}`,
      );
      expectUnavailable(await renewAlice());
      expect(events("issue_refused_provider_mismatch")).toBeGreaterThan(refusals);
      // /healthz caches 10 s; the mismatch drops the cache.
      expect((await healthChecks()).oracleProvider).toBe("mismatch");
    } finally {
      await registerWorldProvider(WORLD_PUBLISHER, credentialSigner);
    }
    await eventually(
      () => events("provider_restored") > restores,
      `the provider check timer to see the restored ${what}`,
    );
    expect(await renewAlice()).toMatchObject({ providerId: BigInt(WORLD_PROVIDER_ID) });
  }

  it("stops issuing while the provider check timer finds the Oracle's signer changed", async () => {
    // A signer rotation the daemon has not followed (the per-issuance signer check sees it too).
    await expectGateWhileMismatched(WORLD_PUBLISHER, ANVIL_ADDRESSES[6] as Hex, "signer");
  });

  it("stops issuing while the provider check timer finds the Oracle's publisher changed", async () => {
    // Only the timer's gate catches this: the signer still matches the daemon.
    await expectGateWhileMismatched(ANVIL_ADDRESSES[6] as Hex, credentialSigner, "publisher");
  });

  it("keeps refusing when a provider check fails during a mismatch", async () => {
    const mismatches = events("provider_mismatch");
    const restores = events("provider_restored");
    await registerWorldProvider(ANVIL_ADDRESSES[6] as Hex, credentialSigner);
    try {
      await eventually(
        () => events("provider_mismatch") > mismatches,
        "the provider check timer to see the new publisher",
      );
      // The daemon goes down: every check fails (provider_check_failed).
      await daemon.stop();
    } finally {
      await registerWorldProvider(WORLD_PUBLISHER, credentialSigner);
    }
    try {
      const failed = events("provider_check_failed");
      await eventually(
        () => events("provider_check_failed") >= failed + 2,
        "two failed provider checks after the pins were restored",
      );
      // The Oracle agrees again, but no check could confirm it: still refused.
      const refusals = events("issue_refused_provider_mismatch");
      expectUnavailable(await renewAlice());
      expect(events("issue_refused_provider_mismatch")).toBeGreaterThan(refusals);
      expect(events("provider_restored")).toBe(restores);
      expect((await healthChecks()).oracleProvider).toBe("mismatch");
    } finally {
      outputs.push(daemon.output());
      daemon = await startDaemon();
    }
    await eventually(
      () => events("provider_restored") > restores,
      "the provider check timer to confirm the restored pins",
    );
    expect(await renewAlice()).toMatchObject({ providerId: BigInt(WORLD_PROVIDER_ID) });
  });
});
