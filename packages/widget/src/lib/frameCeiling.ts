/**
 * The tallest the widget can be and stay on screen, in CSS px: framed by a
 * host, the frame height the host's visible room ends at (`useHostResize`);
 * opened directly, the window's height. Null in a frame whose host reports no
 * viewport: no ceiling is known there.
 */

import { useSyncExternalStore } from "react";

let hostCeiling: number | null = null;
const listeners = new Set<() => void>();

/** Set by `useHostResize` from the host's viewport report; null to clear. */
export function setHostCeiling(next: number | null): void {
  if (next === hostCeiling) return;
  hostCeiling = next;
  for (const listener of listeners) listener();
}

const framed = (): boolean => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

const snapshot = (): number | null => hostCeiling ?? (framed() ? null : window.innerHeight);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("resize", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("resize", listener);
  };
}

export function useFrameCeiling(): number | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
