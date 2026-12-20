/**
 * Whether someone is at this page: it is visible and was touched (a pointer
 * or a key) recently. Silent renewals (a quote or an estimate read again on
 * its own) run only while this holds, so a forgotten tab does not poll a
 * provider for ever; the next touch shows one "Try again" instead.
 */

/** How long after the last touch renewals carry on by themselves. */
export const PRESENCE_MS = 3 * 60_000;

let lastTouch = Date.now();
let listening = false;

function listen(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  const touch = () => {
    lastTouch = Date.now();
  };
  document.addEventListener("pointerdown", touch, { capture: true, passive: true });
  document.addEventListener("keydown", touch, { capture: true, passive: true });
}
listen();

/** True when the page is visible and was touched within `PRESENCE_MS`. */
export function userPresent(now = Date.now()): boolean {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
  return now - lastTouch < PRESENCE_MS;
}
