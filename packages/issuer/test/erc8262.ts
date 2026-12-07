/**
 * ERC-8262's own credential-tree builder (`scripts/credential-tree.ts`), run
 * unmodified from the checkout beside the repo (or `ERC_8262_PATH`): the side
 * of the tree-equality tests this repo cannot edit.
 *
 * The script is copied byte for byte under this package's `.cache/` (git-ignored; Node refuses to strip types under node_modules)
 * so its `@aztec-foundation/bb.js` import resolves to the workspace install, then run with
 * Node's type stripping, exactly as the refresh timer runs it.
 */

import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const ERC_8262 =
  process.env.ERC_8262_PATH ??
  resolve(new URL(".", import.meta.url).pathname, "../../../../ERC-8262");

const SCRIPT = join(ERC_8262, "scripts/credential-tree.ts");

/** True when the checkout has the credential-tree builder (ERC-8262 #44). */
export function hasCredentialTreeScript(): boolean {
  return existsSync(SCRIPT);
}

export interface Erc8262Tree {
  providerId: number;
  epoch: string | null;
  root: string;
  cid: string;
  credentials: {
    submitter: string;
    credentialType: number;
    credentialAttribute: string;
    expiryTimestamp: number;
    index: string;
    credentialHash: string;
    merklePath: string[];
  }[];
}

/** `node credential-tree.ts <issuanceFile> <epoch> <out>` and the parsed output. */
export async function runErc8262CredentialTree(
  issuanceFile: string,
  epoch: bigint,
): Promise<Erc8262Tree> {
  const cacheRoot = resolve(new URL(".", import.meta.url).pathname, "../.cache");
  mkdirSync(cacheRoot, { recursive: true });
  const directory = mkdtempSync(join(cacheRoot, "erc8262-tree-"));
  try {
    const script = join(directory, "credential-tree.ts");
    copyFileSync(SCRIPT, script);
    const out = join(directory, "tree.json");
    await run(
      process.execPath,
      ["--experimental-strip-types", script, issuanceFile, epoch.toString(), out],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    return JSON.parse(readFileSync(out, "utf8")) as Erc8262Tree;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
