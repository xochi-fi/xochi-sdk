/**
 * The issuer's epoch tree equals ERC-8262's `scripts/credential-tree.ts`, the
 * builder the refresh timer runs:
 *
 * - against the shared vector (`fixtures/credential-tree-vector.json`, written
 *   only by `npm run generate:tree-vector` from ERC-8262's output), always;
 * - against ERC-8262's script run live on the vector's input and on a larger
 *   issuance, when the checkout is present (required in CI), which also holds
 *   the vector to the checkout.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Barretenberg } from "@aztec-foundation/bb.js";
import { privateKeyToAddress } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { IssuanceSchema, buildEpochTree, type EpochCredentialTree } from "../src/tree.ts";
import { hasCredentialTreeScript, runErc8262CredentialTree, type Erc8262Tree } from "./erc8262.ts";

const vector = JSON.parse(
  readFileSync(new URL("./fixtures/credential-tree-vector.json", import.meta.url), "utf8"),
) as { issuance: unknown; epoch: string; tree: Erc8262Tree };

const upstream = hasCredentialTreeScript();
if (!upstream && process.env.CI) {
  throw new Error("ERC-8262 scripts/credential-tree.ts missing; CI must run the tree parity test");
}

/** ERC-8262's output keeps the issuance's address spelling; compare addresses case-insensitively. */
function comparable(tree: EpochCredentialTree | Erc8262Tree) {
  return {
    providerId: tree.providerId,
    epoch: tree.epoch,
    root: tree.root,
    cid: tree.cid,
    credentials: tree.credentials.map((entry) => ({
      ...entry,
      submitter: entry.submitter.toLowerCase(),
    })),
  };
}

describe("epoch credential tree", () => {
  let api: Barretenberg;
  let scratch: string;

  beforeAll(async () => {
    api = await Barretenberg.new();
    scratch = mkdtempSync(join(tmpdir(), "issuer-tree-"));
  });

  afterAll(async () => {
    rmSync(scratch, { recursive: true, force: true });
    await api.destroy();
  });

  it("matches the shared ERC-8262 vector", async () => {
    const tree = await buildEpochTree(
      api,
      IssuanceSchema.parse(vector.issuance),
      BigInt(vector.epoch),
    );
    expect(comparable(tree)).toEqual(comparable(vector.tree));
  });

  it("changes the root and every path with the epoch", async () => {
    const issuance = IssuanceSchema.parse(vector.issuance);
    const a = await buildEpochTree(api, issuance, 1n);
    const b = await buildEpochTree(api, issuance, 2n);
    expect(a.root).not.toBe(b.root);
    expect(a.credentials[0]?.merklePath).not.toEqual(b.credentials[0]?.merklePath);
    expect(a.credentials[0]?.credentialHash).toBe(b.credentials[0]?.credentialHash);
  });

  it("refuses an empty issuance", async () => {
    await expect(buildEpochTree(api, { providerId: 1, credentials: [] }, 1n)).rejects.toThrow(
      /no credentials/,
    );
  });

  describe.skipIf(!upstream)("against ERC-8262's script, live", () => {
    it("reproduces the vector", async () => {
      const file = join(scratch, "vector.json");
      writeFileSync(file, JSON.stringify(vector.issuance));
      expect(await runErc8262CredentialTree(file, BigInt(vector.epoch))).toEqual(vector.tree);
    });

    it("agrees on a larger issuance with a millisecond epoch", async () => {
      const issuance = {
        providerId: 3,
        credentials: Array.from({ length: 9 }, (_, index) => ({
          submitter: privateKeyToAddress(
            `0x${(index + 1).toString(16).padStart(64, "0")}` as `0x${string}`,
          ),
          credentialType: index % 2 === 0 ? 1 : 4,
          credentialAttribute: String(index * 7),
          expiryTimestamp: 1_800_000_000 + index,
        })),
      };
      const file = join(scratch, "larger.json");
      writeFileSync(file, JSON.stringify(issuance));
      const epoch = 1_796_500_000_123n;
      const ours = await buildEpochTree(api, IssuanceSchema.parse(issuance), epoch);
      expect(comparable(ours)).toEqual(comparable(await runErc8262CredentialTree(file, epoch)));
    });
  });
});
