import { useEffect, type RefObject } from "react";

/**
 * Keeps focus inside a modal sub-page while it is open: focus that lands
 * outside it (a click on something behind, a host script) or falls to the
 * body is sent to `fallback`. It acts a frame later and only while the
 * sub-page is still mounted, because closing one moves focus to its opener
 * on purpose and then unmounts it. Pairs with useFocusTrap, which wraps Tab.
 */
export function useFocusKeeper(
  open: boolean,
  root: RefObject<HTMLElement | null>,
  fallback: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!open) return;
    const element = root.current;
    const doc = element?.ownerDocument ?? document;
    const recheck = (): void => {
      requestAnimationFrame(() => {
        const current = root.current;
        if (!current) return;
        const focused = doc.activeElement;
        if (focused === null || focused === doc.body || !current.contains(focused))
          fallback.current?.focus();
      });
    };
    const onFocusIn = (event: FocusEvent): void => {
      const current = root.current;
      if (current && event.target instanceof Node && !current.contains(event.target)) recheck();
    };
    const onFocusOut = (event: FocusEvent): void => {
      if (event.relatedTarget === null) recheck();
    };
    doc.addEventListener("focusin", onFocusIn);
    element?.addEventListener("focusout", onFocusOut);
    return () => {
      doc.removeEventListener("focusin", onFocusIn);
      element?.removeEventListener("focusout", onFocusOut);
    };
  }, [open, root, fallback]);
}
