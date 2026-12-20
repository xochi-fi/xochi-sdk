import { useEffect } from "react";
import { setHostCeiling } from "./frameCeiling.js";
import { frameExtent, onFrameExtent } from "./frameExtent.js";
import type { HostBridgeLease } from "./hostBridge.js";

/**
 * Report the content height to the embedding page (`xochi:resize`) so it can
 * size the iframe: `#root`, or an open overlay's content where that is taller
 * (`frameExtent.ts`). Once the host reports the frame's visible part
 * (widget-lib's `viewport` option), overlays fit inside it and scroll there
 * (`useHostViewport`), so the frame grows under an open overlay only into the
 * visible space the host reports below it (`room`, where negotiated), never
 * past the fold: the overlay then uses the screen instead of scrolling over
 * empty page. The host measures that room below its own content under the
 * frame, so growing into it never makes the page scrollable, and a page that
 * already scrolls reports none: the frame cannot chase the host's scroll. The
 * tallest height is held while the overlay stays open; closed, `#root` alone.
 * No-op unless framed by a host using @xochi/widget-lib.
 */
export function useHostResize(lease: HostBridgeLease): void {
  useEffect(() => {
    const root = document.getElementById("root");
    const { bridge } = lease;
    if (!lease.active || !bridge || !root) return;
    let viewport = false;
    /**
     * The frame height the host's room ends at, fixed when the host measured
     * it; null without room, when the frame never grows past its own height.
     */
    let ceiling: number | null = null;
    let held = 0;
    const report = () => {
      const content = root.getBoundingClientRect().height;
      const extent = frameExtent();
      if (!viewport) {
        bridge.resize(Math.max(content, extent));
        return;
      }
      const limit = ceiling ?? window.innerHeight;
      held = extent === 0 ? 0 : Math.max(held, Math.min(extent, limit));
      bridge.resize(Math.max(content, held));
    };
    const observer = new ResizeObserver(report);
    observer.observe(root);
    const unsubscribe = onFrameExtent(report);
    // The room is measured below the frame at its height then. Pin that
    // bottom: adding it to a height the frame has since grown to counts the
    // same room twice, and the frame ratchets past the fold (item 527).
    const unsubscribeViewport = bridge.onViewport((insets: { room?: number }) => {
      const room = insets.room ?? 0;
      const next = room > 0 ? window.innerHeight + room : null;
      if (viewport && next === ceiling) return;
      viewport = true;
      ceiling = next;
      setHostCeiling(next ?? window.innerHeight);
      report();
    });
    return () => {
      observer.disconnect();
      unsubscribe();
      unsubscribeViewport();
      setHostCeiling(null);
    };
  }, [lease]);
}

/**
 * The host's visible part of the frame (widget-lib's `viewport` option), as
 * `--host-viewport-top` / `--host-viewport-bottom` on <html>: the overlays
 * (the token picker, the Trust picker) fit inside it. No-op unless framed by
 * a host that passes the option.
 */
export function useHostViewport(lease: HostBridgeLease): void {
  useEffect(() => {
    if (!lease.active || !lease.bridge) return;
    const root = document.documentElement;
    const unsubscribe = lease.bridge.onViewport(({ top, bottom }) => {
      root.style.setProperty("--host-viewport-top", `${top}px`);
      root.style.setProperty("--host-viewport-bottom", `${bottom}px`);
    });
    return () => {
      unsubscribe();
      root.style.removeProperty("--host-viewport-top");
      root.style.removeProperty("--host-viewport-bottom");
    };
  }, [lease]);
}
