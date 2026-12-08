/**
 * Durable issuer state under `<ISSUER_STATE_DIR>/issuer/` (owner-only, 0700):
 *
 * - `holders.json`: every credential this service issued and the last epoch
 *   and publication, written after each successful publish;
 * - `nonces.json`: accepted request nonces and their `issuedAt`, kept until the
 *   request would be stale (`CREDENTIAL_REQUEST_MAX_AGE_SECONDS`), written
 *   before the request is acted on, so a restart never accepts a replay;
 * - `issuance.json`: the merged issuance (operator file plus issued, unexpired
 *   holders) in ERC-8262 `credential-tree.ts` format, the file the refresh
 *   timer builds each new epoch's tree from;
 * - `log-salt`: the key for pseudonymous holder references in logs.
 *
 * A World ID instance (README "World ID") also keeps, in `holders.json`, its
 * action and the wallets it has issued to through World ID (the only wallets
 * it renews), and its nullifiers in `nullifiers.json` (`world-id/nullifiers.ts`).
 *
 * Every write is a full file written to a temporary name, fsynced, renamed
 * into place and the directory fsynced, so a crash leaves the old or the new
 * file, never a partial one. A file that fails validation stops the service
 * (it never silently starts empty: that would forget spent nonces).
 */

import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, writeSync } from "node:fs";
import { chmod, lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

import { getAddress, type Address, type Hex } from "viem";
import { z } from "zod";

import { IssuanceEntrySchema, IssuanceSchema, type Issuance, type IssuanceEntry } from "./tree.ts";

const STATE_VERSION = 1;

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((value) => getAddress(value));
const bytes32 = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/)
  .transform((value) => value as Hex);
const decimal = z.string().regex(/^(0|[1-9][0-9]*)$/);

const HolderRecordSchema = IssuanceEntrySchema.extend({
  firstIssuedAt: z.number().int().nonnegative(),
  lastIssuedAt: z.number().int().nonnegative(),
  /** Chain time the holder was first seen with a 0x04 attestation; null until then. */
  provedAt: z.number().int().nonnegative().nullable().default(null),
}).strict();

export type HolderRecord = z.output<typeof HolderRecordSchema>;

const PublicationSchema = z
  .object({
    epoch: decimal,
    root: bytes32,
    cid: z.string().min(1),
    tx: bytes32,
    notBefore: z.number().int().nonnegative(),
    notAfter: z.number().int().nonnegative(),
    publishedAt: z.number().int().nonnegative(),
    credentials: z.number().int().positive(),
  })
  .strict();

export type Publication = z.output<typeof PublicationSchema>;

const HoldersFileSchema = z
  .object({
    version: z.literal(STATE_VERSION),
    providerId: z.number().int().positive(),
    chainId: z.number().int().positive(),
    oracle: address,
    lastEpoch: decimal,
    lastPublication: PublicationSchema.nullable(),
    holders: z.array(HolderRecordSchema),
    /**
     * A World ID instance's action and every wallet it issued to through World
     * ID, kept after their credentials expire: these wallets may renew, and a
     * nullifier seen before is accepted again only for one of them.
     */
    worldId: z
      .object({ action: z.string().min(1), holders: z.array(address) })
      .strict()
      .optional(),
  })
  .strict();

type HoldersFile = z.output<typeof HoldersFileSchema>;

const NoncesFileSchema = z
  .object({
    version: z.literal(STATE_VERSION),
    nonces: z.record(bytes32, z.number().int().positive()),
    /** Highest chain time observed; prune and freshness never use an earlier one. */
    chainTimeFloor: z.number().int().nonnegative().default(0),
  })
  .strict();

export class StateError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StateError";
  }
}

/** Write `contents` to `path` atomically (temp file, fsync, rename, directory fsync). */
export function writeFileAtomic(path: string, contents: string, mode = 0o600): void {
  const directory = join(path, "..");
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(temporary, "wx", mode);
  try {
    const buffer = Buffer.from(contents, "utf8");
    let written = 0;
    while (written < buffer.length) {
      written += writeSync(fd, buffer, written, buffer.length - written);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
  const directoryFd = openSync(directory, "r");
  try {
    fsyncSync(directoryFd);
  } finally {
    closeSync(directoryFd);
  }
}

async function readJsonIfPresent(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new StateError(`cannot read ${path}`, { cause: error });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new StateError(`${path} is not JSON`, { cause: error });
  }
}

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown, path: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
    throw new StateError(`${path} is not a valid issuer state file: ${issues.join("; ")}`);
  }
  return parsed.data;
}

export interface StateIdentity {
  providerId: number;
  chainId: number;
  oracle: Address;
}

/** The issuer's durable state. One process owns a state directory. */
export class IssuerStore {
  readonly directory: string;
  readonly logSalt: Buffer;
  private readonly baseIssuanceFile: string;
  private readonly baseIssuanceRequired: boolean;
  private holdersFile: HoldersFile;
  private readonly nonces: Map<Hex, number>;
  private chainTimeFloor = 0;

  private constructor(
    directory: string,
    baseIssuanceFile: string,
    holdersFile: HoldersFile,
    nonces: Map<Hex, number>,
    logSalt: Buffer,
    baseIssuanceRequired: boolean,
  ) {
    this.directory = directory;
    this.baseIssuanceFile = baseIssuanceFile;
    this.baseIssuanceRequired = baseIssuanceRequired;
    this.holdersFile = holdersFile;
    this.nonces = nonces;
    this.logSalt = logSalt;
  }

  static async open(
    stateDir: string,
    baseIssuanceFile: string,
    identity: StateIdentity,
    /** The operator file was named explicitly: missing is an error, not "none". */
    baseIssuanceRequired = false,
    /** The World ID action of a World ID instance; undefined for the test issuer. */
    worldIdAction?: string,
  ): Promise<IssuerStore> {
    const directory = join(stateDir, "issuer");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = await lstat(directory);
    if (!stat.isDirectory()) throw new StateError(`${directory} is not a directory`);
    if ((stat.mode & 0o077) !== 0) await chmod(directory, 0o700);

    const holdersPath = join(directory, "holders.json");
    const holdersJson = await readJsonIfPresent(holdersPath);
    const holdersFile: HoldersFile =
      holdersJson === undefined
        ? {
            version: STATE_VERSION,
            providerId: identity.providerId,
            chainId: identity.chainId,
            oracle: identity.oracle,
            lastEpoch: "0",
            lastPublication: null,
            holders: [],
            ...(worldIdAction === undefined
              ? {}
              : { worldId: { action: worldIdAction, holders: [] } }),
          }
        : parseOrThrow(HoldersFileSchema, holdersJson, holdersPath);
    if (
      holdersFile.providerId !== identity.providerId ||
      holdersFile.chainId !== identity.chainId ||
      holdersFile.oracle !== identity.oracle
    ) {
      throw new StateError(
        `${holdersPath} belongs to provider ${String(holdersFile.providerId)} on chain ` +
          `${String(holdersFile.chainId)} Oracle ${holdersFile.oracle}, not this configuration`,
      );
    }
    if (holdersFile.worldId?.action !== worldIdAction) {
      throw new StateError(
        `${holdersPath} belongs to ` +
          (holdersFile.worldId === undefined
            ? "a test issuer"
            : `the World ID instance for action ${holdersFile.worldId.action}`) +
          ", not this configuration; a World ID instance (or a new action) needs its own state directory",
      );
    }

    const noncesPath = join(directory, "nonces.json");
    const noncesJson = await readJsonIfPresent(noncesPath);
    const noncesFile =
      noncesJson === undefined
        ? { nonces: {}, chainTimeFloor: 0 }
        : parseOrThrow(NoncesFileSchema, noncesJson, noncesPath);
    const nonces = new Map<Hex, number>(Object.entries(noncesFile.nonces) as [Hex, number][]);

    const saltPath = join(directory, "log-salt");
    let salt: Buffer;
    try {
      salt = Buffer.from((await readFile(saltPath, "utf8")).trim(), "hex");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new StateError(`cannot read ${saltPath}`, { cause: error });
      }
      salt = randomBytes(32);
      writeFileAtomic(saltPath, `${salt.toString("hex")}\n`);
    }
    if (salt.length !== 32) throw new StateError(`${saltPath} is not 32 hex bytes`);

    const store = new IssuerStore(
      directory,
      baseIssuanceFile,
      holdersFile,
      nonces,
      salt,
      baseIssuanceRequired,
    );
    store.chainTimeFloor = noncesFile.chainTimeFloor;
    if (holdersJson === undefined) store.writeHolders();
    return store;
  }

  get lastEpoch(): bigint {
    return BigInt(this.holdersFile.lastEpoch);
  }

  get lastPublication(): Publication | null {
    return this.holdersFile.lastPublication;
  }

  get holders(): readonly HolderRecord[] {
    return this.holdersFile.holders;
  }

  /** What holders.json says, for the nullifier store's restore checks. */
  get worldIdSummary(): { worldIdHolders: number; published: boolean } {
    return {
      worldIdHolders: this.holdersFile.worldId?.holders.length ?? 0,
      published: this.lastEpoch > 0n,
    };
  }

  /** True when `holder` was issued a credential through World ID (World ID instance only). */
  isWorldIdHolder(holder: Address): boolean {
    return this.holdersFile.worldId?.holders.includes(holder) ?? false;
  }

  /** True when `nonce` was accepted and its request is not stale yet. */
  /**
   * The chain time to judge requests by: the highest time ever observed. A
   * load-balanced RPC can answer with an older head after a newer one; judging
   * freshness by that older time could accept a request whose nonce a prune at
   * the newer time already forgot. Persisted with the nonces.
   */
  observeChainTime(chainTime: number): number {
    if (chainTime > this.chainTimeFloor) this.chainTimeFloor = chainTime;
    return this.chainTimeFloor;
  }

  hasNonce(nonce: Hex): boolean {
    return this.nonces.has(nonce);
  }

  /** Forget nonces whose requests are stale at `now`; persists only when something changed. */
  pruneNonces(chainTime: number, maxAgeSeconds: number): void {
    const now = this.observeChainTime(chainTime);
    let changed = false;
    for (const [nonce, issuedAt] of this.nonces) {
      if (now - issuedAt > maxAgeSeconds) {
        this.nonces.delete(nonce);
        changed = true;
      }
    }
    if (changed) this.writeNonces();
  }

  /** Record an accepted nonce durably before acting on its request. */
  spendNonce(nonce: Hex, issuedAt: number): void {
    this.nonces.set(nonce, issuedAt);
    this.writeNonces();
  }

  /**
   * The operator issuance file; none when the default path does not exist. A
   * file named by `ISSUER_BASE_ISSUANCE_FILE` must exist.
   */
  async readBaseIssuance(providerId: number): Promise<IssuanceEntry[]> {
    const json = await readJsonIfPresent(this.baseIssuanceFile);
    if (json === undefined) {
      if (this.baseIssuanceRequired) {
        throw new StateError(`${this.baseIssuanceFile} (ISSUER_BASE_ISSUANCE_FILE) is missing`);
      }
      return [];
    }
    const issuance = parseOrThrow(IssuanceSchema, json, this.baseIssuanceFile);
    if (issuance.providerId !== providerId) {
      throw new StateError(
        `${this.baseIssuanceFile} is for provider ${String(issuance.providerId)}, not ${String(providerId)}`,
      );
    }
    return issuance.credentials;
  }

  /**
   * The issuance a new tree is built from: operator entries first (an entry
   * this service has issued since replaces the operator's for that holder),
   * then holders only this service issued, in first-issue order. Credentials
   * expired at `now` are left out.
   */
  merge(base: readonly IssuanceEntry[], holders: readonly HolderRecord[], now: number): Issuance {
    const issued = new Map(holders.map((holder) => [holder.submitter, holder]));
    const credentials: IssuanceEntry[] = [];
    const seen = new Set<string>();
    const take = (entry: IssuanceEntry): void => {
      if (seen.has(entry.submitter) || entry.expiryTimestamp <= now) return;
      seen.add(entry.submitter);
      credentials.push({
        submitter: entry.submitter,
        credentialType: entry.credentialType,
        credentialAttribute: entry.credentialAttribute,
        expiryTimestamp: entry.expiryTimestamp,
      });
    };
    for (const entry of base) take(issued.get(entry.submitter) ?? entry);
    for (const holder of holders) take(holder);
    return { providerId: this.holdersFile.providerId, credentials };
  }

  /** Commit a published issuance: the holder records, the epoch and the timer's merged file. */
  commitPublication(params: {
    holders: readonly HolderRecord[];
    epoch: bigint;
    publication: Publication;
    issuance: Issuance;
    /** A wallet newly verified through World ID, recorded in the same write. */
    worldIdHolder?: Address;
  }): void {
    const { worldId } = this.holdersFile;
    const newWorldIdHolder =
      params.worldIdHolder !== undefined && !this.isWorldIdHolder(params.worldIdHolder);
    if (newWorldIdHolder && worldId === undefined) {
      throw new Error("World ID holder on a test issuer's state");
    }
    // Built, written, then assigned: memory never claims what the disk lacks.
    const next: HoldersFile = {
      ...this.holdersFile,
      holders: [...params.holders],
      lastEpoch: params.epoch.toString(),
      lastPublication: params.publication,
      ...(worldId !== undefined && newWorldIdHolder
        ? {
            worldId: {
              ...worldId,
              holders: [...worldId.holders, params.worldIdHolder as Address],
            },
          }
        : {}),
    };
    this.writeHolders(next);
    this.holdersFile = next;
    this.writeIssuance(params.issuance);
  }

  /**
   * Record wallets as World ID holders without a publication: startup
   * recovery found their root on chain although holders.json missed them.
   */
  adoptWorldIdHolders(holders: readonly Address[]): void {
    const { worldId } = this.holdersFile;
    if (worldId === undefined) throw new Error("World ID holders on a test issuer's state");
    const added = holders.filter((holder) => !worldId.holders.includes(holder));
    if (added.length === 0) return;
    const next: HoldersFile = {
      ...this.holdersFile,
      worldId: { ...worldId, holders: [...worldId.holders, ...added] },
    };
    this.writeHolders(next);
    this.holdersFile = next;
  }

  /** Persist holder changes made without a publication (reclaimed slots) and the timer's file. */
  updateHolders(holders: readonly HolderRecord[], issuance: Issuance): void {
    const next: HoldersFile = { ...this.holdersFile, holders: [...holders] };
    this.writeHolders(next);
    this.holdersFile = next;
    this.writeIssuance(issuance);
  }

  /** Rewrite the merged issuance file (startup, and after each publication). */
  writeIssuance(issuance: Issuance): void {
    writeFileAtomic(
      join(this.directory, "issuance.json"),
      `${JSON.stringify(issuance, null, 2)}\n`,
    );
  }

  private writeHolders(file: HoldersFile = this.holdersFile): void {
    writeFileAtomic(join(this.directory, "holders.json"), `${JSON.stringify(file, null, 2)}\n`);
  }

  private writeNonces(): void {
    writeFileAtomic(
      join(this.directory, "nonces.json"),
      `${JSON.stringify({
        version: STATE_VERSION,
        nonces: Object.fromEntries(this.nonces),
        chainTimeFloor: this.chainTimeFloor,
      })}\n`,
    );
  }
}
