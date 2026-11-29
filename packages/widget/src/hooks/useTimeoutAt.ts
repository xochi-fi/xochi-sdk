/**
 * Call `onFire` once, just after the wall-clock instant `at` (ms since the
 * epoch). One timeout at a time: a new `at` (new data) or unmount clears the
 * pending one, and `null` schedules nothing. Fires 1 ms past `at` because the
 * readiness rules expire a row only when now is strictly after `valid_until`.
 */

import { useEffect, useRef } from "react";

export function useTimeoutAt(at: number | null, onFire: () => void): void {
  const fire = useRef(onFire);
  fire.current = onFire;
  useEffect(() => {
    if (at === null) return;
    const id = setTimeout(() => fire.current(), Math.max(0, at - Date.now()) + 1);
    return () => clearTimeout(id);
  }, [at]);
}
