import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import { readRecentRecipientEntries } from "../../lib/recipient/recent.js";
import { RecipientChip } from "./RecipientChip.js";

/** Chromium leaves a focused chip cut off if part of it already shows. Keyboard
 *  focus only: a press must not move the chip out from under the pointer. */
function showFocused({ target }: FocusEvent<HTMLElement>) {
  if (target.matches(":focus-visible"))
    target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

const SIDES = ["start", "end"] as const;
type Side = (typeof SIDES)[number];
/** An arrow's width, and the fade's (send.css). */
const EDGE = 24;
const GUARD_MS = 500;

/**
 * One row that scrolls sideways, with an arrow over each end that has more
 * (send.css: a mouse only). The arrows are spans: Tab reaches every chip and the
 * list is read as a list, so nothing should focus, trap or name them.
 */
function ScrollRow({ items, children }: { items: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState<Record<Side, boolean>>({ start: false, end: false });
  /** The arrow last clicked. Once its side runs out it still takes clicks, unseen,
   *  while a mouse is on it and for `GUARD_MS` more: one click too many must not pick
   *  the chip under it. A finger is never on it: its "mouse" leaves when it likes. */
  const [held, setHeld] = useState<{ side: Side; over: boolean }>();
  const finger = useRef(false);
  useEffect(() => {
    if (!held || held.over) return;
    const timer = setTimeout(() => setHeld(undefined), GUARD_MS);
    return () => clearTimeout(timer);
    // `more`: the scroll a click starts may end later than the click's own guard.
  }, [held, more]);

  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const measure = () => {
      const { scrollLeft, scrollWidth, clientWidth } = element;
      const start = scrollLeft > 1;
      const end = scrollWidth - clientWidth - scrollLeft > 1;
      setMore((was) => (was.start === start && was.end === end ? was : { start, end }));
    };
    measure();
    element.addEventListener("scroll", measure, { passive: true });
    // The chips too: a font that loads late widens them, not the row.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    for (const box of [element, ...element.children]) observer?.observe(box);
    return () => {
      element.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [items]);

  /** The next chip that way goes to the row's start, clear of the arrow there. */
  const move = (side: Side) => {
    const element = row.current;
    if (!element) return;
    const from = element.getBoundingClientRect().left + EDGE;
    const offsets = Array.from(
      element.children,
      (chip) => chip.getBoundingClientRect().left - from,
    );
    const by =
      side === "end"
        ? offsets.find((offset) => offset > 1)
        : offsets.filter((offset) => offset < -1).at(-1);
    if (by === undefined) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    element.scrollTo({ left: element.scrollLeft + by, behavior: still ? "auto" : "smooth" });
  };

  return (
    <div className="recent-recipients__scroll">
      {/* Not a tab stop of its own, which some browsers make of a scroller: its buttons are. */}
      <div className="recent-recipients__row" ref={row} tabIndex={-1} onFocus={showFocused}>
        {children}
      </div>
      {SIDES.map((side) => (
        <span
          key={side}
          className={`recent-recipients__more recent-recipients__more--${side}`}
          aria-hidden="true"
          hidden={!more[side] && held?.side !== side}
          data-spent={more[side] ? undefined : ""}
          onPointerDown={(event) => {
            finger.current = event.pointerType === "touch";
          }}
          // Focus stays where it was.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setHeld({ side, over: !finger.current });
            move(side);
          }}
          onMouseLeave={() => setHeld((was) => was && { ...was, over: false })}
        >
          <svg viewBox="0 0 16 16">
            <path d={side === "start" ? "M10 3L5 8l5 5" : "M6 3l5 5-5 5"} />
          </svg>
        </span>
      ))}
    </div>
  );
}

/** Whether another entry has this one's name at another address: a pasted address
 *  keeps the name it had, which may since have moved. */
function sharesName(recipient: ResolvedRecipient, all: readonly ResolvedRecipient[]): boolean {
  return all.some(
    (other) =>
      other.name?.toLowerCase() === recipient.name?.toLowerCase() &&
      other.address?.toLowerCase() !== recipient.address?.toLowerCase(),
  );
}

/** Send's and Swap's recipient sheet's. */
export function RecentRecipients({ onSelect }: { onSelect: (input: string) => void }) {
  const recent = readRecentRecipientEntries();
  if (!recent.length) return null;

  return (
    <section className="recent-recipients" aria-label="Recent recipients">
      <p>Recent</p>
      <ScrollRow items={recent.map(({ input }) => input).join()}>
        {recent.map((recipient) => (
          <button
            className="recent-recipients__pick"
            key={recipient.input}
            type="button"
            onClick={() => onSelect(recipient.input)}
          >
            {/* Stored, not re-resolved: no avatar lookup (RecipientChip). */}
            <RecipientChip recipient={recipient} stored nameOnly={!sharesName(recipient, recent)} />
          </button>
        ))}
      </ScrollRow>
    </section>
  );
}
