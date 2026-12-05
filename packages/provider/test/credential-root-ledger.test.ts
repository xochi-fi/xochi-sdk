/**
 * Persistent credential-root replay ledger: at-most-once signing per EIP-712
 * digest, durable across ledger instances (restarts), on a real filesystem.
 */

import { describe, it, expect, afterAll } from "vitest";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recoverAddress } from "viem";
import { privateKeyToAddress } from "viem/accounts";

import {
  CredentialRootLedgerCorruptError,
  CredentialRootLedgerError,
  CredentialRootReplayError,
  CredentialRootWindowExpiredError,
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

/** Fixed clock inside REQUEST's window: `signCredentialRootOnce` refuses expired windows. */
const NOW_SECONDS = 1_790_000_100;

function signAt(
  signer: DigestSigner,
  ledger: CredentialRootLedger,
  req: SignCredentialRootRequest,
): ReturnType<typeof signCredentialRootOnce> {
  return signCredentialRootOnce(signer, ledger, req, { now: () => NOW_SECONDS });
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

    const first = await signAt(signer, await FileCredentialRootLedger.open(directory), REQUEST);
    expect(
      await recoverAddress({
        hash: bytesToHex(first.digest),
        signature: bytesToHex(first.signature),
      }),
    ).toBe(TEST_ADDRESS);

    const reopened = await FileCredentialRootLedger.open(directory);
    const replay = signAt(signer, reopened, REQUEST);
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
    await signAt(signer, ledger, REQUEST);
    await signAt(signer, ledger, { ...REQUEST, notAfter: REQUEST.notAfter + 1n });
    await signAt(signer, ledger, { ...REQUEST, chainId: 11155111n });
    await signAt(signer, ledger, {
      ...REQUEST,
      oracleAddress: "0x0000000000000000000000000000000000000001",
    });
  });

  it("lets exactly one of two concurrent ledgers on one directory sign", async () => {
    const directory = ledgerDir();
    const { signer, calls } = await countingSigner();
    const outcomes = await Promise.allSettled([
      signAt(signer, await FileCredentialRootLedger.open(directory), REQUEST),
      signAt(signer, await FileCredentialRootLedger.open(directory), REQUEST),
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
    await expect(signAt(failing, ledger, REQUEST)).rejects.toThrow("HSM unavailable");
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST));
    expect(await ledger.lookup(digest)).toBeUndefined();
    await expect(signAt(signer, ledger, REQUEST)).resolves.toMatchObject({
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
    await expect(signAt(signer, failingCommit, REQUEST)).rejects.toThrow("disk full");
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST));
    expect(await inner.lookup(digest)).toMatchObject({ state: "reserved" });
    await expect(signAt(signer, inner, REQUEST)).rejects.toBeInstanceOf(CredentialRootReplayError);
  });

  it("refuses a ledger that does not return a boolean reservation", async () => {
    const { signer, calls } = await countingSigner();
    const broken = {
      reserve: async () => "yes",
      commit: async () => undefined,
      release: async () => undefined,
    } as unknown as CredentialRootLedger;
    await expect(signAt(signer, broken, REQUEST)).rejects.toThrow(/invalid reservation metadata/);
    expect(calls()).toBe(0);
  });
});

describe("FileCredentialRootLedger storage", () => {
  it("writes owner-only record files", async () => {
    const directory = ledgerDir();
    const { signer } = await countingSigner();
    const result = await signAt(signer, await FileCredentialRootLedger.open(directory), REQUEST);
    const path = join(directory, `${bytesToHex(result.digest).slice(2)}.json`);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ state: "signed" });
  });

  it("fails closed on a corrupt or mislabelled record", async () => {
    const directory = ledgerDir();
    const ledger = await FileCredentialRootLedger.open(directory);
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST));
    const path = join(directory, `${digest.slice(2)}.json`);
    writeFileSync(path, "{not json\n", { mode: 0o600 });
    await expect(ledger.lookup(digest)).rejects.toThrow(/not JSON/);
    writeFileSync(path, `${JSON.stringify({ version: 1, state: "signed" })}\n`, { mode: 0o600 });
    await expect(ledger.lookup(digest)).rejects.toBeInstanceOf(CredentialRootLedgerCorruptError);
    // A corrupt record still blocks signing, as a ledger failure rather than a replay.
    const { signer, calls } = await countingSigner();
    const refused = await signAt(signer, ledger, REQUEST).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(CredentialRootLedgerError);
    expect(refused).toMatchObject({ stage: "reserve", digest });
    expect((refused as Error).cause).toBeInstanceOf(CredentialRootLedgerCorruptError);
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

  it("refuses an empty or truncated record left behind, deterministically and without custody", async () => {
    const directory = ledgerDir();
    const ledger = await FileCredentialRootLedger.open(directory);
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST));
    const path = join(directory, `${digest.slice(2)}.json`);
    const { signer, calls } = await countingSigner();

    for (const [contents, detail] of [
      ["", /is empty/],
      ['{"version":1,"state":"res', /is truncated/],
    ] as const) {
      writeFileSync(path, contents, { mode: 0o600 });
      await expect(ledger.lookup(digest)).rejects.toThrow(detail);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const refused = await signAt(signer, ledger, REQUEST).catch((err: unknown) => err);
        expect(refused).toBeInstanceOf(CredentialRootLedgerError);
        expect(refused).toMatchObject({ stage: "reserve" });
        expect((refused as Error).cause).toBeInstanceOf(CredentialRootLedgerCorruptError);
      }
      // Never reclaimed: the torn record is still there, byte for byte.
      expect(await readFile(path, "utf8")).toBe(contents);
    }
    expect(calls()).toBe(0);
    // Prune reports it and keeps it; removing it (the runbook) lets the digest sign.
    expect(await ledger.prune(NOW_SECONDS)).toMatchObject({ corrupt: [digest], expired: 0 });
    rmSync(path);
    await expect(signAt(signer, ledger, REQUEST)).resolves.toMatchObject({
      signer: TEST_ADDRESS.toLowerCase(),
    });
  });

  it("only ever exposes complete records: a reservation leaves no temporary files", async () => {
    const directory = ledgerDir();
    const ledger = await FileCredentialRootLedger.open(directory);
    const { signer } = await countingSigner();
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        signAt(signer, ledger, { ...REQUEST, notAfter: REQUEST.notAfter + BigInt(index) }),
      ),
    );
    const names = readdirSync(directory);
    expect(names).toHaveLength(8);
    expect(names.every((name) => /^[0-9a-f]{64}\.json$/.test(name))).toBe(true);
  });

  it("removes orphaned temporary files from a crashed write, but not fresh ones", async () => {
    const directory = ledgerDir();
    const ledger = await FileCredentialRootLedger.open(directory);
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST)).slice(2);
    const old = join(directory, `.${digest}.00000000-0000-4000-8000-000000000000.tmp`);
    const fresh = join(directory, `.${digest}.00000000-0000-4000-8000-000000000001.tmp`);
    writeFileSync(old, '{"version":1', { mode: 0o600 });
    writeFileSync(fresh, '{"version":1', { mode: 0o600 });
    const hourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(old, hourAgo, hourAgo);
    expect(await ledger.prune(NOW_SECONDS)).toEqual({ expired: 0, orphans: 1, corrupt: [] });
    expect(readdirSync(directory)).toEqual([fresh.slice(directory.length + 1)]);
    // An orphan never blocks its digest.
    const { signer } = await countingSigner();
    await expect(signAt(signer, ledger, REQUEST)).resolves.toBeDefined();
  });
});

describe("FileCredentialRootLedger retention", () => {
  it("prunes records whose window has passed and keeps open ones", async () => {
    const directory = ledgerDir();
    const ledger = await FileCredentialRootLedger.open(directory);
    const { signer } = await countingSigner();
    const short = await signAt(signer, ledger, REQUEST);
    const long = await signAt(signer, ledger, { ...REQUEST, notAfter: REQUEST.notAfter + 7200n });

    // Nothing has expired yet.
    expect(await ledger.prune(NOW_SECONDS)).toEqual({ expired: 0, orphans: 0, corrupt: [] });
    // At notAfter the window is closed: the record is pruned, the open one stays.
    expect(await ledger.prune(Number(REQUEST.notAfter))).toEqual({
      expired: 1,
      orphans: 0,
      corrupt: [],
    });
    expect(await ledger.lookup(bytesToHex(short.digest))).toBeUndefined();
    expect(await ledger.lookup(bytesToHex(long.digest))).toMatchObject({ state: "signed" });
    expect(readdirSync(directory)).toHaveLength(1);
  });

  it("refuses an expired window before reserving, so a pruned digest never signs again", async () => {
    const directory = ledgerDir();
    const ledger = await FileCredentialRootLedger.open(directory);
    const { signer, calls } = await countingSigner();
    await signAt(signer, ledger, REQUEST);
    await ledger.prune(Number(REQUEST.notAfter));
    expect(readdirSync(directory)).toHaveLength(0);

    const late = signCredentialRootOnce(signer, ledger, REQUEST, {
      now: () => Number(REQUEST.notAfter),
    });
    await expect(late).rejects.toBeInstanceOf(CredentialRootWindowExpiredError);
    expect(calls()).toBe(1);
    expect(readdirSync(directory)).toHaveLength(0);
  });
});

describe("signCredentialRootOnce ledger failures", () => {
  it("reports reserve, commit and release failures as ledger errors, and custody failures unchanged", async () => {
    const { signer } = await countingSigner();
    const digest = bytesToHex(credentialRootRequestDigest(REQUEST));
    const directory = ledgerDir();
    const inner = await FileCredentialRootLedger.open(directory);

    chmodSync(directory, 0o500);
    try {
      const reserve = await signAt(signer, inner, REQUEST).catch((err: unknown) => err);
      expect(reserve).toBeInstanceOf(CredentialRootLedgerError);
      expect(reserve).toMatchObject({ stage: "reserve", digest });
      expect((reserve as Error).message).toMatch(/EACCES/);
    } finally {
      chmodSync(directory, 0o700);
    }

    const commitFails: CredentialRootLedger = {
      reserve: (entry) => inner.reserve(entry),
      release: (d) => inner.release(d),
      commit: async () => {
        throw new Error("disk full");
      },
    };
    await expect(signAt(signer, commitFails, REQUEST)).rejects.toMatchObject({
      name: "CredentialRootLedgerError",
      stage: "commit",
    });

    const failing: DigestSigner = {
      label: signer.label,
      publicKeyX: signer.publicKeyX,
      publicKeyY: signer.publicKeyY,
      signDigest: async () => {
        throw new Error("HSM unavailable");
      },
    };
    const releaseFails: CredentialRootLedger = {
      reserve: async () => true,
      commit: async () => undefined,
      release: async () => {
        throw new Error("EIO");
      },
    };
    await expect(signAt(failing, releaseFails, REQUEST)).rejects.toMatchObject({
      name: "CredentialRootLedgerError",
      stage: "release",
    });
    const custody = await signAt(
      failing,
      await FileCredentialRootLedger.open(ledgerDir()),
      REQUEST,
    ).catch((err: unknown) => err);
    expect(custody).not.toBeInstanceOf(CredentialRootLedgerError);
    expect((custody as Error).message).toBe("HSM unavailable");
  });
});
