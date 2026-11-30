/**
 * Which wallets this browser paid a Xochi Stealth claim out to, so Cash out can
 * still warn "Links your stealth payment to you" after a reload.
 *
 * Stored: a random per-install salt and, per claim destination, a salted
 * SHA-256 of the lowercase address with the UTC day of the claim. Nothing else:
 * no stealth address, amount, transaction hash or chain. Entries older than 90
 * days are purged on every read and write. Every storage access is guarded;
 * without storage this reports nothing and the caller keeps its in-session set.
 */

import { sha256, toHex } from "viem";
import { STORAGE_KEYS } from "../constants.js";

const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HEX32 = /^0x[0-9a-f]{64}$/;

interface Marks {
  v: 1;
  salt: string;
  marks: Record<string, string>;
}

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function read(store: Storage): Marks | undefined {
  try {
    const raw = store.getItem(STORAGE_KEYS.stealthClaimMarks);
    if (!raw) return undefined;
    const value = JSON.parse(raw) as Partial<Marks>;
    if (value?.v !== 1 || typeof value.salt !== "string" || !HEX32.test(value.salt)) return;
    if (typeof value.marks !== "object" || value.marks === null) return;
    const marks: Record<string, string> = {};
    for (const [hash, day] of Object.entries(value.marks))
      if (HEX32.test(hash) && typeof day === "string" && DAY.test(day)) marks[hash] = day;
    return { v: 1, salt: value.salt, marks };
  } catch {
    return undefined;
  }
}

function write(store: Storage, value: Marks): boolean {
  try {
    store.setItem(STORAGE_KEYS.stealthClaimMarks, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Drops marks whose claim day is more than 90 days before `now`; true when any went. */
function purge(value: Marks, now: number): boolean {
  let changed = false;
  for (const [hash, day] of Object.entries(value.marks))
    if (Date.parse(`${day}T00:00:00Z`) < now - RETENTION_MS) {
      delete value.marks[hash];
      changed = true;
    }
  return changed;
}

const digest = (salt: string, address: string) =>
  sha256(new TextEncoder().encode(`${salt}:${address.toLowerCase()}`));

/** Remember that a Stealth claim paid out to `destination`. False when storage is unavailable. */
export function markStealthClaim(destination: string, now: number = Date.now()): boolean {
  const store = storage();
  if (!store) return false;
  let value = read(store);
  if (!value) {
    try {
      value = { v: 1, salt: toHex(crypto.getRandomValues(new Uint8Array(32))), marks: {} };
    } catch {
      return false;
    }
  }
  purge(value, now);
  value.marks[digest(value.salt, destination)] = new Date(now).toISOString().slice(0, 10);
  return write(store, value);
}

/** Whether this browser claimed a Stealth payment out to `wallet` in the last 90 days. */
export function hasStealthClaim(wallet: string, now: number = Date.now()): boolean {
  const store = storage();
  if (!store) return false;
  const value = read(store);
  if (!value) return false;
  if (purge(value, now)) write(store, value);
  return digest(value.salt, wallet) in value.marks;
}
