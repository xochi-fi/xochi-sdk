/**
 * Local ERC-8262 deployment through ERC-8262's own deploy scripts.
 *
 * Starts anvil with a testnet chain ID (default Base Sepolia, 84532) and runs
 * `script/Deploy.s.sol`, `script/Bootstrap.s.sol` and
 * `script/PublishCredentialRoot.s.sol` exactly as docs/DEPLOYMENT.md runs them
 * against the real chain, so the address file the SDK parses is the one the
 * scripts write. The scripts run from a scratch root that symlinks the
 * checkout (sources, libs, build output) but owns `deployments/` and
 * `broadcast/`, so a checkout's committed address files are never touched.
 *
 * Keys are anvil's well-known dev accounts and test-only provider keys.
 */

import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { parseDeployment, type Deployment } from "../src/deployments.js";

const run = promisify(execFile);

export const ERC_8262 =
  process.env.ERC_8262_PATH ??
  resolve(new URL(".", import.meta.url).pathname, "../../../../ERC-8262");

/** True when the checkout carries the per-chain deploy scripts (ERC-8262 #27). */
export function hasDeployScripts(): boolean {
  return (
    existsSync(join(ERC_8262, "script/lib/DeployLogic.sol")) &&
    existsSync(join(ERC_8262, "deployments/config/84532.json"))
  );
}

/** anvil's default dev accounts 0-9 (public test keys). */
export const ANVIL_KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
  "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
  "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356",
  "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
  "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6",
] as const satisfies readonly `0x${string}`[];

export const ANVIL_ADDRESSES = [
  "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
  "0x90F79bf6EB2c4f870365E785982E1f161E09D24b",
  "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
  "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc",
  "0x976EA74026E726554dB657fA54763abd0C3a0aa9",
  "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
  "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f",
  "0xa0Ee7A142d267C1f36714E5a3c0EbB97b1f30Fa4",
] as const satisfies readonly `0x${string}`[];

/** Role holders: deployer, registrar, config, guardian (four distinct accounts). */
const ROLE_ENV = {
  DEPLOYER_ADDRESS: ANVIL_ADDRESSES[0],
  REGISTRAR_ADDRESS: ANVIL_ADDRESSES[1],
  CONFIG_ADDRESS: ANVIL_ADDRESSES[2],
  GUARDIAN_ADDRESS: ANVIL_ADDRESSES[3],
};

export interface LocalProvider {
  id: number;
  /** anvil account index of the publisher EOA. */
  publisherIndex: number;
  /** Address of the provider's credential-root signing key. */
  credentialSigner: `0x${string}`;
  /** Its `signer_pubkey_hash` (0x07/0x08/0x09). */
  signerPubkeyHash: `0x${string}`;
}

export interface LocalErc8262 {
  rpcUrl: string;
  chainId: number;
  deployment: Deployment;
  /** Raw `deployments/<chainId>.json` the scripts wrote. */
  deploymentJson: unknown;
  /** Publish a root through PublishCredentialRoot.s.sol with a provider-made signature. */
  publishCredentialRoot(params: {
    providerId: number;
    root: `0x${string}`;
    cid: string;
    notBefore: bigint;
    notAfter: bigint;
    signature: `0x${string}`;
  }): Promise<void>;
  stop(): Promise<void>;
}

/** A port nothing listens on right now. */
function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") done(address.port);
        else fail(new Error("could not allocate a port"));
      });
    });
  });
}

async function waitForRpc(rpcUrl: string, anvil: ChildProcess, chainId: number): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (anvil.exitCode !== null) throw new Error(`anvil exited with ${String(anvil.exitCode)}`);
    try {
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (response.ok) {
        const { result } = (await response.json()) as { result?: string };
        if (result !== undefined && Number(result) !== chainId) {
          throw new Error(`RPC at ${rpcUrl} is chain ${result}, not ${String(chainId)}`);
        }
        if (result !== undefined) return;
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("RPC at")) throw err;
      // anvil not listening yet; retry below
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("anvil did not start within 5 seconds");
}

function scratchRoot(chainId: number): string {
  const root = mkdtempSync(join(tmpdir(), "erc8262-local-"));
  for (const entry of readdirSync(ERC_8262)) {
    if (entry === "deployments" || entry === "broadcast") continue;
    symlinkSync(join(ERC_8262, entry), join(root, entry));
  }
  // forge's fs_permissions resolve symlinks, so the inputs are copied in.
  mkdirSync(join(root, "deployments/config"), { recursive: true });
  cpSync(
    join(ERC_8262, `deployments/config/${String(chainId)}.json`),
    join(root, `deployments/config/${String(chainId)}.json`),
  );
  return root;
}

async function forgeScript(
  root: string,
  script: string,
  rpcUrl: string,
  key: string,
  sender: string,
  env: Record<string, string>,
): Promise<void> {
  try {
    await run(
      "forge",
      [
        "script",
        script,
        "--root",
        root,
        "--rpc-url",
        rpcUrl,
        "--private-key",
        key,
        "--sender",
        sender,
        "--broadcast",
        // One transaction per receipt: without it, forge's batched broadcast to anvil
        // stalls waiting for receipts in about one run in three.
        "--slow",
        "--disable-code-size-limit",
      ],
      {
        cwd: root,
        env: { ...process.env, ...ROLE_ENV, ...env },
        maxBuffer: 64 * 1024 * 1024,
        timeout: 240_000,
        killSignal: "SIGKILL",
      },
    );
  } catch (err) {
    const output = err as { stdout?: string; stderr?: string };
    throw new Error(
      `${script} failed:\n${(output.stdout ?? "").slice(-4000)}\n${(output.stderr ?? "").slice(-4000)}`,
      { cause: err },
    );
  }
}

/**
 * Deploy and bootstrap ERC-8262 on a fresh anvil whose chain ID is `chainId`
 * (a chain with a `deployments/config/<chainId>.json`).
 */
export async function deployLocalErc8262(options: {
  chainId?: number;
  providers: LocalProvider[];
}): Promise<LocalErc8262> {
  const chainId = options.chainId ?? 84532;
  const port = await freePort();
  const rpcUrl = `http://127.0.0.1:${String(port)}`;
  const root = scratchRoot(chainId);
  const anvil = spawn(
    "anvil",
    [
      "--chain-id",
      String(chainId),
      "--port",
      String(port),
      "--silent",
      "--disable-code-size-limit",
    ],
    { stdio: "ignore" },
  );
  const stop = async (): Promise<void> => {
    if (anvil.exitCode === null && anvil.signalCode === null) {
      const exited = new Promise<void>((done) => anvil.once("exit", () => done()));
      anvil.kill("SIGTERM");
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  };
  try {
    await waitForRpc(rpcUrl, anvil, chainId);
    await forgeScript(root, "script/Deploy.s.sol", rpcUrl, ANVIL_KEYS[0], ANVIL_ADDRESSES[0], {});

    const providerEnv: Record<string, string> = {};
    for (const provider of options.providers) {
      const prefix = `PROVIDER_${String(provider.id)}_`;
      providerEnv[`${prefix}PUBLISHER`] = ANVIL_ADDRESSES[provider.publisherIndex] as string;
      providerEnv[`${prefix}CREDENTIAL_SIGNER`] = provider.credentialSigner;
      providerEnv[`${prefix}SIGNER_PUBKEY_HASH`] = provider.signerPubkeyHash;
    }
    await forgeScript(
      root,
      "script/Bootstrap.s.sol",
      rpcUrl,
      ANVIL_KEYS[1],
      ANVIL_ADDRESSES[1],
      providerEnv,
    );

    const deploymentJson: unknown = JSON.parse(
      readFileSync(join(root, `deployments/${String(chainId)}.json`), "utf8"),
    );
    const deployment = parseDeployment(deploymentJson, chainId);

    return {
      rpcUrl,
      chainId,
      deployment,
      deploymentJson,
      async publishCredentialRoot(params) {
        const provider = options.providers.find((entry) => entry.id === params.providerId);
        if (!provider) throw new Error(`no local provider ${String(params.providerId)}`);
        await forgeScript(
          root,
          "script/PublishCredentialRoot.s.sol",
          rpcUrl,
          ANVIL_KEYS[provider.publisherIndex] as string,
          ANVIL_ADDRESSES[provider.publisherIndex] as string,
          {
            PROVIDER_ID: String(params.providerId),
            CREDENTIAL_ROOT: params.root,
            CREDENTIAL_CID: params.cid,
            CREDENTIAL_NOT_BEFORE: params.notBefore.toString(),
            CREDENTIAL_NOT_AFTER: params.notAfter.toString(),
            CREDENTIAL_SIGNATURE: params.signature,
          },
        );
      },
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
