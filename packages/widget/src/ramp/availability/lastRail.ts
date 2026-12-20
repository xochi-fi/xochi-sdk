/**
 * The payment app last used for Buy or Cash out: a rail id per direction in
 * local storage, so the next visit preselects it. Nothing else is kept.
 */

import type { RampDirection } from "@xochi/client";
import { STORAGE_KEYS } from "../../constants.js";

/** The payment app last used for `direction`, when storage allows. */
export function lastRampRail(direction: RampDirection): string | undefined {
  try {
    const value = globalThis.localStorage?.getItem(
      `${STORAGE_KEYS.lastRampRailPrefix}${direction}`,
    );
    return value && /^[a-z0-9_-]{1,64}$/.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Remember the app the user chose for `direction` (a rail id only). */
export function rememberRampRail(direction: RampDirection, rail: string): void {
  if (!/^[a-z0-9_-]{1,64}$/.test(rail)) return;
  try {
    globalThis.localStorage?.setItem(`${STORAGE_KEYS.lastRampRailPrefix}${direction}`, rail);
  } catch (error) {
    console.warn(
      "[xochi-widget] could not remember the payment app",
      error instanceof Error ? error.name : "unknown",
    );
  }
}
