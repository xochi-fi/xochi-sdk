/**
 * Local ERC-8262 deployment through ERC-8262's own deploy scripts.
 *
 * Starts anvil with a testnet chain ID (default Base Sepolia, 84532) and runs
 * ERC-8262's scripts in docs/DEPLOYMENT.md order: `Deploy.s.sol`,
 * `RecordDeployment.s.sol`, `Bootstrap.s.sol`, `RecordDeployment.s.sol`, then
 * `PublishCredentialRoot.s.sol` per credential root. The address file the SDK
 * parses is the one `RecordDeployment` writes from the chain.
 *
 * The scripts run from a scratch root: a `git clone --shared` of the
 * checkout's HEAD (submodules likewise), so Deploy's dirty-tree guard sees a
 * clean tree, plus copies of the checkout's `out/` and `cache/` to skip a full
 * recompile. Nothing is symlinked, so forge, the address file and `broadcast/`
 * never write into the checkout; uncommitted changes in it are not deployed.
 *
 * anvil and forge keep the EIP-170 / EIP-3860 code-size limits, as a real
 * chain does: a contract over 24 KB fails here as it would on the testnet.
 *
 * Keys are anvil's well-known dev accounts and test-only provider keys.
 */

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import type { Account, Address, Chain, Hex, PublicClient, Transport, WalletClient } from "viem";
import { privateKeyToAddress } from "viem/accounts";

import { ORACLE_ABI } from "../src/abis.js";

import { parseDeployment, type Deployment } from "../src/deployments.js";

const run = promisify(execFile);

export const ERC_8262 =
  process.env.ERC_8262_PATH ??
  resolve(new URL(".", import.meta.url).pathname, "../../../../ERC-8262");

/** True when the checkout carries the per-chain deploy and record scripts (ERC-8262 #27). */
export function hasDeployScripts(): boolean {
  return (
    existsSync(join(ERC_8262, "script/RecordDeployment.s.sol")) &&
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

/** Their addresses, derived so a mistyped literal cannot drift from the key. */
export const ANVIL_ADDRESSES: readonly `0x${string}`[] = ANVIL_KEYS.map((key) =>
  privateKeyToAddress(key),
);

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
  let lastError: unknown = new Error("no attempt made");
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (anvil.exitCode !== null) throw new Error(`anvil exited with ${String(anvil.exitCode)}`);
    let result: string | undefined;
    try {
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (!response.ok) throw new Error(`eth_chainId returned HTTP ${String(response.status)}`);
      ({ result } = (await response.json()) as { result?: string });
      if (result === undefined) throw new Error("eth_chainId returned no result");
    } catch (err) {
      // anvil not listening (or not answering) yet; keep the cause for the final error
      lastError = err;
      await new Promise((done) => setTimeout(done, 100));
      continue;
    }
    if (Number(result) !== chainId) {
      throw new Error(`RPC at ${rpcUrl} is chain ${result}, not ${String(chainId)}`);
    }
    return;
  }
  throw new Error("anvil did not start within 5 seconds", { cause: lastError });
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", cwd, ...args], { maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

/** `git clone --shared` of `source` at `commit`: objects borrowed, nothing written to `source`. */
async function cloneAt(source: string, target: string, commit: string): Promise<void> {
  await run("git", ["clone", "--quiet", "--shared", "--no-checkout", source, target]);
  await git(target, ["checkout", "--quiet", "--detach", commit]);
}

/** Submodule paths declared in `root`'s `.gitmodules` (none when it has no file). */
async function submodulePaths(root: string): Promise<string[]> {
  if (!existsSync(join(root, ".gitmodules"))) return [];
  const listing = await git(root, ["config", "--file", ".gitmodules", "--list"]);
  return listing
    .split("\n")
    .filter((line) => /^submodule\..*\.path=/.test(line))
    .map((line) => line.slice(line.indexOf("=") + 1));
}

/**
 * A clean clone of the checkout's HEAD (and its submodules, from the
 * checkout's own copies) with the checkout's build output copied in, and no
 * address file or broadcast record for `chainId`.
 */
async function scratchRoot(chainId: number): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "erc8262-local-"));
  await cloneAt(ERC_8262, root, await git(ERC_8262, ["rev-parse", "HEAD"]));
  for (const path of await submodulePaths(root)) {
    const commit = await git(root, ["rev-parse", `HEAD:${path}`]);
    rmSync(join(root, path), { recursive: true, force: true });
    await cloneAt(join(ERC_8262, path), join(root, path), commit);
  }
  for (const build of ["out", "cache"]) {
    if (existsSync(join(ERC_8262, build))) {
      cpSync(join(ERC_8262, build), join(root, build), { recursive: true });
    }
  }
  // A committed address file or broadcast record for this chain would steer
  // Bootstrap at the real deployment; the local run starts from neither.
  rmSync(join(root, `deployments/${String(chainId)}.json`), { force: true });
  rmSync(join(root, "broadcast"), { recursive: true, force: true });
  const status = await git(root, ["status", "--porcelain", "--", ":!broadcast", ":!deployments"]);
  if (status !== "") throw new Error(`scratch ERC-8262 root is not clean:\n${status}`);
  return root;
}

/** Broadcast as `as.key` / `as.sender`, or omit `as` for a read-only script (RecordDeployment). */
async function forgeScript(
  root: string,
  script: string,
  rpcUrl: string,
  env: Record<string, string>,
  as?: { key: string; sender: string },
): Promise<void> {
  const broadcast = as
    ? [
        "--private-key",
        as.key,
        "--sender",
        as.sender,
        "--broadcast",
        // One transaction per receipt: without it, forge's batched broadcast to anvil
        // stalls waiting for receipts in about one run in three.
        "--slow",
      ]
    : [];
  try {
    await run("forge", ["script", script, "--root", root, "--rpc-url", rpcUrl, ...broadcast], {
      cwd: root,
      env: { ...process.env, ...ROLE_ENV, ...env },
      maxBuffer: 64 * 1024 * 1024,
      timeout: 240_000,
      killSignal: "SIGKILL",
    });
  } catch (err) {
    const output = err as { stdout?: string; stderr?: string };
    throw new Error(
      `${script} failed:\n${(output.stdout ?? "").slice(-4000)}\n${(output.stderr ?? "").slice(-4000)}`,
      { cause: err },
    );
  }
}

export interface LocalAnvil {
  rpcUrl: string;
  stop(): Promise<void>;
}

/** A bare anvil on a free port whose chain ID is `chainId`, with the default code-size limits. */
export async function startAnvil(chainId: number): Promise<LocalAnvil> {
  const port = await freePort();
  const rpcUrl = `http://127.0.0.1:${String(port)}`;
  const anvil = spawn(
    "anvil",
    ["--chain-id", String(chainId), "--port", String(port), "--silent"],
    {
      stdio: "ignore",
    },
  );
  const stop = async (): Promise<void> => {
    if (anvil.exitCode === null && anvil.signalCode === null) {
      const exited = new Promise<void>((done) => anvil.once("exit", () => done()));
      anvil.kill("SIGTERM");
      await exited;
    }
  };
  try {
    await waitForRpc(rpcUrl, anvil, chainId);
  } catch (err) {
    await stop();
    throw err;
  }
  return { rpcUrl, stop };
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
  const root = await scratchRoot(chainId);
  let node: LocalAnvil | undefined;
  const stop = async (): Promise<void> => {
    await node?.stop();
    rmSync(root, { recursive: true, force: true });
  };
  try {
    node = await startAnvil(chainId);
    const { rpcUrl } = node;
    const providerEnv: Record<string, string> = {};
    for (const provider of options.providers) {
      const prefix = `PROVIDER_${String(provider.id)}_`;
      providerEnv[`${prefix}PUBLISHER`] = ANVIL_ADDRESSES[provider.publisherIndex] as string;
      providerEnv[`${prefix}CREDENTIAL_SIGNER`] = provider.credentialSigner;
      providerEnv[`${prefix}SIGNER_PUBKEY_HASH`] = provider.signerPubkeyHash;
    }
    await forgeScript(
      root,
      "script/Deploy.s.sol",
      rpcUrl,
      {},
      {
        key: ANVIL_KEYS[0],
        sender: ANVIL_ADDRESSES[0],
      },
    );
    // Bootstrap reads the Oracle from the address file, which only RecordDeployment writes.
    await forgeScript(root, "script/RecordDeployment.s.sol", rpcUrl, providerEnv);
    await forgeScript(root, "script/Bootstrap.s.sol", rpcUrl, providerEnv, {
      key: ANVIL_KEYS[1],
      sender: ANVIL_ADDRESSES[1],
    });
    await forgeScript(root, "script/RecordDeployment.s.sol", rpcUrl, providerEnv);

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
          {
            PROVIDER_ID: String(params.providerId),
            CREDENTIAL_ROOT: params.root,
            CREDENTIAL_CID: params.cid,
            CREDENTIAL_NOT_BEFORE: params.notBefore.toString(),
            CREDENTIAL_NOT_AFTER: params.notAfter.toString(),
            CREDENTIAL_SIGNATURE: params.signature,
          },
          {
            key: ANVIL_KEYS[provider.publisherIndex] as string,
            sender: ANVIL_ADDRESSES[provider.publisherIndex] as string,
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

/**
 * Bind provider sets to a config on an Oracle a test deployed by hand (the v2
 * provider-set registry): every proof carrying `provider_set_hash` (0x01,
 * 0x02, 0x07, 0x08, 0x09) is refused with `InvalidProviderSetHash` until its
 * set is bound. ERC-8262's Bootstrap does this for `deployLocalErc8262`.
 */
export async function registerProviderSets(
  wallet: WalletClient<Transport, Chain, Account>,
  publicClient: PublicClient,
  oracle: Address,
  configHash: Hex,
  providerSetHashes: readonly Hex[],
): Promise<void> {
  for (const providerSetHash of providerSetHashes) {
    await publicClient.waitForTransactionReceipt({
      hash: await wallet.writeContract({
        address: oracle,
        abi: ORACLE_ABI,
        functionName: "registerProviderSetHash",
        args: [configHash, providerSetHash],
      }),
    });
  }
}
