/**
 * Mark a framed widget document whose host asked for `ground=host`
 * (`@xochi/widget-lib` README "Ground"), so embed-frame.css lets the host page
 * show around the card: only the widget paints, never a slab the size of the
 * iframe. Without the parameter, and in a document opened on its own, the
 * frame keeps its own opaque ground.
 *
 * Runs from `applyInitialWidgetTheme` (src/frameStart.ts), before any chunk
 * loads, so the first paint is already right.
 */

import { parseEmbedParams } from "@xochi/widget-lib";

/** Whether this document is inside another page's frame. */
export function isFramed(): boolean {
  return window.self !== window.top;
}

/** Put `data-embedded` on <html> when framed and `search` asks for `ground=host`. */
export function markEmbeddedFrame(search: string): void {
  const root = document.documentElement;
  if (isFramed() && parseEmbedParams(search).ground === "host") {
    root.dataset.embedded = "";
  } else {
    delete root.dataset.embedded;
  }
}
