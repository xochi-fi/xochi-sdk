/**
 * When a new step may take keyboard focus: focus was already in the card (even
 * on a control the step removed), or nothing has focus and the user acted. A
 * background read never pulls focus out of a field elsewhere on the page.
 */

import { useRef, type RefObject } from "react";

const nothingFocused = (): boolean =>
  document.activeElement === null || document.activeElement === document.body;

export function useStepFocus(
  card: RefObject<HTMLElement | null>,
  heading: RefObject<HTMLElement | null>,
): (acted: boolean) => void {
  // Read while rendering: by the effect the focused control may be gone.
  const inCard = useRef(false);
  inCard.current = card.current?.contains(document.activeElement) ?? false;
  return (acted) => {
    if (inCard.current || (acted && nothingFocused())) heading.current?.focus();
  };
}
