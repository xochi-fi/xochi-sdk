/**
 * Candidate D's (i): a short note behind an info icon, in place of a text
 * disclosure ("what it reveals", How it works). The note is portaled to
 * <body> at a fixed position beside the icon, so opening it never grows or
 * scrolls the panel it belongs to (owner rule: nothing scrolls inside the
 * widget).
 *
 * - Opens on click, tap, Enter or Space (it is a button), and on a mouse or
 *   pen that moves over it (never on a pointer resting where it appears).
 * - WCAG 1.4.13: a hover-opened note stays while the pointer moves onto it
 *   and closes a moment after it leaves both; a clicked one stays until a
 *   second click. Either closes on Escape from anywhere (which stops there:
 *   the picker or sheet around it stays open), a pointer down elsewhere,
 *   focus leaving both the icon and the note (not a press on the note's own
 *   text, so it can be selected), or the window losing focus.
 * - While it is open, `aria-expanded`, `aria-controls` and
 *   `aria-describedby` name the note, so a screen reader reads the words.
 * - The icon is drawn 18 px; its box is 44 px (candidate-d/info.css).
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

/** Gap between the icon and the note, and the note's inset from the viewport's edge. */
const GAP = 6;
/** How long a hover-opened note waits for the pointer to reach it. */
const CLOSE_DELAY_MS = 300;

type Opened = "hover" | "click";

export function InfoTip({
  label,
  children,
  className,
}: {
  /** The button's accessible name ("About the record"). */
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement | null>(null);
  const note = useRef<HTMLDivElement | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [place, setPlace] = useState<{ x: number; y: number } | null>(null);
  const open = opened !== null;

  const close = useCallback(() => {
    setOpened(null);
    setPlace(null);
  }, []);

  // Beside the icon: above it, else below; inside the viewport.
  useLayoutEffect(() => {
    if (!open || button.current === null || note.current === null) return;
    const at = button.current.getBoundingClientRect();
    const box = note.current.getBoundingClientRect();
    let y = at.top - GAP - box.height;
    if (y < GAP) y = at.bottom + GAP;
    const x = Math.max(
      GAP,
      Math.min(window.innerWidth - GAP - box.width, at.left + at.width / 2 - box.width / 2),
    );
    setPlace({ x, y });
  }, [open]);

  // A hover-opened note closes a moment after the pointer leaves the icon,
  // unless it reaches the note first (WCAG 1.4.13: hoverable).
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stay = () => clearTimeout(leaving.current);
  const leaveSoon = () => {
    stay();
    leaving.current = setTimeout(close, CLOSE_DELAY_MS);
  };
  useEffect(() => stay, []);

  // While open (WCAG 1.4.13: dismissible): Escape closes it from anywhere and
  // stops there (the picker or sheet around it stays open); a pointer down
  // anywhere but the icon or the note, a scroll, a resize, focus leaving both
  // the icon and the note, or the window losing focus (a click on the host
  // page outside the frame) closes it.
  useEffect(() => {
    if (!open) return undefined;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (button.current?.contains(target) === true || note.current?.contains(target) === true);
    // A pointer down on the note's own text (to select or copy it) moves
    // focus off the (i) to nothing: that focusout is not a leave.
    let pressedInNote = false;
    const outside = (event: Event) => {
      pressedInNote = event.target instanceof Node && note.current?.contains(event.target) === true;
      if (!inside(event.target)) close();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const focusOut = (event: FocusEvent) => {
      if (pressedInNote) return;
      if (inside(event.target) && !inside(event.relatedTarget)) close();
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusout", focusOut, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusout", focusOut, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [open, close]);

  // Hover opens on a pointer that moves over the icon, never on one resting
  // where the icon appears (`pointerenter` fires then too).
  const hoverMove = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    stay();
    if (opened === null) setOpened("hover");
  };
  const hoverLeave = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch" || opened !== "hover") return;
    leaveSoon();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={className === undefined ? "cd-info" : `cd-info ${className}`}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-describedby={open ? id : undefined}
        onClick={() => {
          stay();
          if (opened === "click") close();
          else setOpened("click");
        }}
        onPointerMove={hoverMove}
        onPointerLeave={hoverLeave}
      >
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10 9v5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="10" cy="6.5" r="1" fill="currentColor" />
        </svg>
      </button>
      {open &&
        createPortal(
          <div
            ref={note}
            id={id}
            role="tooltip"
            className="cd-info-note"
            onPointerEnter={stay}
            onPointerLeave={hoverLeave}
            style={{
              left: `${String(place?.x ?? 0)}px`,
              top: `${String(place?.y ?? 0)}px`,
              visibility: place === null ? "hidden" : "visible",
            }}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
