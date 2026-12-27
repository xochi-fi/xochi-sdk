/**
 * What of a From or To card's last row has room in the rows above it on a
 * phone, as the classes phone.css lays out. The balance's digits always stay
 * whole, whatever becomes of its symbol.
 *
 * Measured from what is as wide in one layout as in another, so the answer
 * never changes itself.
 */

import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Between the label, the balance and the recipient, and after the coin (phone.css). */
const GAP = 4;
/** Between the dollar value and the timer. */
const NOTES_GAP = 6;
/** Text a fraction of a pixel over still clears its neighbour's own padding. */
const SLACK = 0.5;

const box = (card: Element, selector: string): DOMRect =>
  card.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
const besideToken = (card: Element): number => {
  const row = box(card, ".cd-field__row");
  return (box(card, ".cd-token").left || row.right) - row.left + SLACK;
};

/**
 * To: the balance goes up beside the recipient, the notes under the amount.
 * Whichever has no room there takes a line below; a timer beside a balance
 * that is below shares its line.
 */
export function toFold(card: Element): string {
  const digits = box(card, ".cd-balance__digits").width;
  const recipient = box(card, ".cd-recipient-wrap").left || box(card, ".cd-field__row").right;
  const coin = box(card, ".cd-balance > svg").width;
  const start = box(card, ".cd-field__lead").right + coin + 3 * GAP;
  const balanceUp = digits === 0 || start + digits <= recipient + SLACK;
  const [usd, timer] = [box(card, ".cd-note--usd").width, box(card, ".cd-note--timer").width];
  const notes = usd + timer + (usd && timer ? NOTES_GAP : 0);
  const notesUp = (balanceUp ? notes : usd) <= besideToken(card);
  return `cd-field--folds${balanceUp ? "" : " cd-field--balance-below"}${notesUp ? "" : " cd-field--notes-below"}`;
}

/**
 * From: the flip button's square stands in the middle of the last row. A note
 * that would reach it goes up under the amount; so does any note where the
 * balance is too long for its half, which then keeps clear above the square.
 */
export function fromFold(card: Element): string {
  const half = box(card, ".cd-field__row").width / 2;
  if (half === 0) return "";
  const note = box(card, ".cd-note").width;
  // 8 px past the middle, the foot's 8 px gap, the coin and its 4 px, less 7 px of padding.
  const long = 25 + box(card, ".cd-balance__digits").width > half + SLACK;
  if (!(long || note > half - 14) || note > besideToken(card)) return "";
  return `cd-field--tucks${long ? " cd-field--long-balance" : ""}`;
}

export function useCardFold(
  fold: (card: Element) => string,
  ...changes: unknown[]
): { ref: RefObject<HTMLDivElement | null>; className: string } {
  const ref = useRef<HTMLDivElement>(null);
  const [className, setClassName] = useState("");
  useLayoutEffect(() => {
    const card = ref.current;
    if (!card) return;
    const measure = (): void => setClassName(fold(card));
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
  return { ref, className };
}
