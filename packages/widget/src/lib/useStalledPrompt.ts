import { useEffect, useState } from "react";

/** The first-run copy changes in place after an unanswered wallet prompt. */
export const STALLED_PROMPT_MS = 20_000;

export function useStalledPrompt(active: boolean, delayMs = STALLED_PROMPT_MS): boolean {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    setStalled(false);
    if (!active) return undefined;
    const timer = setTimeout(() => setStalled(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return stalled;
}
