/**
 * Mark a framed widget document so embed-frame.css lets the host page show
 * through: only the trade card (and its overlays) paint, never a slab the
 * size of the iframe. A document opened on its own keeps its own ground.
 *
 * No runtime imports, so an entry script can call it before any chunk loads.
 */

/** Whether this document is inside another page's frame. */
export function isFramed(): boolean {
  return window.self !== window.top;
}

/**
 * Put `data-embedded` on <html> when framed, and return the undo. A no-op
 * (with a no-op undo) for a top-level document.
 */
export function markEmbeddedFrame(): () => void {
  if (!isFramed()) return () => undefined;
  const root = document.documentElement;
  root.dataset.embedded = "";
  return () => {
    delete root.dataset.embedded;
  };
}
