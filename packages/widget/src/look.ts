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
 * `useLook` (`hooks/useLook.ts`).
 */

import { useLayoutEffect } from "react";
import {
  EMBED_PRESENTATIONS as KNOWN_EMBED_PRESENTATIONS,
  type EmbedPresentation,
} from "@xochi/widget-lib";

export const WIDGET_LOOKS = ["classic", "candidate-d"] as const;
export type WidgetLook = (typeof WIDGET_LOOKS)[number];

/**
 * The deployment default: `look` is honoured only by a staging build. An
 * unknown deployment value throws (fail closed). A separately validated
 * per-frame presentation is applied by `resolveEmbedWidgetLook`.
 */
export function resolveWidgetLook(look: unknown, { staging }: { staging: boolean }): WidgetLook {
  if (look === undefined) return "classic";
  if (!WIDGET_LOOKS.includes(look as WidgetLook)) throw new Error("Invalid widget look");
  return staging ? (look as WidgetLook) : "classic";
}

/** Validate the deployment's closed allowlist for per-frame presentations. */
export function resolveEmbedPresentations(value: unknown): readonly EmbedPresentation[] {
  if (value === undefined) return Object.freeze([]);
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((item) => KNOWN_EMBED_PRESENTATIONS.some((known) => known === item)) ||
    new Set(value).size !== value.length
  ) {
    throw new Error("Invalid embed presentation allowlist");
  }
  return Object.freeze([...value] as EmbedPresentation[]);
}

/** Apply a requested frame presentation only when this deployment admits it. */
export function resolveEmbedWidgetLook(
  presentation: EmbedPresentation | undefined,
  { allowed, defaultLook }: { allowed: readonly EmbedPresentation[]; defaultLook: WidgetLook },
): WidgetLook {
  return presentation !== undefined && allowed.includes(presentation) ? presentation : defaultLook;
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
