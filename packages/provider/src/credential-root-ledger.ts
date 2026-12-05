/**
 * Replay ledger for credential-root publication signing.
 *
 * `signCredentialRootOnce` signs each EIP-712 `CredentialRootPublication`
 * digest at most once per ledger: it reserves the digest durably before the
 * custody call and refuses any later request for the same digest, including
 * after a restart. A different window (`notBefore` / `notAfter`), root, CID,
 * provider, chain or Oracle is a different digest and signs normally.
 *
 * Reserve-before-sign means a crash between reservation and commit leaves the
 * digest reserved: the request is refused until the operator removes the
 * record (daemon README "Runbooks"). A custody failure releases the
 * reservation, so a retry after a transient HSM error is allowed.
 *
 * Expired windows are refused before reservation, so a record whose
 * `notAfter` has passed guards nothing and `FileCredentialRootLedger.prune`
 * may delete it: the ledger holds at most the digests whose windows are still
 * open.
 *
 * Ledger failures surface as `CredentialRootLedgerError` (with the stage that
 * failed), distinct from custody failures, which propagate unchanged.
 */

import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import {
  credentialRootRequestDigest,
  signCredentialRootDigest,
  type SignCredentialRootRequest,
  type SignCredentialRootResult,
} from "./credential-root-signer.js";
import { cidHash } from "./eip712.js";
import type { DigestSigner } from "./keystore.js";
import { bytesToHex } from "./pedersen.js";

type Hex = `0x${string}`;

const HEX32 = /^0x[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DECIMAL = /^(0|[1-9]\d*)$/;

const hex32 = z.string().regex(HEX32, "expected lowercase 0x-prefixed 32-byte hex");
const decimal = z.string().regex(DECIMAL, "expected a decimal integer string");

/** What is reserved for one credential-root digest before custody signs it. */
export const CredentialRootLedgerEntrySchema = z
  .object({
    digest: hex32,
    chainId: decimal,
    oracleAddress: z.string().regex(ADDRESS),
    providerId: decimal,
    root: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    cidHash: hex32,
    notBefore: decimal,
    notAfter: decimal,
  })
  .strict();

export type CredentialRootLedgerEntry = z.infer<typeof CredentialRootLedgerEntrySchema>;

/** The signature released for a reserved digest. */
export const CredentialRootLedgerCommitSchema = z
  .object({
    signature: z.string().regex(/^0x[0-9a-f]{130}$/),
    signer: z.string().regex(ADDRESS),
  })
  .strict();

export type CredentialRootLedgerCommit = z.infer<typeof CredentialRootLedgerCommitSchema>;

/**
 * Durable, at-most-once record of signed credential-root digests.
 *
 * `reserve` MUST be atomic across every process sharing the storage and
 * durable before it resolves `true`; it resolves `false` when any record for
 * the digest exists. Records MUST persist across restarts for at least as
 * long as their `notAfter` lies in the future.
 */
export interface CredentialRootLedger {
  /** Atomically create the record for `entry.digest`; `false` if one already exists. */
  reserve(entry: CredentialRootLedgerEntry): Promise<boolean>;
  /** Mark a reserved digest signed, before the signature is released. */
  commit(digest: Hex, signed: CredentialRootLedgerCommit): Promise<void>;
  /** Drop a reservation whose custody call failed (no signature exists). */
  release(digest: Hex): Promise<void>;
}

/** A credential-root digest this ledger has already reserved or signed. */
export class CredentialRootReplayError extends Error {
  readonly digest: Hex;
  constructor(digest: Hex) {
    super(`credential-root digest ${digest} was already signed or reserved`);
    this.name = "CredentialRootReplayError";
    this.digest = digest;
  }
}

/** The ledger stage that failed. */
export type CredentialRootLedgerStage = "reserve" | "commit" | "release";

/**
 * A ledger operation failed (storage I/O, a corrupt record, a broken
 * implementation). Distinct from custody failures. After a `commit` failure
 * custody did sign, but the signature is withheld and the digest stays
 * reserved.
 */
export class CredentialRootLedgerError extends Error {
  readonly stage: CredentialRootLedgerStage;
  readonly digest: Hex;
  constructor(stage: CredentialRootLedgerStage, digest: Hex, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`credential-root ledger ${stage} failed for ${digest}: ${detail}`, { cause });
    this.name = "CredentialRootLedgerError";
    this.stage = stage;
    this.digest = digest;
  }
}

/**
 * A ledger record exists but is not a complete, valid record for its digest.
 * It still blocks signing (fail closed); an operator must inspect it (daemon
 * README "Runbooks").
 */
export class CredentialRootLedgerCorruptError extends Error {
  readonly digest: Hex;
  constructor(digest: Hex, detail: string, cause?: unknown) {
    super(`credential-root ledger record ${digest} ${detail}`, { cause });
    this.name = "CredentialRootLedgerCorruptError";
    this.digest = digest;
  }
}

/** A window whose `notAfter` is not in the future; never reserved or signed. */
export class CredentialRootWindowExpiredError extends Error {
  readonly notAfter: bigint;
  constructor(notAfter: bigint) {
    super(`credential-root window expired at ${notAfter.toString()}`);
    this.name = "CredentialRootWindowExpiredError";
    this.notAfter = notAfter;
  }
}

async function ledgerStage<T>(
  stage: CredentialRootLedgerStage,
  digest: Hex,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw new CredentialRootLedgerError(stage, digest, err);
  }
}

export interface SignCredentialRootOnceOptions {
  /** Clock in unix seconds for the expiry check. Default: the system clock. */
  now?: () => number;
}

/**
 * Sign a `CredentialRootPublication` at most once per ledger.
 *
 * Throws `CredentialRootWindowExpiredError` for a window whose `notAfter` is
 * not in the future, and `CredentialRootReplayError` without calling custody
 * when the digest is already recorded. A custody failure releases the
 * reservation and rethrows unchanged; every ledger failure throws
 * `CredentialRootLedgerError`. A commit failure leaves the digest reserved
 * (the signature is never released unrecorded).
 */
export async function signCredentialRootOnce(
  signer: DigestSigner,
  ledger: CredentialRootLedger,
  req: SignCredentialRootRequest,
  options: SignCredentialRootOnceOptions = {},
): Promise<SignCredentialRootResult> {
  const now = options.now ?? nowSeconds;
  if (req.notAfter <= BigInt(now())) {
    throw new CredentialRootWindowExpiredError(req.notAfter);
  }
  const digest = credentialRootRequestDigest(req);
  const digestHex = bytesToHex(digest);
  const entry = CredentialRootLedgerEntrySchema.parse({
    digest: digestHex,
    chainId: req.chainId.toString(),
    oracleAddress: req.oracleAddress,
    providerId: req.providerId.toString(),
    root: req.root,
    cidHash: cidHash(req.cid),
    notBefore: req.notBefore.toString(),
    notAfter: req.notAfter.toString(),
  });

  const reserved = await ledgerStage("reserve", digestHex, async () => {
    const value: unknown = await ledger.reserve(entry);
    if (typeof value !== "boolean") {
      throw new Error("credential-root ledger returned invalid reservation metadata");
    }
    return value;
  });
  if (!reserved) throw new CredentialRootReplayError(digestHex);

  let result: SignCredentialRootResult;
  try {
    result = await signCredentialRootDigest(signer, digest);
  } catch (err) {
    try {
      await ledger.release(digestHex);
    } catch (releaseErr) {
      throw new CredentialRootLedgerError(
        "release",
        digestHex,
        new AggregateError(
          [err, releaseErr],
          "credential-root signing failed and its ledger reservation was not released",
        ),
      );
    }
    throw err;
  }
  await ledgerStage("commit", digestHex, () =>
    ledger.commit(digestHex, {
      signature: bytesToHex(result.signature),
      signer: result.signer,
    }),
  );
  return result;
}

const ReservedRecordSchema = CredentialRootLedgerEntrySchema.extend({
  version: z.literal(1),
  state: z.literal("reserved"),
  reservedAt: z.number().int().nonnegative(),
}).strict();

const SignedRecordSchema = ReservedRecordSchema.extend({
  state: z.literal("signed"),
  signedAt: z.number().int().nonnegative(),
  ...CredentialRootLedgerCommitSchema.shape,
}).strict();

/** One file in a `FileCredentialRootLedger` directory. */
export const CredentialRootLedgerRecordSchema = z.discriminatedUnion("state", [
  ReservedRecordSchema,
  SignedRecordSchema,
]);

export type CredentialRootLedgerRecord = z.infer<typeof CredentialRootLedgerRecordSchema>;

function isErrnoCode(err: unknown, code: string): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === code;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

const RECORD_FILE = /^([0-9a-f]{64})\.json$/;
const TEMPORARY_FILE = /^\.[0-9a-f]{64}\.[0-9a-f-]{36}\.tmp$/;

/** Temporary files younger than this may belong to an in-flight write; prune leaves them. */
const ORPHAN_MIN_AGE_MS = 60_000;

/** What one `FileCredentialRootLedger.prune` pass did. */
export interface CredentialRootLedgerPruneResult {
  /** Records removed because their `notAfter` had passed. */
  readonly expired: number;
  /** Orphaned temporary files (from a crash mid-write) removed. */
  readonly orphans: number;
  /** Digests whose record is corrupt; kept (they still block signing). */
  readonly corrupt: readonly Hex[];
}

/**
 * `CredentialRootLedger` over one directory on a local filesystem: one
 * `<digest>.json` file per digest. Every record is written in full to a
 * temporary file and fsynced before it becomes visible: `reserve` hard-links
 * it into place (`link` fails atomically if the record exists, across
 * processes on one host and filesystem), `commit` renames over it; both fsync
 * the directory. A crash therefore never leaves an empty or partial record,
 * only an orphaned temporary file, which `prune` removes; a record that is
 * nevertheless incomplete or invalid is refused as corrupt, never reclaimed.
 *
 * Not for network filesystems whose `link` is not atomic; run one daemon per
 * ledger directory, or implement `CredentialRootLedger` over a transactional
 * store. `prune` deletes records whose `notAfter` has passed
 * (`signCredentialRootOnce` refuses those windows), bounding the directory
 * to the windows still open.
 */
export class FileCredentialRootLedger implements CredentialRootLedger {
  readonly directory: string;

  private constructor(directory: string) {
    this.directory = directory;
  }

  /**
   * Open (creating with mode 0700 if absent) a ledger directory. Refuses a
   * symlink, a non-directory, or a directory writable by group or others.
   */
  static async open(directory: string): Promise<FileCredentialRootLedger> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const stats = await lstat(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error(`credential-root ledger ${directory} must be a directory, not a symlink`);
    }
    if ((stats.mode & 0o022) !== 0) {
      throw new Error(
        `credential-root ledger ${directory} is writable by group or others (mode ${(stats.mode & 0o777).toString(8)})`,
      );
    }
    return new FileCredentialRootLedger(directory);
  }

  async reserve(entry: CredentialRootLedgerEntry): Promise<boolean> {
    const parsed = CredentialRootLedgerEntrySchema.parse(entry);
    const digest = parsed.digest as Hex;
    const record: CredentialRootLedgerRecord = {
      version: 1,
      state: "reserved",
      ...parsed,
      reservedAt: nowSeconds(),
    };
    const target = this.pathFor(digest);
    const temporary = await this.writeTemporary(digest, record);
    let created: boolean;
    try {
      await link(temporary, target);
      created = true;
    } catch (err) {
      if (!isErrnoCode(err, "EEXIST")) throw err;
      created = false;
    } finally {
      await unlink(temporary);
    }
    await this.syncDirectory();
    if (created) return true;
    // Records only ever appear complete, so an existing one must validate.
    await this.lookup(digest);
    return false;
  }

  async commit(digest: Hex, signed: CredentialRootLedgerCommit): Promise<void> {
    const commit = CredentialRootLedgerCommitSchema.parse(signed);
    const existing = await this.lookup(digest);
    if (existing?.state !== "reserved") {
      throw new Error(`credential-root digest ${digest} has no reservation to commit`);
    }
    const record: CredentialRootLedgerRecord = {
      ...existing,
      state: "signed",
      signedAt: nowSeconds(),
      ...commit,
    };
    const temporary = await this.writeTemporary(digest, record);
    await rename(temporary, this.pathFor(digest));
    await this.syncDirectory();
  }

  async release(digest: Hex): Promise<void> {
    const existing = await this.lookup(digest);
    if (existing?.state !== "reserved") {
      throw new Error(`credential-root digest ${digest} has no reservation to release`);
    }
    await unlink(this.pathFor(digest));
    await this.syncDirectory();
  }

  /**
   * The validated record for `digest`, or `undefined`. A record that is empty,
   * partial, invalid or names another digest throws
   * `CredentialRootLedgerCorruptError`.
   */
  async lookup(digest: Hex): Promise<CredentialRootLedgerRecord | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.pathFor(digest), "utf8");
    } catch (err) {
      if (isErrnoCode(err, "ENOENT")) return undefined;
      throw err;
    }
    if (raw === "") throw new CredentialRootLedgerCorruptError(digest, "is empty");
    if (!raw.endsWith("\n")) {
      throw new CredentialRootLedgerCorruptError(digest, "is truncated");
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (cause) {
      throw new CredentialRootLedgerCorruptError(digest, "is not JSON", cause);
    }
    const parsed = CredentialRootLedgerRecordSchema.safeParse(json);
    if (!parsed.success) {
      throw new CredentialRootLedgerCorruptError(digest, "is not a valid record", parsed.error);
    }
    if (parsed.data.digest !== digest) {
      throw new CredentialRootLedgerCorruptError(digest, `names digest ${parsed.data.digest}`);
    }
    return parsed.data;
  }

  /**
   * Delete records whose `notAfter` is at or before `now` (unix seconds) and
   * temporary files orphaned by a crash. Corrupt records are kept and
   * reported. Safe while the ledger is in use: an expired window can no longer
   * be reserved, and a commit whose record was pruned mid-sign fails closed.
   */
  async prune(now: number = nowSeconds()): Promise<CredentialRootLedgerPruneResult> {
    let expired = 0;
    let orphans = 0;
    const corrupt: Hex[] = [];
    for (const name of await readdir(this.directory)) {
      const path = join(this.directory, name);
      if (TEMPORARY_FILE.test(name)) {
        const stats = await lstat(path).catch((err: unknown) => {
          if (isErrnoCode(err, "ENOENT")) return undefined;
          throw err;
        });
        if (stats !== undefined && Date.now() - stats.mtimeMs >= ORPHAN_MIN_AGE_MS) {
          await unlinkIfPresent(path);
          orphans += 1;
        }
        continue;
      }
      const match = RECORD_FILE.exec(name);
      if (match === null) continue;
      const digest = `0x${match[1]}` as Hex;
      let record: CredentialRootLedgerRecord | undefined;
      try {
        record = await this.lookup(digest);
      } catch (err) {
        if (!(err instanceof CredentialRootLedgerCorruptError)) throw err;
        corrupt.push(digest);
        continue;
      }
      if (record !== undefined && BigInt(record.notAfter) <= BigInt(now)) {
        await unlinkIfPresent(path);
        expired += 1;
      }
    }
    if (expired + orphans > 0) await this.syncDirectory();
    return { expired, orphans, corrupt };
  }

  private pathFor(digest: string): string {
    if (!HEX32.test(digest)) {
      throw new Error(`credential-root digest must be lowercase 0x-prefixed 32-byte hex`);
    }
    return join(this.directory, `${digest.slice(2)}.json`);
  }

  /** Write `record` in full to a fresh owner-only temporary file and fsync it. */
  private async writeTemporary(digest: Hex, record: CredentialRootLedgerRecord): Promise<string> {
    const temporary = join(this.directory, `.${digest.slice(2)}.${randomUUID()}.tmp`);
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(record)}\n`);
      await handle.sync();
    } catch (err) {
      await handle.close();
      await unlinkIfPresent(temporary);
      throw err;
    }
    await handle.close();
    return temporary;
  }

  private async syncDirectory(): Promise<void> {
    const handle = await open(this.directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err) {
    if (!isErrnoCode(err, "ENOENT")) throw err;
  }
}
