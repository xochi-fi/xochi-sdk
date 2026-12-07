/**
 * World ID nullifiers this issuer has accepted, stored least-linking:
 * `<state>/issuer/nullifiers.json` holds only `HMAC-SHA256(key, nullifier)`
 * (the nullifier as a 32-byte big-endian integer, the key in
 * `nullifier-key`), with no wallet and no per-entry time. Wallets stay in
 * `holders.json` only, so the files together do not say which human holds
 * which wallet; and a nullifier read from World's side is not in them.
 *
 * Crash window: a nullifier is reserved before issuing as `pending { hmac,
 * holder }` (fsync). After the publication commits (the holder is then in
 * `holders.json`'s World ID holders) the holder is stripped and the hmac kept;
 * if issuing fails the hmac is freed. A pending entry found at startup is
 * resolved the same way: kept when its holder is a World ID holder (the
 * commit landed), freed otherwise.
 *
 * `used` is written sorted, so its order says nothing about issuance order
 * (which `holders.json`'s World ID holders keep). The key lives with the state
 * directory and cannot be rotated by design: a new key would orphan every
 * stored HMAC. This protects against a leaked state directory or backup, not
 * against World: World's verify API sees each nullifier beside its
 * `signal_hash`, the hash of the holder's wallet.
 *
 * The file names the deployment and the World ID action; a file for another
 * one stops startup (README "World ID": a new action gets a new state dir).
 */

import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { getAddress, numberToBytes, type Address } from "viem";
import { z } from "zod";

import { StateError, writeFileAtomic, type StateIdentity } from "../store.ts";

const NULLIFIERS_VERSION = 1;

/** BN254 scalar field order: every World ID nullifier is below it. */
export const WORLD_ID_FIELD_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const hmacHex = z.string().regex(/^[0-9a-f]{64}$/);

const NullifiersFileSchema = z
  .object({
    version: z.literal(NULLIFIERS_VERSION),
    providerId: z.number().int().positive(),
    chainId: z.number().int().positive(),
    oracle: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/)
      .transform((value) => getAddress(value)),
    action: z.string().min(1),
    used: z.array(hmacHex),
    pending: z.array(
      z
        .object({
          hmac: hmacHex,
          holder: z
            .string()
            .regex(/^0x[0-9a-fA-F]{40}$/)
            .transform((value) => getAddress(value)),
        })
        .strict(),
    ),
  })
  .strict();

type NullifiersFile = z.output<typeof NullifiersFileSchema>;

/** A nullifier from World as an integer; throws outside the field. */
export function parseNullifier(hex: string): bigint {
  const value = BigInt(hex);
  if (value < 0n || value >= WORLD_ID_FIELD_MODULUS) {
    throw new RangeError("nullifier is outside the World ID field");
  }
  return value;
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new StateError(`cannot read ${path}`, { cause: error });
  }
}

export class NullifierStore {
  private readonly path: string;
  private readonly key: Buffer;
  private file: NullifiersFile;
  private readonly used: Set<string>;

  private constructor(path: string, key: Buffer, file: NullifiersFile) {
    this.path = path;
    this.key = key;
    this.file = file;
    this.used = new Set(file.used);
  }

  /**
   * Open the store in `directory` (`<state>/issuer`) for this deployment and
   * action, or create it on a fresh state. Fails closed: a `nullifiers.json`
   * without its `nullifier-key` (a new key would make every stored HMAC
   * unmatchable), or a missing `nullifiers.json` while `holders.json` already
   * has World ID holders (`hasWorldIdHolders`), stops startup instead of
   * starting empty, which would let every verified human bind a second wallet.
   */
  static async open(
    directory: string,
    identity: StateIdentity,
    action: string,
    hasWorldIdHolders: boolean,
  ): Promise<NullifierStore> {
    const keyPath = join(directory, "nullifier-key");
    const path = join(directory, "nullifiers.json");
    const keyText = await readIfPresent(keyPath);
    const text = await readIfPresent(path);
    if (text !== undefined && keyText === undefined) {
      throw new StateError(
        `${path} exists without ${keyPath}: its nullifiers cannot be matched; restore the key`,
      );
    }
    if (text === undefined && hasWorldIdHolders) {
      throw new StateError(
        `${path} is missing while holders.json has World ID holders; restore it ` +
          "(starting empty would accept every verified human again)",
      );
    }
    let key: Buffer;
    if (keyText === undefined) {
      // Only on a fresh store: the key is created together with a new nullifiers.json.
      key = randomBytes(32);
      writeFileAtomic(keyPath, `${key.toString("hex")}\n`);
    } else {
      // A key without nullifiers.json is a fresh store whose first write did not land.
      key = Buffer.from(keyText.trim(), "hex");
    }
    if (key.length !== 32) throw new StateError(`${keyPath} is not 32 hex bytes`);

    let file: NullifiersFile;
    if (text === undefined) {
      file = {
        version: NULLIFIERS_VERSION,
        providerId: identity.providerId,
        chainId: identity.chainId,
        oracle: identity.oracle,
        action,
        used: [],
        pending: [],
      };
    } else {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (error) {
        throw new StateError(`${path} is not JSON`, { cause: error });
      }
      const parsed = NullifiersFileSchema.safeParse(json);
      if (!parsed.success) throw new StateError(`${path} is not a valid nullifier file`);
      file = parsed.data;
      if (
        file.providerId !== identity.providerId ||
        file.chainId !== identity.chainId ||
        file.oracle !== identity.oracle ||
        file.action !== action
      ) {
        throw new StateError(
          `${path} belongs to another provider, chain, Oracle or World ID action ` +
            `(${file.action}); a new action starts from a new state directory`,
        );
      }
    }
    const store = new NullifierStore(path, key, file);
    if (text === undefined) store.write();
    return store;
  }

  /** The stored reference of a nullifier: HMAC-SHA256 over its 32 big-endian bytes. */
  ref(nullifier: bigint): string {
    return createHmac("sha256", this.key)
      .update(numberToBytes(nullifier, { size: 32 }))
      .digest("hex");
  }

  /** True when the nullifier was accepted, or is reserved by a request in flight. */
  isTaken(ref: string): boolean {
    return this.used.has(ref) || this.file.pending.some((entry) => entry.hmac === ref);
  }

  /** Reserve `ref` for `holder` durably, before issuing. */
  reserve(ref: string, holder: Address): void {
    if (this.isTaken(ref)) throw new Error("nullifier already taken");
    this.file = { ...this.file, pending: [...this.file.pending, { hmac: ref, holder }] };
    this.write();
  }

  /** The publication committed: keep `ref`, drop the holder it was reserved for. */
  commit(ref: string): void {
    this.used.add(ref);
    this.file = { ...this.file, pending: this.file.pending.filter((entry) => entry.hmac !== ref) };
    this.write();
  }

  /**
   * Settle a reservation for `holder` after issuing, however it ended: kept
   * when `holders.json` records `holder` as a World ID holder (its
   * publication committed, even if a later step failed), freed otherwise.
   */
  settle(ref: string, holder: Address, isWorldIdHolder: (holder: Address) => boolean): void {
    if (isWorldIdHolder(holder)) this.commit(ref);
    else this.release(ref);
  }

  /** Issuing failed: free `ref`. */
  release(ref: string): void {
    this.file = { ...this.file, pending: this.file.pending.filter((entry) => entry.hmac !== ref) };
    this.write();
  }

  /**
   * Resolve reservations a crash left behind: kept when `isWorldIdHolder`
   * says their publication committed, freed otherwise. Returns how many of
   * each.
   */
  recover(isWorldIdHolder: (holder: Address) => boolean): { kept: number; freed: number } {
    let kept = 0;
    let freed = 0;
    for (const entry of this.file.pending) {
      if (isWorldIdHolder(entry.holder)) {
        this.used.add(entry.hmac);
        kept += 1;
      } else {
        freed += 1;
      }
    }
    if (kept + freed > 0) {
      this.file = { ...this.file, pending: [] };
      this.write();
    }
    return { kept, freed };
  }

  /** Accepted nullifiers (not counting reservations). */
  get size(): number {
    return this.used.size;
  }

  get pendingCount(): number {
    return this.file.pending.length;
  }

  /**
   * `used` is written sorted, never in insertion order: in insertion order its
   * i-th entry would line up with the i-th wallet in `holders.json`.
   */
  private write(): void {
    const file = { ...this.file, used: [...this.used].sort() };
    writeFileAtomic(this.path, `${JSON.stringify(file)}\n`);
  }
}
