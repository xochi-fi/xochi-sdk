/**
 * Call `onFire` once, just after the wall-clock instant `at` (ms since the
 * epoch). One timeout at a time: a new `at`, a new `epoch` (the caller's
 * "something changed" counter) or unmount clears the pending one, and `null`
 * schedules nothing. Fires 1 ms past `at` because the readiness rules expire
 * a row only when now is strictly after `valid_until`.
 *
 * A timer can wake early: browsers that coarsen `Date.now()` (Tor, Brave,
 * Firefox `resistFingerprinting`) do, and a delay past `setTimeout`'s 2^31-1
 * ms limit is clamped to it. Either way the timeout re-arms for the rest of
 * the wait instead of firing while `now <= at`.
 */

import { useEffect, useRef } from "react";

/** `setTimeout`'s largest delay; a longer one overflows and fires at once. */
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export function useTimeoutAt(at: number | null, onFire: () => void, epoch: number = 0): void {
  const fire = useRef(onFire);
  fire.current = onFire;
  useEffect(() => {
    if (at === null) return;
    let id: ReturnType<typeof setTimeout>;
    const arm = (): void => {
      const wait = at - Date.now();
      if (wait < 0) {
        fire.current();
        return;
      }
      id = setTimeout(arm, Math.min(wait + 1, MAX_TIMEOUT_MS));
    };
    arm();
    return () => clearTimeout(id);
  }, [at, epoch]);
}
