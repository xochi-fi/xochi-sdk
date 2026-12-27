/**
 * Whether the To card's last row has room in the rows above it on a phone
 * (`cd-field--folds`): the balance's digits whole beside the recipient,
 * whatever becomes of its symbol, and the notes clear of the token. Where not,
 * the card keeps that row.
 *
 * Measured from what stands in the same place folded or not, so the answer
 * never changes itself.
 */

import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Between the label, the balance and the recipient, and after the coin (phone.css). */
const GAP = 4;

export function useToFold(...changes: unknown[]): {
  ref: RefObject<HTMLDivElement | null>;
  fits: boolean;
} {
  const ref = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const card = ref.current;
    if (!card) return;
    const box = (selector: string) =>
      card.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
    const measure = (): void => {
      const row = box(".cd-field__row");
      const digits = box(".cd-balance__digits").width;
      const recipient = box(".cd-recipient-wrap").left || row.right;
      const balance = box(".cd-field__lead").right + box(".cd-balance > svg").width + 3 * GAP;
      const notes = row.left + box(".cd-field__notes").width;
      const token = box(".cd-token").left || row.right;
      setFits((digits === 0 || balance + digits <= recipient + 0.5) && notes <= token);
    };
    measure();
    // Webfonts change text widths after first paint (as useAmountFit).
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) measure();
    });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    for (const el of [card, card.querySelector(".cd-recipient-wrap")])
      if (el) observer?.observe(el);
    return () => {
      live = false;
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, changes);
  return { ref, fits };
}
