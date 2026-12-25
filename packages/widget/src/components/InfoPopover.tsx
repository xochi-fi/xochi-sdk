/**
 * Secondary copy behind an (i) button. Click or tap opens a small panel; hover
 * alone would fail on touch and for keyboard users. Escape closes it and puts
 * focus back on the button; a press outside closes it. The panel stays in the
 * DOM (hidden) so the button's aria-controls always resolves.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { InfoButton } from "./InfoButton.js";

export function InfoPopover({
  label,
  align = "end",
  className,
  icon,
  children,
}: {
  /** Names the button and the dialog. */
  label: string;
  /** Which edge of the button the panel lines up with. */
  align?: "start" | "end";
  className?: string;
  /** The button's mark instead of the (i) (`InfoButton`). */
  icon?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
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
