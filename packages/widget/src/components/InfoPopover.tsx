/**
 * Secondary copy behind an (i) button. Click or tap opens a small panel; hover
 * alone would fail on touch and for keyboard users. Escape closes it and puts
 * focus back on the button; a press outside closes it. The panel stays in the
 * DOM (hidden) so the button's aria-controls always resolves.
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { setFrameExtent } from "../lib/frameExtent.js";
import { InfoButton } from "./InfoButton.js";

export function InfoPopover({
  label,
  align = "end",
  className,
  icon,
  extendsFrame = false,
  children,
}: {
  /** Names the button and the dialog. */
  label: string;
  /** Which edge of the button the panel lines up with. */
  align?: "start" | "end";
  className?: string;
  /** The button's mark instead of the (i) (`InfoButton`). */
  icon?: ReactNode;
  /** The embed frame grows to hold the panel: it can end below the page. */
  extendsFrame?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !extendsFrame || !panel.current) return;
    setFrameExtent(panel, panel.current.getBoundingClientRect().bottom + window.scrollY + 8);
    return () => setFrameExtent(panel, null);
  }, [open, extendsFrame]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onPress = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, [open]);
  return (
    <div ref={wrap} className={`info-popover${className ? ` ${className}` : ""}`}>
      <InfoButton
        ref={button}
        label={label}
        expanded={open}
        controls={id}
        icon={icon}
        onClick={() => setOpen((value) => !value)}
      />
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-label={label}
        hidden={!open}
        className={`info-popover__panel info-popover__panel--${align}`}
      >
        {children}
      </div>
    </div>
  );
}
