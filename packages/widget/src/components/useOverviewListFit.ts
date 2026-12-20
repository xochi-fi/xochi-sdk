import { useLayoutEffect, useState, type RefObject } from "react";
import { useFrameCeiling } from "../lib/frameCeiling.js";

/** Candidate D's list height without a ceiling (`--cd-overview-list-max`). */
const LIST_MAX = 236;
/** Two rows and a half: the list still reads as a list. */
const LIST_MIN = 120;

/**
 * The height the overview's Tokens or History list may take so the widget
 * ends at the visible fold (`useFrameCeiling`): the list scrolls inside the
 * card instead of the page scrolling (item 527). The panel's height plus the
 * space left under the ceiling (negative when over it), between LIST_MIN and
 * LIST_MAX. Null with no ceiling known: the stylesheet's own cap holds.
 */
export function useOverviewListFit(overview: RefObject<HTMLElement | null>): number | null {
  const ceiling = useFrameCeiling();
  const [fit, setFit] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = overview.current;
    const root = document.getElementById("root");
    if (ceiling === null || element === null || root === null) {
      setFit(null);
      return;
    }
    const measure = (): void => {
      const panel = element.querySelector<HTMLElement>(".wallet-overview__panel:not([hidden])");
      if (panel === null) return;
      const room =
        panel.getBoundingClientRect().height + ceiling - root.getBoundingClientRect().height;
      const next = Math.floor(Math.min(LIST_MAX, Math.max(LIST_MIN, room)));
      setFit((previous) => (previous === next ? previous : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [overview, ceiling]);
  return fit;
}
