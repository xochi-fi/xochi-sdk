import { useEffect, useRef } from "react";

/**
 * Traps focus inside a modal dialog.
 * - Focuses the first focusable element on mount
 * - Wraps Tab/Shift+Tab at boundaries
 * - Counts only what Tab can reach: a `summary`, never a control inside a
 *   closed `<details>` or a `hidden` / `inert` subtree, so the wrap happens on
 *   the real last stop and focus never leaves the dialog
 * - Restores focus to trigger element on unmount
 */
/** Whether Tab can reach `element`: not in a closed details body or a hidden subtree. */
function reachable(element: HTMLElement, container: HTMLElement): boolean {
  if (element.closest("[hidden], [inert]") !== null) return false;
  for (
    let details = element.parentElement?.closest("details");
    details && container.contains(details);
    details = details.parentElement?.closest("details")
  ) {
    const ownSummary = element.tagName === "SUMMARY" && element.parentElement === details;
    if (!details.open && !ownSummary) return false;
  }
  return true;
}

export function useFocusTrap<T extends HTMLElement>(active = true) {
  const ref = useRef<T>(null);
  const previousFocus = useRef<Element | null>(null);

  useEffect(() => {
    if (!active) return;
    previousFocus.current = document.activeElement;
    const container = ref.current;
    if (!container) return;

    const focusableSelector =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

    const getFocusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter(
        (element) => element.tabIndex >= 0 && reachable(element, container),
      );

    // Focus first focusable element
    const focusable = getFocusable();
    if (focusable.length > 0) {
      focusable[0].focus();
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const elements = getFocusable();
      if (elements.length === 0) return;

      const first = elements[0];
      const last = elements[elements.length - 1];

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    container.addEventListener("keydown", handleKeyDown);
    return () => {
      container.removeEventListener("keydown", handleKeyDown);
      // Restore focus
      if (previousFocus.current instanceof HTMLElement) {
        previousFocus.current.focus();
      }
    };
  }, [active]);

  return ref;
}
