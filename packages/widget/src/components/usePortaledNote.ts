/**
 * Shared placement and dismissal for Candidate D's small body-portaled notes.
 * The portal stays outside its card, so opening one cannot change the card's
 * height or introduce an inner scrollbar.
 */

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

const GAP = 6;

export type PortaledNoteCloseReason = "escape" | "outside";

export function usePortaledNote<TAnchor extends HTMLElement, TNote extends HTMLElement>({
  open,
  onClose,
}: {
  open: boolean;
  onClose: (reason: PortaledNoteCloseReason) => void;
}): {
  anchorRef: RefObject<TAnchor | null>;
  noteRef: RefObject<TNote | null>;
  place: { x: number; y: number } | null;
} {
  const anchorRef = useRef<TAnchor | null>(null);
  const noteRef = useRef<TNote | null>(null);
  const [place, setPlace] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || anchorRef.current === null || noteRef.current === null) return;
    const at = anchorRef.current.getBoundingClientRect();
    const box = noteRef.current.getBoundingClientRect();
    let y = at.top - GAP - box.height;
    if (y < GAP) y = at.bottom + GAP;
    const x = Math.max(
      GAP,
      Math.min(window.innerWidth - GAP - box.width, at.left + at.width / 2 - box.width / 2),
    );
    setPlace({ x, y });
  }, [open]);

  useEffect(() => {
    if (!open) {
      setPlace(null);
      return undefined;
    }
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (anchorRef.current?.contains(target) === true || noteRef.current?.contains(target) === true);
    // Selecting text in a note moves focus off the opener to nothing. That is
    // not an outside dismissal.
    let pressedInNote = false;
    const outside = (event: Event) => {
      pressedInNote =
        event.target instanceof Node && noteRef.current?.contains(event.target) === true;
      if (!inside(event.target)) onClose("outside");
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose("escape");
    };
    const focusOut = (event: FocusEvent) => {
      if (pressedInNote) return;
      if (inside(event.target) && !inside(event.relatedTarget)) onClose("outside");
    };
    const closeOutside = () => onClose("outside");
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusout", focusOut, true);
    window.addEventListener("blur", closeOutside);
    window.addEventListener("resize", closeOutside);
    document.addEventListener("scroll", closeOutside, true);
    return () => {
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusout", focusOut, true);
      window.removeEventListener("blur", closeOutside);
      window.removeEventListener("resize", closeOutside);
      document.removeEventListener("scroll", closeOutside, true);
    };
  }, [open, onClose]);

  return { anchorRef, noteRef, place };
}
