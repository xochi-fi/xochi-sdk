/**
 * Candidate D's (i): a short note behind an info icon, in place of a text
 * disclosure ("what it reveals", How it works). The note is portaled to
 * <body> at a fixed position beside the icon, so opening it never grows or
 * scrolls the panel it belongs to (owner rule: nothing scrolls inside the
 * widget).
 *
 * - Opens on click, tap, Enter or Space (it is a button), and on mouse or pen
 *   hover; a hover-opened note closes when the pointer leaves, a clicked one
 *   stays until a second click, a pointer down elsewhere, or Escape.
 * - Escape closes it and stops there: the picker or sheet around it stays open.
 * - `aria-expanded` and `aria-controls` name the note; while it is open the
 *   button is also `aria-describedby` it, so a screen reader reads the words.
 * - The icon is drawn 18 px; its box is 44 px (candidate-d/info.css).
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

/** Gap between the icon and the note, and the note's inset from the viewport's edge. */
const GAP = 6;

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

  // A pointer down anywhere but the icon or the note, a scroll or a resize closes it.
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (button.current?.contains(target) === true || note.current?.contains(target) === true)
      )
        return;
      close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [open, close]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  const hover = (event: PointerEvent<HTMLButtonElement>, entering: boolean) => {
    if (event.pointerType === "touch") return;
    if (entering && opened === null) setOpened("hover");
    if (!entering && opened === "hover") close();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={className === undefined ? "cd-info" : `cd-info ${className}`}
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={open ? id : undefined}
        onClick={() => (opened === "click" ? close() : setOpened("click"))}
        onKeyDown={onKeyDown}
        onPointerEnter={(event) => hover(event, true)}
        onPointerLeave={(event) => hover(event, false)}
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
