/**
 * Real processes for the end-to-end suite (no mocks): a SoftHSM token
 * provisioned with the same tools as ansible-riddler's `provision.sh`
 * (`softhsm2-util`, OpenSC `pkcs11-tool`), the `@xochi/provider` reference
 * signing daemon and this service, each started as its own Node process from
 * source the way the role's containers start them.
 */

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const REPO_ROOT = resolve(new URL(".", import.meta.url).pathname, "../../..");

const CANDIDATE_MODULES = [
  "/usr/lib/softhsm/libsofthsm2.so",
  "/usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so",
  "/usr/lib/aarch64-linux-gnu/softhsm/libsofthsm2.so",
  "/usr/local/lib/softhsm/libsofthsm2.so",
  "/opt/homebrew/lib/softhsm/libsofthsm2.so",
];

export const SOFTHSM_MODULE: string | undefined =
  process.env.SOFTHSM2_MODULE !== undefined && process.env.SOFTHSM2_MODULE !== ""
    ? process.env.SOFTHSM2_MODULE
    : CANDIDATE_MODULES.find((path) => existsSync(path));

/** A port nothing listens on right now. */
export function freePort(): Promise<number> {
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

/** Write a secret file the way the role does (owner-only). */
export function writeSecret(path: string, value: string): string {
  writeFileSync(path, `${value}\n`, { mode: 0o600 });
  return path;
}

export interface SoftHsm {
  modulePath: string;
  conf: string;
  tokenLabel: string;
  keyLabel: string;
  pin: string;
  pinFile: string;
  cleanup(): void;
}

/** Initialize a token and generate a sign-only, sensitive secp256k1 key on it. */
export async function provisionSoftHsm(modulePath: string): Promise<SoftHsm> {
  const directory = mkdtempSync(join(tmpdir(), "issuer-softhsm-"));
  const tokens = join(directory, "tokens");
  mkdirSync(tokens, { mode: 0o700 });
  const conf = join(directory, "softhsm2.conf");
  writeFileSync(
    conf,
    `directories.tokendir = ${tokens}\nobjectstore.backend = file\nlog.level = ERROR\n`,
  );
  const env = { ...process.env, SOFTHSM2_CONF: conf };
  const tokenLabel = "erc8262-provider1";
  const keyLabel = "provider1-signer-test";
  const pin = "issuer-test-user-pin";
  await run(
    "softhsm2-util",
    ["--init-token", "--free", "--label", tokenLabel, "--pin", pin, "--so-pin", "issuer-test-so"],
    { env },
  );
  await run(
    "pkcs11-tool",
    [
      "--module",
      modulePath,
      "--token-label",
      tokenLabel,
      "--login",
      "--pin",
      pin,
      "--keypairgen",
      "--key-type",
      "EC:secp256k1",
      "--label",
      keyLabel,
      "--id",
      "02",
      "--usage-sign",
      "--sensitive",
    ],
    { env },
  );
  return {
    modulePath,
    conf,
    tokenLabel,
    keyLabel,
    pin,
    pinFile: writeSecret(join(directory, "pin"), pin),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

/** Import `privateKey` as a Foundry keystore `<dir>/<name>` with `password` (cast). */
export async function foundryKeystore(
  directory: string,
  name: string,
  privateKey: string,
  password: string,
): Promise<string> {
  await run("cast", [
    "wallet",
    "import",
    name,
    "--private-key",
    privateKey,
    "--keystore-dir",
    directory,
    "--unsafe-password",
    password,
  ]);
  return join(directory, name);
}

export interface Service {
  readonly output: () => string;
  readonly exited: () => boolean;
  stop(): Promise<void>;
}

/** Spawn `node --experimental-strip-types <entry>` and wait until `healthUrl` answers `ready`. */
export async function startNodeService(params: {
  name: string;
  entry: string;
  cwd: string;
  env: Record<string, string>;
  healthUrl: string;
  ready?: (status: number) => boolean;
}): Promise<Service> {
  const child: ChildProcess = spawn(
    process.execPath,
    ["--experimental-strip-types", params.entry],
    {
      cwd: params.cwd,
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...params.env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const stop = async (): Promise<void> => {
    if (exited()) return;
    const gone = new Promise<void>((done) => child.once("exit", () => done()));
    child.kill("SIGTERM");
    await gone;
  };
  const ready = params.ready ?? ((status: number) => status === 200);
  let last = "no attempt";
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (exited()) {
      throw new Error(`${params.name} exited (${String(child.exitCode)}):\n${output}`);
    }
    try {
      const response = await fetch(params.healthUrl);
      await response.text();
      if (ready(response.status)) return { output: () => output, exited, stop };
      last = `HTTP ${String(response.status)}`;
    } catch (error) {
      // not listening yet; keep the last reason for the timeout error
      last = String(error);
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  await stop();
  throw new Error(`${params.name} not ready after 60 s (${last}):\n${output}`);
}
