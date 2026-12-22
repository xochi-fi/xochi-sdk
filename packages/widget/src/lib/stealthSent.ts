/**
 * Stealth payments this device sent and has not seen settle, so a row says "Sending" after
 * a reload and cannot be sent twice. Stored: a random per-install salt and salted SHA-256
 * row ids with the time sent. No address, amount or hash. Entries go after 7 days or when
 * the outcome is known.
 */

import { sha256, toHex } from "viem";
import { STORAGE_KEYS } from "../constants.js";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const HEX32 = /^0x[0-9a-f]{64}$/u;

interface Sent {
  v: 1;
  salt: string;
  sent: Record<string, number>;
}

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function read(store: Storage, now: number): Sent | undefined {
  try {
    const value = JSON.parse(store.getItem(STORAGE_KEYS.stealthSent) ?? "null") as Partial<Sent>;
    if (value?.v !== 1 || typeof value.salt !== "string" || !HEX32.test(value.salt)) return;
    const sent: Record<string, number> = {};
    for (const [id, at] of Object.entries(value.sent ?? {}))
      if (HEX32.test(id) && typeof at === "number" && at > now - RETENTION_MS) sent[id] = at;
    return { v: 1, salt: value.salt, sent };
  } catch {
    return undefined;
  }
}

const write = (store: Storage, value: Sent) => {
  try {
    store.setItem(STORAGE_KEYS.stealthSent, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

const digest = (salt: string, rowId: string) =>
  sha256(new TextEncoder().encode(`${salt}:${rowId}`));

export function markSent(rowId: string, now: number = Date.now()): boolean {
  const store = storage();
  if (!store) return false;
  const value = read(store, now) ?? {
    v: 1 as const,
    salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
    sent: {},
  };
  value.sent[digest(value.salt, rowId)] = now;
  return write(store, value);
}

export function isSent(rowId: string, now: number = Date.now()): boolean {
  const store = storage();
  const value = store && read(store, now);
  return !!value && digest(value.salt, rowId) in value.sent;
}

export function clearSent(rowId: string, now: number = Date.now()): void {
  const store = storage();
  const value = store && read(store, now);
  if (!store || !value) return;
  delete value.sent[digest(value.salt, rowId)];
  write(store, value);
}
