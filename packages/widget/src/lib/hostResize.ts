import { useEffect } from "react";
import { frameExtent, onFrameExtent } from "./frameExtent.js";
import type { HostBridgeLease } from "./hostBridge.js";

/**
 * Report the content height to the embedding page (`xochi:resize`) so it can
 * size the iframe: `#root`, or an open overlay's content where that is taller
 * (`frameExtent.ts`). Once the host reports the frame's visible part
 * (widget-lib's `viewport` option), overlays fit inside it and scroll there
 * (`useHostViewport`), so only `#root` is reported: the frame no longer grows
 * under them. No-op unless framed by a host using @xochi/widget-lib.
 */
export function useHostResize(lease: HostBridgeLease): void {
  useEffect(() => {
    const root = document.getElementById("root");
    const { bridge } = lease;
    if (!lease.active || !bridge || !root) return;
    let viewport = false;
    const report = () =>
      bridge.resize(Math.max(root.getBoundingClientRect().height, viewport ? 0 : frameExtent()));
    const observer = new ResizeObserver(report);
    observer.observe(root);
    const unsubscribe = onFrameExtent(report);
    const unsubscribeViewport = bridge.onViewport(() => {
      if (viewport) return;
      viewport = true;
      report();
    });
    return () => {
      observer.disconnect();
      unsubscribe();
      unsubscribeViewport();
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
