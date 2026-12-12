/**
 * Heights the embed frame must reach beyond `#root`, for an overlay portaled
 * to <body> (the Candidate D Trust picker). A `position: fixed` overlay is
 * capped at the frame's viewport, and the frame is sized from what the widget
 * reports (`xochi:resize`), which observes `#root` only: without this, an
 * overlay taller than the trade card scrolls inside a frame the host never
 * grows. `EmbedApp` reports the larger of `#root` and every extent set here;
 * with none set (classic, or no overlay open) it reports `#root` alone.
 */

import { useLayoutEffect, useRef, type RefObject } from "react";

const extents = new Map<object, number>();
const listeners = new Set<() => void>();

/** Set (a height in CSS px) or clear (`null`) the extent `owner` needs. */
export function setFrameExtent(owner: object, height: number | null): void {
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
  const style = getComputedStyle(panel);
  const px = (value: string): number => Number.parseFloat(value) || 0;
  const items = Array.from(panel.children).filter(inFlow) as HTMLElement[];
  const content =
    items.reduce(
      (sum, item) => sum + item.getBoundingClientRect().height + declaredMargins(item),
      0,
    ) +
    px(style.rowGap) * Math.max(0, items.length - 1);
  const offset =
    panel.getBoundingClientRect().top - overlay.getBoundingClientRect().top + overlay.scrollTop;
  return (
    offset +
    px(style.paddingTop) +
    px(style.borderTopWidth) +
    content +
    px(style.paddingBottom) +
    px(style.borderBottomWidth) +
    px(getComputedStyle(overlay).paddingBottom)
  );
}

/**
 * While `active`, keep the frame at least as tall as `panel`'s content in
 * `overlay` (`overlayContentHeight`), re-measured after every render and on
 * any resize of the panel or its children, and held at the tallest step until
 * cleared (inactive or unmounted).
 * One owner for the hook's life, so a re-render never clears the extent
 * between two measures (the host would see the frame shrink and grow).
 */
export function useOverlayFrameExtent(
  active: boolean,
  overlay: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
): void {
  const owner = useRef({}).current;
  const observer = useRef<ResizeObserver | null>(null);
  // The tallest step so far: the frame never shrinks between steps while the
  // overlay is open, so the action at the panel's foot does not move.
  const held = useRef(0);
  const hold = (height: number): number => {
    held.current = Math.max(held.current, height);
    return held.current;
  };

  useLayoutEffect(() => {
    if (!active) return undefined;
    const measure = () => {
      const outer = overlay.current;
      const inner = panel.current;
      if (outer !== null && inner !== null)
        setFrameExtent(owner, hold(overlayContentHeight(outer, inner)));
    };
    if (typeof ResizeObserver !== "undefined") observer.current = new ResizeObserver(measure);
    return () => {
      observer.current?.disconnect();
      observer.current = null;
      held.current = 0;
      setFrameExtent(owner, null);
    };
  }, [active, owner, overlay, panel]);

  // Every render: children come and go with the flow's phase.
  useLayoutEffect(() => {
    const outer = overlay.current;
    const inner = panel.current;
    if (!active || outer === null || inner === null) return;
    setFrameExtent(owner, hold(overlayContentHeight(outer, inner)));
    const current = observer.current;
    if (current === null) return;
    current.disconnect();
    current.observe(inner);
    for (const child of Array.from(inner.children)) current.observe(child);
  });
}
