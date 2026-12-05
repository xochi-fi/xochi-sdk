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
 */

import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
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

/**
 * Sign a `CredentialRootPublication` at most once per ledger.
 *
 * Throws `CredentialRootReplayError` without calling custody when the digest
 * is already recorded. A custody failure releases the reservation and
 * rethrows; a commit failure rethrows and leaves the digest reserved (the
 * signature is never released unrecorded).
 */
export async function signCredentialRootOnce(
  signer: DigestSigner,
  ledger: CredentialRootLedger,
  req: SignCredentialRootRequest,
): Promise<SignCredentialRootResult> {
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

  const reserved: unknown = await ledger.reserve(entry);
  if (typeof reserved !== "boolean") {
    throw new Error("credential-root ledger returned invalid reservation metadata");
  }
  if (!reserved) throw new CredentialRootReplayError(digestHex);

  let result: SignCredentialRootResult;
  try {
    result = await signCredentialRootDigest(signer, digest);
  } catch (err) {
    try {
      await ledger.release(digestHex);
    } catch (releaseErr) {
      throw new AggregateError(
        [err, releaseErr],
        "credential-root signing failed and its ledger reservation was not released",
      );
    }
    throw err;
  }
  await ledger.commit(digestHex, {
    signature: bytesToHex(result.signature),
    signer: result.signer,
  });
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

/**
 * `CredentialRootLedger` over one directory on a local filesystem: one
 * `<digest>.json` file per digest, created with `O_CREAT | O_EXCL` (atomic
 * across processes on the same host and filesystem) and fsynced with its
 * directory before `reserve` resolves. Commits replace the file by rename.
 *
 * Not for network filesystems whose exclusive create is not atomic; run one
 * daemon per ledger directory, or implement `CredentialRootLedger` over a
 * transactional store. Records are never pruned automatically; one whose
 * `notAfter` has passed can be archived (the daemon refuses expired windows).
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
    const record: CredentialRootLedgerRecord = {
      version: 1,
      state: "reserved",
      ...parsed,
      reservedAt: nowSeconds(),
    };
    let handle;
    try {
      handle = await open(this.pathFor(parsed.digest), "wx", 0o600);
    } catch (err) {
      if (isErrnoCode(err, "EEXIST")) return false;
      throw err;
    }
    try {
      await handle.writeFile(`${JSON.stringify(record)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await this.syncDirectory();
    return true;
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
    const target = this.pathFor(digest);
    const temporary = `${target}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(record)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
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

  /** The validated record for `digest`, or `undefined`. A corrupt record throws. */
  async lookup(digest: Hex): Promise<CredentialRootLedgerRecord | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.pathFor(digest), "utf8");
    } catch (err) {
      if (isErrnoCode(err, "ENOENT")) return undefined;
      throw err;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (cause) {
      throw new Error(`credential-root ledger record ${digest} is not JSON`, { cause });
    }
    const record = CredentialRootLedgerRecordSchema.parse(json);
    if (record.digest !== digest) {
      throw new Error(`credential-root ledger record ${digest} names digest ${record.digest}`);
    }
    return record;
  }

  private pathFor(digest: string): string {
    if (!HEX32.test(digest)) {
      throw new Error(`credential-root digest must be lowercase 0x-prefixed 32-byte hex`);
    }
    return join(this.directory, `${digest.slice(2)}.json`);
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
