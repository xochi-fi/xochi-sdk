/**
 * Heights the embed frame must reach beyond `#root`, for an overlay portaled
 * to <body> (for example Candidate D Trust and route pickers). A `position: fixed` overlay is
 * capped at the frame's viewport, and the frame is sized from what the widget
 * reports (`xochi:resize`), which observes `#root` only: without this, an
 * overlay taller than the trade card scrolls inside a frame the host never
 * grows. `EmbedApp` reports the larger of `#root` and every extent set here;
 * with none set (classic, or no overlay open) it reports `#root` alone.
 */

import { useLayoutEffect, useRef, type RefObject } from "react";

const extents = new Map<object, number>();
const listeners = new Set<() => void>();
/** Owners whose extent is cleared after this task unless set again first. */
const releasing = new Set<object>();

/** Set (a height in CSS px) or clear (`null`) the extent `owner` needs. */
export function setFrameExtent(owner: object, height: number | null): void {
  releasing.delete(owner);
  const before = extents.get(owner) ?? null;
  if (height === null) extents.delete(owner);
  else extents.set(owner, Math.ceil(height));
  if ((extents.get(owner) ?? null) === before) return;
  for (const listener of listeners) listener();
}

/** The largest extent set, or 0. */
export function frameExtent(): number {
  return Math.max(0, ...extents.values());
}

/** Called after every change of `frameExtent()`. Returns an unsubscribe. */
export function onFrameExtent(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const inFlow = (element: Element): boolean => {
  const style = getComputedStyle(element);
  return style.display !== "none" && style.position !== "absolute" && style.position !== "fixed";
};

/**
 * An element's top and bottom margins as declared, in px, with `auto` as 0.
 * Read from the typed computed style (Chromium, WebKit), where `auto` stays
 * a keyword; `getComputedStyle` gives an auto margin's used value, the free
 * space it took, which would hold the frame at whatever height it has. Without
 * typed style (Firefox) margins count as 0: the picker's children set none
 * but `auto`, and its browser test runs in Chromium.
 */
function declaredMargins(element: Element): number {
  const map = (
    element as Element & { computedStyleMap?: () => StylePropertyMapReadOnly }
  ).computedStyleMap?.();
  if (map === undefined) return 0;
  const side = (property: string): number => {
    const value = map.get(property);
    return value instanceof CSSUnitValue && value.unit === "px" ? value.value : 0;
  };
  return side("margin-top") + side("margin-bottom");
}

/**
 * The height a fixed, full-frame overlay needs to show `panel` (a flex column
 * that stretches to the overlay) without scrolling: the panel's offset in the
 * overlay, its in-flow children and the gaps between them, its padding and
 * border, and the overlay's bottom padding. Summed from the children, not
 * read from the panel, because a stretched panel is never shorter than the
 * frame it is measured in: reading it would only ever grow the frame. A
 * child's own vertical margins count, except an `auto` one, which is free
 * space (`declaredMargins`). The offset is the overlay's own, never the
 * host viewport's inset over it: that moves as the host scrolls, and
 * growing the frame by it would move it again.
 */
export function overlayContentHeight(overlay: HTMLElement, panel: HTMLElement): number {
  const offset =
    panel.getBoundingClientRect().top - overlay.getBoundingClientRect().top + overlay.scrollTop;
  return (
    offset +
    panelContentHeight(panel) +
    (Number.parseFloat(getComputedStyle(overlay).paddingBottom) || 0)
  );
}

/**
 * The tallest step an overlay has shown since it opened, as a frame extent:
 * it only grows while the overlay is open, so the frame never shrinks between
 * steps. The panel itself stays its content's height at every step (no band
 * of empty panel; owner rule). It is also the extent's owner. Kept by
 * whoever outlives a remount of the overlay (`useOverlayHold`), so a remount
 * (the Trust picker on a network switch) keeps it; a release clears it only
 * when nothing takes it up again in the same task.
 */
export interface OverlayHold {
  frame: number;
}

/** A hold for the life of the calling component. */
export function useOverlayHold(): OverlayHold {
  return useRef<OverlayHold>({ frame: 0 }).current;
}

/**
 * Clear `hold`'s extent at the end of this task, unless it is set
 * again before then (a remount: the old overlay's cleanup, then the new one's
 * measure, in one commit). The frame never shrinks and grows back between them.
 */
function release(hold: OverlayHold): void {
  releasing.add(hold);
  queueMicrotask(() => {
    if (!releasing.delete(hold)) return;
    hold.frame = 0;
    setFrameExtent(hold, null);
  });
}

/** `panel`'s own height for its in-flow content: padding, border, children and gaps. */
function panelContentHeight(panel: HTMLElement): number {
  const style = getComputedStyle(panel);
  const px = (value: string): number => Number.parseFloat(value) || 0;
  const items = Array.from(panel.children).filter(inFlow) as HTMLElement[];
  const childHeight = (item: HTMLElement): number => {
    const box = item.getBoundingClientRect().height;
    const itemStyle = getComputedStyle(item);
    if (itemStyle.overflowY !== "auto" && itemStyle.overflowY !== "scroll") return box;
    // A flexed scroller's used box is capped by the current frame. Its scroll
    // height is the intrinsic content this measurement exists to request.
    return Math.max(
      box,
      item.scrollHeight + px(itemStyle.borderTopWidth) + px(itemStyle.borderBottomWidth),
    );
  };
  return (
    px(style.paddingTop) +
    px(style.borderTopWidth) +
    items.reduce((sum, item) => sum + childHeight(item) + declaredMargins(item), 0) +
    px(style.rowGap) * Math.max(0, items.length - 1) +
    px(style.paddingBottom) +
    px(style.borderBottomWidth)
  );
}

/**
 * While `active`, keep the frame at least as tall as `panel`'s content in
 * `overlay` (`overlayContentHeight`), re-measured after every render and on
 * any resize of the panel or its children, and held at the tallest step
 * (`OverlayHold`) until released (inactive or unmounted).
 * One owner for the hold's life, so a re-render never clears the extent
 * between two measures (the host would see the frame shrink and grow).
 */
export function useOverlayFrameExtent(
  active: boolean,
  overlay: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
  given?: OverlayHold,
): void {
  const own = useOverlayHold();
  const hold = given ?? own;
  const observer = useRef<ResizeObserver | null>(null);
  const measure = (): void => {
    const outer = overlay.current;
    const inner = panel.current;
    if (outer === null || inner === null) return;
    hold.frame = Math.max(hold.frame, overlayContentHeight(outer, inner));
    setFrameExtent(hold, hold.frame);
  };
  const latest = useRef(measure);
  latest.current = measure;

  useLayoutEffect(() => {
    if (!active) return undefined;
    if (typeof ResizeObserver !== "undefined")
      observer.current = new ResizeObserver(() => latest.current());
    return () => {
      observer.current?.disconnect();
      observer.current = null;
      release(hold);
    };
  }, [active, hold]);

  // Every render: children come and go with the flow's phase.
  useLayoutEffect(() => {
    const inner = panel.current;
    if (!active || overlay.current === null || inner === null) return;
    measure();
    const current = observer.current;
    if (current === null) return;
    current.disconnect();
    current.observe(inner);
    for (const child of Array.from(inner.children)) current.observe(child);
  });
}
