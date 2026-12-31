/**
 * What this browser knows about settled Stealth payments, so scans stop repeating
 * work for them. Two kinds of mark, each a hash; neither ever hides funds the
 * chain says are still there.
 *
 * - Announcement mark: this browser's claim of the payment was mined and is
 *   {@link SETTLED_CONFIRMATIONS} blocks deep with a successful receipt (the
 *   verified op pays the full announced amount). A scan skips the announcement
 *   before the match: no factory `getAddress`, no balance read, never listed, so
 *   never prepared. Written only by {@link markSettledWhenFinal}; an unconfirmed,
 *   pending, refused or failed claim writes nothing.
 * - Address mark: the service answered prepare with `already_claimed`. That is
 *   evidence about the stealth ADDRESS (prepare sends only the address), so it is
 *   keyed by address, and it skips nothing: the scan still reads the balance, and
 *   the row reads as already claimed only while that balance is below the
 *   announced amount. A balance that reaches it (a second payment to a reused
 *   address) clears the mark.
 *
 * Reset: a history scan ("Scan older blocks") ignores every mark in its range,
 * reads each balance again, and clears any mark the balance disproves.
 *
 * Stored: SHA-256 over a domain tag, the identity's viewing key and the row (chain
 * plus tx hash, log index and scheme, or plus the address). Nothing else: no
 * address, amount, token or destination in clear. Without the viewing key an entry
 * cannot be tied to anything, and whoever holds the key can find the payments by
 * scanning anyway. Ids are computed where the key is already held; nothing here
 * keeps it. Every storage access is guarded; a mark that cannot be stored lives in
 * memory for the page. At most {@link MAX_ENTRIES} are kept, oldest dropped first:
 * a dropped mark only costs a balance read.
 */

import {
  concat,
  sha256,
  stringToBytes,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import type { StealthAnnouncement, StealthPayment } from "@xochi/signer";
import { STORAGE_KEYS } from "../constants.js";

type AccountScheme = NonNullable<StealthPayment["accountScheme"]>;

const SCHEMES: readonly AccountScheme[] = ["eip7702", "simple_account"];
const ANNOUNCEMENT_DOMAIN = stringToBytes("xochi-stealth-settled:v1");
const ADDRESS_DOMAIN = stringToBytes("xochi-stealth-claimed-address:v1");
const HEX32 = /^0x[0-9a-f]{64}$/;
export const MAX_ENTRIES = 1000;
/** Blocks a claim must be under before its announcement is skipped for good. */
export const SETTLED_CONFIRMATIONS = 12n;

const memory = new Set<Hex>();

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function read(store: Storage): Hex[] {
  try {
    const raw = store.getItem(STORAGE_KEYS.stealthSettled);
    if (!raw) return [];
    const value = JSON.parse(raw) as { v?: unknown; ids?: unknown };
    if (value?.v !== 1 || !Array.isArray(value.ids)) return [];
    return value.ids.filter((id): id is Hex => typeof id === "string" && HEX32.test(id));
  } catch {
    return [];
  }
}

function write(store: Storage, ids: readonly Hex[]): boolean {
  try {
    store.setItem(
      STORAGE_KEYS.stealthSettled,
      JSON.stringify({ v: 1, ids: ids.slice(-MAX_ENTRIES) }),
    );
    return true;
  } catch (err) {
    console.warn("[stealthSettled] Could not persist settled marks", err);
    return false;
  }
}

/** The announcement mark id for one identity's payment. */
export function announcementMarkId(
  viewingKey: Uint8Array,
  chainId: number,
  announcement: Pick<StealthAnnouncement, "txHash" | "logIndex">,
  scheme: AccountScheme,
): Hex {
  const row = `${chainId}:${announcement.txHash.toLowerCase()}:${announcement.logIndex}:${scheme}`;
  return sha256(concat([ANNOUNCEMENT_DOMAIN, viewingKey, stringToBytes(row)]));
}

/** The address mark id: the service said this stealth address's payout is claimed. */
export function addressMarkId(viewingKey: Uint8Array, chainId: number, address: string): Hex {
  return sha256(
    concat([ADDRESS_DOMAIN, viewingKey, stringToBytes(`${chainId}:${address.toLowerCase()}`)]),
  );
}

/** Record a mark. */
export function markStealthSettled(id: Hex): void {
  const store = storage();
  if (!store) {
    memory.add(id);
    return;
  }
  const ids = read(store).filter((known) => known !== id);
  ids.push(id);
  // Kept in memory instead, so it still holds for this page.
  if (!write(store, ids)) memory.add(id);
}

/** Drop marks the chain has disproved. */
export function clearStealthSettled(ids: Iterable<Hex>): void {
  const drop = new Set(ids);
  if (drop.size === 0) return;
  for (const id of drop) memory.delete(id);
  const store = storage();
  if (!store) return;
  const kept = read(store).filter((id) => !drop.has(id));
  write(store, kept);
}

/** The marks as they stand now: one storage read, for one scan. */
export function readStealthSettled(): ReadonlySet<Hex> {
  const store = storage();
  return new Set(store ? [...read(store), ...memory] : memory);
}

/** The scheme `announcement` was settled under for this identity, or null when it is not settled. */
export function settledScheme(
  ids: ReadonlySet<Hex>,
  viewingKey: Uint8Array,
  chainId: number,
  announcement: Pick<StealthAnnouncement, "txHash" | "logIndex">,
): AccountScheme | null {
  if (ids.size === 0) return null;
  return (
    SCHEMES.find((scheme) =>
      ids.has(announcementMarkId(viewingKey, chainId, announcement, scheme)),
    ) ?? null
  );
}

export interface FinalityOptions {
  confirmations?: bigint;
  pollMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Stops the wait, writing nothing (the wallet or keys changed, or the panel closed). */
  signal?: AbortSignal;
  /** Observe the final receipt without another RPC or changing scan eligibility. */
  onFinal?: (receipt: TransactionReceipt) => void;
}

/**
 * Write `id` once `txHash` has a successful receipt {@link SETTLED_CONFIRMATIONS}
 * blocks deep. Gives up, writing nothing, on a reverted receipt or after
 * `timeoutMs`, or when `signal` aborts; a claim dropped by a reorg never finalizes,
 * so its announcement is scanned as before. True when the mark was written.
 */
export async function markSettledWhenFinal(
  client: Pick<PublicClient, "getTransactionReceipt" | "getBlockNumber">,
  txHash: Hex,
  id: Hex,
  {
    confirmations = SETTLED_CONFIRMATIONS,
    pollMs = 4_000,
    timeoutMs = 10 * 60_000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = Date.now,
    signal,
    onFinal,
  }: FinalityOptions = {},
): Promise<boolean> {
  const deadline = now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) return false;
    let final: TransactionReceipt | undefined;
    try {
      const receipt = await client.getTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") return false;
      const head = await client.getBlockNumber({ cacheTime: 0 });
      if (head - receipt.blockNumber + 1n >= confirmations) final = receipt;
    } catch (err) {
      // Not mined yet, or a transient RPC failure: keep waiting until the deadline.
      console.debug("[stealthSettled] Claim receipt not final yet", err);
    }
    if (signal?.aborted) return false;
    if (final) {
      markStealthSettled(id);
      onFinal?.(final);
      return true;
    }
    if (now() >= deadline) return false;
    await sleep(pollMs);
  }
}

/** Forget the marks held in memory (those that could not be stored). For tests. */
export function resetStealthSettledMemory(): void {
  memory.clear();
}
