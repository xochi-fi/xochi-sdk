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
import { usePortaledNote } from "./usePortaledNote.js";

/** How long a hover-opened note waits for the pointer to reach it. */
const CLOSE_DELAY_MS = 300;

type Opened = "hover" | "click";

export function InfoTip({
  label,
  children,
  className,
  onFocusLost,
}: {
  /** The button's accessible name ("About the record"). */
  label: string;
  children: ReactNode;
  className?: string;
  /** The icon is being removed with keyboard focus on it. */
  onFocusLost?: () => void;
}) {
  const id = useId();
  const [opened, setOpened] = useState<Opened | null>(null);
  const open = opened !== null;

  const close = useCallback(() => {
    setOpened(null);
  }, []);
  const {
    anchorRef: button,
    noteRef: note,
    place,
  } = usePortaledNote<HTMLButtonElement, HTMLDivElement>({ open, onClose: close });

  const focusLost = useRef(onFocusLost);
  useLayoutEffect(() => {
    focusLost.current = onFocusLost;
  });
  // Runs before the icon leaves the page, while it still has focus.
  useLayoutEffect(() => {
    const icon = button.current;
    return () => {
      if (icon !== null && document.activeElement === icon) focusLost.current?.();
    };
  }, [button]);

  // A hover-opened note closes a moment after the pointer leaves the icon,
  // unless it reaches the note first (WCAG 1.4.13: hoverable).
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stay = () => clearTimeout(leaving.current);
  const leaveSoon = () => {
    stay();
    leaving.current = setTimeout(close, CLOSE_DELAY_MS);
  };
  useEffect(() => stay, []);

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
