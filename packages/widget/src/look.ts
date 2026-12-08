/**
 * The widget's look: `classic` (the default) or `candidate-d` (Jan's
 * Candidate D v2.1, staging review only). A look is not a theme: dim, dark and
 * light apply to either.
 *
 * `candidate-d` puts `data-look="candidate-d"` on <html>, beside `data-theme`,
 * so the sheets under `styles/candidate-d/` and sheets portaled to <body>
 * (pickers, the Trust picker) see it; every rule there is scoped to
 * `:root[data-look="candidate-d"]` (`credentialCandidateD.test.ts`). Classic
 * sets no attribute. Markup differs only where a component reads
 * `WIDGET_LOOK` (`config.ts`).
 */

import { useLayoutEffect } from "react";

export const WIDGET_LOOKS = ["classic", "candidate-d"] as const;
export type WidgetLook = (typeof WIDGET_LOOKS)[number];

/**
 * The look a build renders: `look` when it is `candidate-d` and the build is
 * staging, else classic. An unknown value throws (fail closed).
 */
export function resolveWidgetLook(look: unknown, { staging }: { staging: boolean }): WidgetLook {
  if (look === undefined) return "classic";
  if (!WIDGET_LOOKS.includes(look as WidgetLook)) throw new Error("Invalid widget look");
  return staging ? (look as WidgetLook) : "classic";
}

/** Put `look` on <html>; classic is the attribute's absence. */
export function applyLook(look: WidgetLook): void {
  if (look === "classic") delete document.documentElement.dataset.look;
  else document.documentElement.dataset.look = look;
}

/** Apply `look` before paint and take it off again on unmount. */
export function useWidgetLook(look: WidgetLook): void {
  useLayoutEffect(() => {
    applyLook(look);
    return () => applyLook("classic");
  }, [look]);
}
