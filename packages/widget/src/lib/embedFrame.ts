/**
 * Mark a framed widget document whose host asked for `ground=host`
 * (`@xochi/widget-lib` README "Ground"), so embed-frame.css lets the host page
 * show around the card: only the widget paints, never a slab the size of the
 * iframe. Without the parameter, and in a document opened on its own, the
 * frame keeps its own opaque ground.
 *
 * Runs from `applyInitialWidgetTheme` (src/frameStart.ts), from the frame's
 * entry. That can run after the stylesheet's first paint (a lazily loaded
 * chunk); `createXochiWidget` keeps a host-ground iframe invisible until the
 * frame is ready, which is after this mark, so the host never sees that paint.
 */

import { parseEmbedParams } from "@xochi/widget-lib";

/** Whether this document is inside another page's frame. */
export function isFramed(): boolean {
  return window.self !== window.top;
}

/** Put `data-embedded` on <html> when framed and `search` asks for `ground=host`. */
export function markEmbeddedFrame(search: string): void {
  if (isFramed() && parseEmbedParams(search).ground === "host") {
    document.documentElement.dataset.embedded = "";
  }
}
