/**
 * Stealth payments this device sent and has not seen settle, so a row says "Sending" after
 * a reload and cannot be sent twice, and held rows left with only dust ("Too small").
 * Stored: a random per-install salt and salted SHA-256 row ids. A sent entry keeps what
 * settles it: the op's validity end (`until`, unix seconds) when it has one, and the
 * EntryPoint nonce and the held balance it was sent from. No address or hash.
 * Without storage the marks last as long as the page.
 * Marks go when the chain settles them (`lib/heldMove/pending.ts`), when the outcome is
 * known, or after 7 days at the outside; dust and cash-out marks after a year.
 */

import { sha256, toHex } from "viem";
import { STORAGE_KEYS } from "../constants.js";

const SENT_MS = 7 * 24 * 60 * 60 * 1000;
const DUST_MS = 365 * 24 * 60 * 60 * 1000;
const HEX32 = /^0x[0-9a-f]{64}$/u;
const DIGITS = /^\d{1,78}$/u;

/** What settles a sent mark: none for a claimable payout (the 7-day bound only). */
export interface SentRecord {
  until?: number;
  nonce?: string;
  balance?: string;
  /** A cash-out: Base's height before its prepare. Kept until `saleSettled` ends it. */
  sale?: number;
  /** A cash-out: the most its open leaves at the address. */
  left?: string;
}

interface Entry extends SentRecord {
  at: number;
  dust?: true;
}

interface Store {
  v: 2;
  salt: string;
  rows: Record<string, Entry>;
}

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function entry(value: unknown, now: number): Entry | null {
  if (typeof value !== "object" || value === null) return null;
  const { at, until, nonce, balance, sale, left, dust } = value as Record<string, unknown>;
  if (
    typeof at !== "number" ||
    at <= now - (dust === true || sale !== undefined ? DUST_MS : SENT_MS)
  )
    return null;
  return {
    at,
    ...(typeof until === "number" && Number.isSafeInteger(until) && { until }),
    ...(typeof nonce === "string" && DIGITS.test(nonce) && { nonce }),
    ...(typeof balance === "string" && DIGITS.test(balance) && { balance }),
    ...(typeof sale === "number" && Number.isSafeInteger(sale) && { sale }),
    ...(typeof left === "string" && DIGITS.test(left) && { left }),
    ...(dust === true && { dust: true as const }),
  };
}

function read(store: Storage, now: number): Store | undefined {
  try {
    const value = JSON.parse(store.getItem(STORAGE_KEYS.stealthSent) ?? "null") as Partial<Store>;
    if (value?.v !== 2 || typeof value.salt !== "string" || !HEX32.test(value.salt)) return;
    const rows: Record<string, Entry> = {};
    for (const [id, raw] of Object.entries(value.rows ?? {})) {
      const kept = HEX32.test(id) && entry(raw, now);
      if (kept) rows[id] = kept;
    }
    return { v: 2, salt: value.salt, rows };
  } catch {
    return undefined;
  }
}

const write = (store: Storage, value: Store) => {
  try {
    store.setItem(STORAGE_KEYS.stealthSent, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

const digest = (salt: string, rowId: string) =>
  sha256(new TextEncoder().encode(`${salt}:${rowId}`));

/** Marks storage did not take. */
let unsaved: Store | undefined;

const load = (now: number): Store | undefined => {
  const store = unsaved ? undefined : storage();
  return unsaved ?? (store && read(store, now));
};

function update(rowId: string, now: number, change: (entry: Entry | undefined) => Entry | null) {
  const store = storage();
  const value = load(now) ?? {
    v: 2 as const,
    salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
    rows: {},
  };
  const id = digest(value.salt, rowId);
  const next = change(value.rows[id]);
  if (next) value.rows[id] = next;
  else delete value.rows[id];
  const saved = store !== undefined && write(store, value);
  unsaved = saved ? undefined : value;
  return saved;
}

function lookup(rowId: string, now: number): Entry | undefined {
  const value = load(now);
  return value ? value.rows[digest(value.salt, rowId)] : undefined;
}

export const markSent = (rowId: string, record: SentRecord = {}, now: number = Date.now()) =>
  update(rowId, now, () => ({ ...record, at: now }));

export const sentRecord = (rowId: string, now: number = Date.now()): SentRecord | null => {
  const found = lookup(rowId, now);
  if (!found || found.dust) return null;
  const { at: _at, ...record } = found;
  return record;
};

export const isSent = (rowId: string, now: number = Date.now()) => sentRecord(rowId, now) !== null;

export const clearSent = (rowId: string, now: number = Date.now()) => {
  update(rowId, now, () => null);
};

/**
 * The row holds only what a move leaves behind (self-pay's unused fee cap). With `balance`
 * (atomic), only while it holds no more than that: a cash-out can return to the same address.
 */
export const markDust = (rowId: string, now: number = Date.now(), balance?: bigint) =>
  update(rowId, now, () => ({
    at: now,
    dust: true,
    ...(balance !== undefined && { balance: balance.toString() }),
  }));

export const isDust = (rowId: string, now: number = Date.now(), amount?: bigint) => {
  const found = lookup(rowId, now);
  if (found?.dust !== true) return false;
  return found.balance === undefined || amount === undefined || amount <= BigInt(found.balance);
};
