/**
 * Durable state: spent nonces and holders survive reopening; a state file for
 * another deployment or a corrupt one stops the service instead of starting
 * empty; the merged issuance the refresh timer reads is ERC-8262's format.
 */

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { IssuerStore, StateError, type HolderRecord } from "../src/store.ts";
import { isFresh } from "../src/issuer.ts";
import { IssuanceSchema } from "../src/tree.ts";

const IDENTITY = {
  providerId: 1,
  chainId: 84532,
  oracle: "0xC07a6Cb873135474674c3eFb4769573583558386",
} as const;
const NONCE = `0x${"ab".repeat(32)}` as const;
const ROOT = `0x${"01".repeat(32)}` as const;
const TX = `0x${"02".repeat(32)}` as const;
const OPERATOR = "0x000000000000000000000000000000000000dEaD";
const HOLDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function holder(submitter: string, expiryTimestamp: number): HolderRecord {
  return {
    submitter: submitter as HolderRecord["submitter"],
    credentialType: 1,
    credentialAttribute: "1",
    expiryTimestamp,
    firstIssuedAt: 100,
    lastIssuedAt: 100,
    provedAt: null,
  };
}

describe("issuer store", () => {
  let stateDir: string;
  let baseFile: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "issuer-store-"));
    baseFile = join(stateDir, "issuance.json");
  });

  afterEach(() => rmSync(stateDir, { recursive: true, force: true }));

  it("reads a missing default operator file as none, a named one as an error", async () => {
    expect(
      await (await IssuerStore.open(stateDir, baseFile, IDENTITY)).readBaseIssuance(1),
    ).toEqual([]);
    const named = await IssuerStore.open(stateDir, baseFile, IDENTITY, true);
    await expect(named.readBaseIssuance(1)).rejects.toThrow(
      /ISSUER_BASE_ISSUANCE_FILE\) is missing/,
    );
  });

  it("keeps spent nonces across a reopen until they are stale", async () => {
    const first = await IssuerStore.open(stateDir, baseFile, IDENTITY);
    first.spendNonce(NONCE, 1_000);
    const second = await IssuerStore.open(stateDir, baseFile, IDENTITY);
    expect(second.hasNonce(NONCE)).toBe(true);
    second.pruneNonces(1_300, 300);
    expect(second.hasNonce(NONCE)).toBe(true);
    second.pruneNonces(1_301, 300);
    expect((await IssuerStore.open(stateDir, baseFile, IDENTITY)).hasNonce(NONCE)).toBe(false);
  });

  it("never judges by a chain time below the highest seen, across a reopen", async () => {
    const store = await IssuerStore.open(stateDir, baseFile, IDENTITY);
    store.spendNonce(NONCE, 1_000);
    // A prune at chain time 1301 forgets the nonce (its request is stale there)...
    store.pruneNonces(1_301, 300);
    expect(store.hasNonce(NONCE)).toBe(false);
    // ...so a lagging RPC answering 1200 must not make that request fresh again.
    expect(store.observeChainTime(1_200)).toBe(1_301);
    expect(isFresh(1_000, store.observeChainTime(1_200))).toBe(false);
    const reopened = await IssuerStore.open(stateDir, baseFile, IDENTITY);
    expect(reopened.observeChainTime(1_200)).toBe(1_301);
    expect(isFresh(1_000, reopened.observeChainTime(1_200))).toBe(false);
    expect(isFresh(1_001, reopened.observeChainTime(1_200))).toBe(true);
  });

  it("commits holders and the publication, and writes the merged issuance", async () => {
    writeFileSync(
      baseFile,
      JSON.stringify({
        providerId: 1,
        credentials: [
          {
            submitter: OPERATOR,
            credentialType: 1,
            credentialAttribute: "1",
            expiryTimestamp: 9_000,
          },
          {
            submitter: HOLDER,
            credentialType: 4,
            credentialAttribute: "9",
            expiryTimestamp: 9_000,
          },
        ],
      }),
    );
    const store = await IssuerStore.open(stateDir, baseFile, IDENTITY);
    const holders = [
      holder(HOLDER, 5_000),
      holder("0x14dC79964da2C08b23698B3D3cc7Ca32193d9955", 50),
    ];
    const issuance = store.merge(await store.readBaseIssuance(1), holders, 1_000);
    // The issued credential replaces the operator's entry in place; the expired one is dropped.
    expect(issuance.credentials).toEqual([
      { submitter: OPERATOR, credentialType: 1, credentialAttribute: "1", expiryTimestamp: 9_000 },
      { submitter: HOLDER, credentialType: 1, credentialAttribute: "1", expiryTimestamp: 5_000 },
    ]);
    store.commitPublication({
      holders,
      epoch: 7n,
      issuance,
      publication: {
        epoch: "7",
        root: ROOT,
        cid: "cid",
        tx: TX,
        notBefore: 1,
        notAfter: 2,
        publishedAt: 3,
        credentials: 2,
      },
    });
    const reopened = await IssuerStore.open(stateDir, baseFile, IDENTITY);
    expect(reopened.lastEpoch).toBe(7n);
    expect(reopened.lastPublication?.root).toBe(ROOT);
    expect(reopened.holders).toEqual(holders);
    const exported = join(stateDir, "issuer/issuance.json");
    expect(IssuanceSchema.parse(JSON.parse(readFileSync(exported, "utf8")))).toEqual(issuance);
    expect(statSync(exported).mode & 0o777).toBe(0o600);
    expect(statSync(join(stateDir, "issuer")).mode & 0o777).toBe(0o700);
  });

  it("refuses state written for another deployment", async () => {
    await IssuerStore.open(stateDir, baseFile, IDENTITY);
    await expect(
      IssuerStore.open(stateDir, baseFile, { ...IDENTITY, chainId: 11155111 }),
    ).rejects.toThrow(StateError);
  });

  it("refuses a corrupt nonce file instead of forgetting spent nonces", async () => {
    await IssuerStore.open(stateDir, baseFile, IDENTITY);
    writeFileSync(join(stateDir, "issuer/nonces.json"), "{");
    await expect(IssuerStore.open(stateDir, baseFile, IDENTITY)).rejects.toThrow(/not JSON/);
  });

  it("refuses an operator issuance file for another provider", async () => {
    writeFileSync(baseFile, JSON.stringify({ providerId: 2, credentials: [] }));
    const store = await IssuerStore.open(stateDir, baseFile, IDENTITY);
    await expect(store.readBaseIssuance(1)).rejects.toThrow(/provider 2/);
  });
});
