/**
 * Remove Peer operation records an earlier version wrote for orders that were
 * never submitted.
 *
 * The S4 store (`xochi:ramp/1:<operation id>`) used to hold every reviewed
 * quote. It now holds an operation only from its submit boundary on
 * (deferredStore.ts), and every submitted operation is named by a stored
 * summary (Buy) or a stored deposit-stage cash-out row. Any other record is a
 * quote that never went anywhere, and nothing can resume it, so it is
 * removed. Runs once per page, before the first store is created.
 */

import { STORAGE_KEYS } from "../../constants.js";
import { listLocalOfframps } from "../offramp/localOfframps.js";
import { listRampSummaries } from "./summaries.js";

export const RAMP_OPERATION_PREFIX = "xochi:ramp/1:";
let purged = false;

/** Purge once per page; returns the number of records removed. */
export function purgeUnsubmittedRampRecords(storage?: Storage): number {
  if (purged) return 0;
  purged = true;
  return purgeNow(storage);
}

/** The purge itself, without the once-per-page guard (tests). */
export function purgeNow(storage?: Storage): number {
  let store: Storage;
  try {
    if (storage) store = storage;
    else if (typeof window !== "undefined") store = window.localStorage;
    else return 0;
  } catch {
    return 0;
  }
  try {
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter(
      (key): key is string => key !== null,
    );
    // Reading the lists also purges their own unsubmitted rows.
    const keep = new Set(listRampSummaries().map((row) => row.operation_id));
    for (const key of keys) {
      if (!key.startsWith(STORAGE_KEYS.localOfframpsPrefix)) continue;
      const address = key.slice(STORAGE_KEYS.localOfframpsPrefix.length);
      for (const row of listLocalOfframps(address)) keep.add(row.id);
    }
    let removed = 0;
    for (const key of keys) {
      if (!key.startsWith(RAMP_OPERATION_PREFIX)) continue;
      let id: string;
      try {
        id = decodeURIComponent(key.slice(RAMP_OPERATION_PREFIX.length));
      } catch {
        continue;
      }
      if (keep.has(id)) continue;
      store.removeItem(key);
      removed++;
    }
    return removed;
  } catch {
    return 0;
  }
}
