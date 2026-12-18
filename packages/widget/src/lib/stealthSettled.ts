/**
 * Stealth announcements this browser knows are settled, so a scan skips them:
 * no factory `getAddress`, no balance read, no claim prepare.
 *
 * A row is marked only on positive evidence that its payout was swept: this
 * browser's claim of it was submitted (the verified op pays the full announced
 * amount), or the Worker answered prepare with `already_claimed`. A balance below
 * the announced amount is NOT evidence: an announcement can be indexed before its
 * transfer lands, so that only drops the row for one scan (`stealth.ts`).
 *
 * Stored, per entry: SHA-256 over a domain tag, the identity's viewing key, the
 * chain, the announcement's tx hash and log index, and the account scheme it
 * matched under. Nothing else: no address, amount, token or destination. Without
 * the viewing key an entry cannot be tied to any announcement, and whoever holds
 * the viewing key can find the user's payments by scanning anyway, so the cache
 * adds no link the key does not already give. The scheme is in the preimage so a
 * hit also says which metadata layout to decode, which keeps the restealth roots
 * (`MatchedSource`) without the counterfactual `eth_call`. Ids are recomputed
 * inside the scan, which already holds the key; nothing here retains it.
 *
 * Every storage access is guarded; a mark that cannot be stored lives in memory
 * for the page's lifetime. At most {@link MAX_ENTRIES} are kept, oldest dropped first:
 * a dropped entry only costs one balance read on the next scan.
 */

import { concat, sha256, stringToBytes, type Hex } from "viem";
import type { StealthAnnouncement, StealthPayment } from "@xochi/signer";
import { STORAGE_KEYS } from "../constants.js";

type AccountScheme = NonNullable<StealthPayment["accountScheme"]>;

const SCHEMES: readonly AccountScheme[] = ["eip7702", "simple_account"];
const DOMAIN = stringToBytes("xochi-stealth-settled:v1");
const HEX32 = /^0x[0-9a-f]{64}$/;
export const MAX_ENTRIES = 1000;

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

function settledId(
  viewingKey: Uint8Array,
  chainId: number,
  announcement: Pick<StealthAnnouncement, "txHash" | "logIndex">,
  scheme: AccountScheme,
): Hex {
  const row = `${chainId}:${announcement.txHash.toLowerCase()}:${announcement.logIndex}:${scheme}`;
  return sha256(concat([DOMAIN, viewingKey, stringToBytes(row)]));
}

/** Record that this identity's payment at `announcement` is settled. */
export function markStealthSettled(
  viewingKey: Uint8Array,
  chainId: number,
  announcement: Pick<StealthAnnouncement, "txHash" | "logIndex">,
  scheme: AccountScheme,
): void {
  const id = settledId(viewingKey, chainId, announcement, scheme);
  const store = storage();
  if (!store) {
    memory.add(id);
    return;
  }
  const ids = read(store).filter((known) => known !== id);
  ids.push(id);
  try {
    store.setItem(
      STORAGE_KEYS.stealthSettled,
      JSON.stringify({ v: 1, ids: ids.slice(-MAX_ENTRIES) }),
    );
  } catch (err) {
    // Kept in memory instead, so the row is still skipped for this page.
    memory.add(id);
    console.warn("[stealthSettled] Could not persist a settled mark", err);
  }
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
    SCHEMES.find((scheme) => ids.has(settledId(viewingKey, chainId, announcement, scheme))) ?? null
  );
}

/** Forget the marks held in memory (those that could not be stored). For tests. */
export function resetStealthSettledMemory(): void {
  memory.clear();
}
