/**
 * Remove what an earlier version stored for Peer orders that were never
 * submitted, and nothing else.
 *
 * Only rows that parse cleanly and say so are removed: a Buy summary with
 * `submitted: false` and a cash-out row still `before_deposit`. Their S4
 * operation records (`xochi:ramp/1:<id>`) go with them. Everything else stays:
 * a row that does not parse (another version's shape), an index that cannot
 * be read, and any S4 record no removed row names (an order past the list
 * cap, one whose row was lost) are left exactly as they are. Runs once per
 * page, before the first store is created.
 */

import { STORAGE_KEYS } from "../../constants.js";
import { purgeUnsubmittedOfframps } from "../offramp/localOfframps.js";
import { purgeUnsubmittedRampSummaries } from "./summaries.js";

export const RAMP_OPERATION_PREFIX = "xochi:ramp/1:";
let purged = false;

/** Purge once per page; returns the number of S4 records removed. */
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
    const ids = purgeUnsubmittedRampSummaries();
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter(
      (key): key is string => key !== null,
    );
    for (const key of keys) {
      if (!key.startsWith(STORAGE_KEYS.localOfframpsPrefix) || key.includes(":quarantine:"))
        continue;
      ids.push(...purgeUnsubmittedOfframps(key.slice(STORAGE_KEYS.localOfframpsPrefix.length)));
    }
    let removed = 0;
    for (const id of new Set(ids)) {
      const key = RAMP_OPERATION_PREFIX + encodeURIComponent(id);
      if (store.getItem(key) === null) continue;
      store.removeItem(key);
      removed++;
    }
    return removed;
  } catch {
    return 0;
  }
}
