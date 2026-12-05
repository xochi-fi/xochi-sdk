/**
 * Persistent credential-root replay ledger: at-most-once signing per EIP-712
 * digest, durable across ledger instances (restarts), on a real filesystem.
 */

import { describe, it, expect, afterAll } from "vitest";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recoverAddress } from "viem";
import { privateKeyToAddress } from "viem/accounts";

import {
  CredentialRootReplayError,
  FileCredentialRootLedger,
  RawPrivateKeyLoader,
  credentialRootRequestDigest,
  bytesToHex,
  loadLocalSigner,
  signCredentialRootOnce,
  type CredentialRootLedger,
  type DigestSigner,
  type SignCredentialRootRequest,
} from "../src/index.js";
import { TEST_PRIVATE_KEY } from "./helpers.js";

const ROOT_DIR = mkdtempSync(join(tmpdir(), "xochi-credential-root-ledger-"));
const TEST_ADDRESS = privateKeyToAddress(bytesToHex(TEST_PRIVATE_KEY));

afterAll(() => {
  rmSync(ROOT_DIR, { recursive: true, force: true });
});

function ledgerDir(): string {
  return mkdtempSync(join(ROOT_DIR, "ledger-"));
}

const REQUEST: SignCredentialRootRequest = {
  chainId: 84532n,
  oracleAddress: "0x1234567890123456789012345678901234567890",
  providerId: 7n,
  root: `0x${"cd".repeat(32)}`,
  cid: "ipfs://Qm-ledger",
  notBefore: 1_790_000_000n,
  notAfter: 1_790_003_600n,
};

/** Counts custody calls around a real local key. */
async function countingSigner(): Promise<{ signer: DigestSigner; calls: () => number }> {
  const local = await loadLocalSigner(new RawPrivateKeyLoader(TEST_PRIVATE_KEY, "ledger-test"));
  let calls = 0;
  return {
    signer: {
      label: local.label,
      publicKeyX: local.publicKeyX,
      publicKeyY: local.publicKeyY,
      async signDigest(digest) {
        calls += 1;
        return local.signDigest(digest);
      },
    },
    calls: () => calls,
  };
}

describe("signCredentialRootOnce over FileCredentialRootLedger", () => {
  it("signs once, then refuses the same digest from a reopened ledger", async () => {
    const directory = ledgerDir();
    const { signer, calls } = await countingSigner();

    const first = await signCredentialRootOnce(
      signer,
      await FileCredentialRootLedger.open(directory),
      REQUEST,
    );
    expect(
      await recoverAddress({
        hash: bytesToHex(first.digest),
        signature: bytesToHex(first.signature),
      }),
    ).toBe(TEST_ADDRESS);

    const reopened = await FileCredentialRootLedger.open(directory);
    const replay = signCredentialRootOnce(signer, reopened, REQUEST);
    await expect(replay).rejects.toBeInstanceOf(CredentialRootReplayError);
    await expect(replay).rejects.toMatchObject({ digest: bytesToHex(first.digest) });
    expect(calls()).toBe(1);

    const record = await reopened.lookup(bytesToHex(first.digest));
    expect(record).toMatchObject({
      version: 1,
      state: "signed",
      chainId: "84532",
      providerId: "7",
      notBefore: "1790000000",
      notAfter: "1790003600",
      signature: bytesToHex(first.signature),
      signer: first.signer,
    });
  });

  it("treats a new window, chain or Oracle as a new digest", async () => {
    const ledger = await FileCredentialRootLedger.open(ledgerDir());
    const { signer } = await countingSigner();
    await signCredentialRootOnce(signer, ledger, REQUEST);
    await signCredentialRootOnce(signer, ledger, { ...REQUEST, notAfter: REQUEST.notAfter + 1n });
    await signCredentialRootOnce(signer, ledger, { ...REQUEST, chainId: 11155111n });
    await signCredentialRootOnce(signer, ledger, {
      ...REQUEST,
      oracleAddress: "0x0000000000000000000000000000000000000001",
    });
  });

  it("lets exactly one of two concurrent ledgers on one directory sign", async () => {
    const directory = ledgerDir();
    const { signer, calls } = await countingSigner();
    const outcomes = await Promise.allSettled([
      signCredentialRootOnce(signer, await FileCredentialRootLedger.open(directory), REQUEST),
      signCredentialRootOnce(signer, await FileCredentialRootLedger.open(directory), REQUEST),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const refused = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
    );
    expect(refused).toHaveLength(1);
    expect(refused[0]?.reason).toBeInstanceOf(CredentialRootReplayError);
    expect(calls()).toBe(1);
  });

  it("releases the reservation when custody fails", async () => {
    const directory = ledgerDir();
    const ledger = await FileCredentialRootLedger.open(directory);
    const { signer } = await countingSigner();
    const failing: DigestSigner = {
      label: signer.label,
      publicKeyX: signer.publicKeyX,
      publicKeyY: signer.publicKeyY,
      signDigest: async () => {
        throw new Error("HSM unavailable");
      },
    };
    await expect(signCredentialRootOnce(failing, ledger, REQUEST)).rejects.toThrow(
      "HSM unavailable",
    );
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST));
    expect(await ledger.lookup(digest)).toBeUndefined();
    await expect(signCredentialRootOnce(signer, ledger, REQUEST)).resolves.toMatchObject({
      signer: TEST_ADDRESS.toLowerCase(),
    });
  });

  it("keeps the digest reserved and releases no signature when commit fails", async () => {
    const inner = await FileCredentialRootLedger.open(ledgerDir());
    const failingCommit: CredentialRootLedger = {
      reserve: (entry) => inner.reserve(entry),
      release: (digest) => inner.release(digest),
      commit: async () => {
        throw new Error("disk full");
      },
    };
    const { signer } = await countingSigner();
    await expect(signCredentialRootOnce(signer, failingCommit, REQUEST)).rejects.toThrow(
      "disk full",
    );
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST));
    expect(await inner.lookup(digest)).toMatchObject({ state: "reserved" });
    await expect(signCredentialRootOnce(signer, inner, REQUEST)).rejects.toBeInstanceOf(
      CredentialRootReplayError,
    );
  });

  it("refuses a ledger that does not return a boolean reservation", async () => {
    const { signer, calls } = await countingSigner();
    const broken = {
      reserve: async () => "yes",
      commit: async () => undefined,
      release: async () => undefined,
    } as unknown as CredentialRootLedger;
    await expect(signCredentialRootOnce(signer, broken, REQUEST)).rejects.toThrow(
      /invalid reservation metadata/,
    );
    expect(calls()).toBe(0);
  });
});

describe("FileCredentialRootLedger storage", () => {
  it("writes owner-only record files", async () => {
    const directory = ledgerDir();
    const { signer } = await countingSigner();
    const result = await signCredentialRootOnce(
      signer,
      await FileCredentialRootLedger.open(directory),
      REQUEST,
    );
    const path = join(directory, `${bytesToHex(result.digest).slice(2)}.json`);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ state: "signed" });
  });

  it("fails closed on a corrupt or mislabelled record", async () => {
    const directory = ledgerDir();
    const ledger = await FileCredentialRootLedger.open(directory);
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST));
    const path = join(directory, `${digest.slice(2)}.json`);
    writeFileSync(path, "{not json", { mode: 0o600 });
    await expect(ledger.lookup(digest)).rejects.toThrow(/not JSON/);
    writeFileSync(path, JSON.stringify({ version: 1, state: "signed" }), { mode: 0o600 });
    await expect(ledger.lookup(digest)).rejects.toThrow();
    // An unreadable record still blocks signing: reservation is by existence.
    const { signer, calls } = await countingSigner();
    await expect(signCredentialRootOnce(signer, ledger, REQUEST)).rejects.toBeInstanceOf(
      CredentialRootReplayError,
    );
    expect(calls()).toBe(0);
  });

  it("refuses to commit or release a digest it never reserved", async () => {
    const ledger = await FileCredentialRootLedger.open(ledgerDir());
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST));
    await expect(ledger.release(digest)).rejects.toThrow(/no reservation to release/);
    await expect(
      ledger.commit(digest, { signature: `0x${"11".repeat(65)}`, signer: TEST_ADDRESS }),
    ).rejects.toThrow(/no reservation to commit/);
    await expect(ledger.lookup("0xABC" as `0x${string}`)).rejects.toThrow(/32-byte hex/);
  });

  it("refuses a symlinked or group-writable directory", async () => {
    const target = ledgerDir();
    const link = join(ROOT_DIR, "ledger-link");
    symlinkSync(target, link);
    await expect(FileCredentialRootLedger.open(link)).rejects.toThrow(/not a symlink/);

    const shared = join(ROOT_DIR, "ledger-shared");
    mkdirSync(shared);
    chmodSync(shared, 0o770);
    await expect(FileCredentialRootLedger.open(shared)).rejects.toThrow(/writable by group/);
  });
});
