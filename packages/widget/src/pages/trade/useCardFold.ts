/**
 * What of a From or To card's last row has room in the rows above it on a
 * phone, as the classes phone.css lays out, and whether a wider frame's one
 * line has room for the word "Balance:" (`cd-field--wordless`, swap.css). The
 * balance's digits always stay whole, whatever becomes of its symbol.
 *
 * Measured from what is as wide in one layout as in another, so the answer
 * never changes itself.
 */

import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Between the label, the balance and the recipient, and after the coin (phone.css). */
const GAP = 4;
/** Between the dollar value and the timer: on a phone, and wider. */
const NOTES_GAP = 6;
const WIDE_NOTES_GAP = 10;
/** The timer at "60s", so counting down to "9s" moves nothing. */
const TIMER = 38.4;
/** Text a fraction of a pixel over still clears its neighbour's own padding. */
const SLACK = 0.5;

const box = (card: Element, selector: string): DOMRect =>
  card.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
/**
 * How wide a part of the balance is when shown whole. It may be cut or only
 * read out, so this counts its characters: the font is monospaced, and the
 * digits always stand at their own width.
 */
const whole = (card: Element, part: string): number => {
  const digits = card.querySelector(".cd-balance__digits");
  const count = digits?.textContent?.length ?? 0;
  const text = card.querySelector(part)?.textContent?.length ?? 0;
  return digits && count ? (digits.getBoundingClientRect().width / count) * text : 0;
};
const word = (card: Element): number => whole(card, ".cd-balance__word");
const besideToken = (card: Element): number => {
  const row = box(card, ".cd-field__row");
  return (box(card, ".cd-token").left || row.right) - row.left + SLACK;
};

/**
 * To: the balance goes up beside the recipient, the notes under the amount.
 * A balance or a dollar value with no room there is read out and not shown,
 * and the timer goes up in that balance's place (phone.css).
 */
export function toFold(card: Element): string {
  const digits = box(card, ".cd-balance__digits").width;
  const recipient = box(card, ".cd-recipient-wrap").left || box(card, ".cd-field__row").right;
  const coin = box(card, ".cd-balance > svg").width;
  const start = box(card, ".cd-field__lead").right + coin + 3 * GAP;
  const usd = box(card, ".cd-note--usd").width;
  const shown = box(card, ".cd-note--timer").width;
  const timer = shown && Math.max(shown, TIMER);
  const notes = usd + timer + (usd && timer ? NOTES_GAP : 0);
  // The balance gives way to the timer where the notes have no room together.
  const balanceUp =
    digits === 0 || (start + digits <= recipient + SLACK && notes <= besideToken(card));
  const notesUp = (balanceUp ? notes : usd) <= besideToken(card);
  // The foot's 8 px gap, the coin and its 4 px.
  const least = usd + timer + (usd && timer ? WIDE_NOTES_GAP : 0) + 8 + coin + GAP + digits;
  const wide = least + word(card) + whole(card, ".cd-balance__symbol");
  const { width } = box(card, ".cd-field__row");
  return [
    "cd-field--folds",
    balanceUp ? "" : "cd-field--balance-below",
    notesUp ? "" : "cd-field--notes-below",
    width > 0 && digits > 0 && notes > 0 && least > width ? "cd-field--foot-full" : "",
    wide > width && least <= width ? "cd-field--wordless" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * From: the flip button's square stands in the middle of the last row. A note
 * that would reach it goes up under the amount; so does any note where the
 * balance is too long for its half. What still would keeps clear above it.
 */
export function fromFold(card: Element): string {
  const half = box(card, ".cd-field__row").width / 2;
  if (half === 0) return "";
  const note = box(card, ".cd-note").width;
  // 8 px past the middle, the foot's 8 px gap, the coin and its 4 px, less 7 px of padding.
  const digits = 25 + box(card, ".cd-balance__digits").width;
  const long = digits > half + SLACK;
  const reaches = long || note > half - 14;
  const tucks = reaches && note <= besideToken(card);
  return [
    tucks ? "cd-field--tucks" : "",
    long || (reaches && !tucks) ? "cd-field--above-flip" : "",
    digits + word(card) + whole(card, ".cd-balance__symbol") > half + SLACK
      ? "cd-field--wordless"
      : "",
  ]
    .filter(Boolean)
    .join(" ");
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
