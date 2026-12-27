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

/**
 * One row that scrolls sideways, with an arrow over each end that has more
 * (send.css: a mouse only). The arrows are spans: Tab reaches every chip and the
 * list is read as a list, so nothing should focus, trap or name them.
 */
function ScrollRow({ items, children }: { items: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState<Record<Side, boolean>>({ start: false, end: false });
  /** The arrow under the pointer since its click. It takes clicks, unseen, once its
   *  side runs out: the second of a double click must not pick the chip under it. */
  const [held, setHeld] = useState<Side>();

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
          hidden={!more[side] && held !== side}
          data-spent={more[side] ? undefined : ""}
          // Focus stays where it was.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setHeld(side);
            move(side);
          }}
          onMouseLeave={() => setHeld(undefined)}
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

export function RecentRecipients({
  onSelect,
  oneRow = false,
}: {
  onSelect: (input: string) => void;
  /** Send: one row that scrolls sideways (send.css). Swap's recipient sheet stacks them. */
  oneRow?: boolean;
}) {
  const recent = readRecentRecipientEntries();
  if (!recent.length) return null;

  const picks = recent.map((recipient) => (
    <button
      className="recent-recipients__pick"
      key={recipient.input}
      type="button"
      onClick={() => onSelect(recipient.input)}
    >
      {/* Stored, not re-resolved: no avatar lookup (RecipientChip). */}
      <RecipientChip
        recipient={recipient}
        stored
        nameOnly={oneRow && !sharesName(recipient, recent)}
      />
    </button>
  ));
  return (
    <section className="recent-recipients" aria-label="Recent recipients">
      <p>Recent</p>
      {oneRow ? (
        <ScrollRow items={recent.map(({ input }) => input).join()}>{picks}</ScrollRow>
      ) : (
        picks
      )}
    </section>
  );
}
