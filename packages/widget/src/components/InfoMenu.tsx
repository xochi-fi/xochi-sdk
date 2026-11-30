/**
 * A short action menu behind an (i) button: copy a value, or open a link in a
 * new tab. Same trigger and panel as `InfoPopover`, but a menu: opening it
 * focuses the first item, arrows and Home/End move between items, Escape closes
 * it and returns focus to the button without closing an enclosing dialog, and
 * Tab or a press outside closes it. Copy reports "Copied" in the item and in a
 * polite status region for screen readers.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { TIMEOUTS } from "../config.js";
import { InfoButton } from "./InfoButton.js";

export type InfoMenuItem =
  | { readonly kind: "copy"; readonly label: string; readonly value: string }
  | { readonly kind: "link"; readonly label: string; readonly href: string };

/** Room the panel needs below the button before it opens upward instead. */
const PANEL_ROOM_PX = 112;

function scrollParent(node: HTMLElement): HTMLElement | null {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (overflowY === "auto" || overflowY === "scroll") return el;
  }
  return null;
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="info-menu__icon">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5V3.75c0-.69-.56-1.25-1.25-1.25h-5.5c-.69 0-1.25.56-1.25 1.25v5.5c0 .69.56 1.25 1.25 1.25H5.5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="info-menu__icon">
      <path d="M3 8.5l3.25 3L13 4.5" />
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="info-menu__icon">
      <path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v3c0 .55-.45 1-1 1h-7c-.55 0-1-.45-1-1v-7c0-.55.45-1 1-1h3" />
    </svg>
  );
}

export function InfoMenu({
  label,
  items,
  className,
  tabIndex,
}: {
  /** Names the button and the menu. */
  label: string;
  items: readonly InfoMenuItem[];
  className?: string;
  /** For a roving list: -1 keeps the button out of the Tab order. */
  tabIndex?: number;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const [copied, setCopied] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const menuItems = (): HTMLElement[] =>
    Array.from(panel.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  const close = (refocus: boolean): void => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    menuItems()[0]?.focus();
    const onPress = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPress);
    return () => document.removeEventListener("pointerdown", onPress);
  }, [open]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), TIMEOUTS.clipboardFeedback);
    return () => clearTimeout(timer);
  }, [copied]);

  const toggle = (): void => {
    if (!open && button.current) {
      const bottom = button.current.getBoundingClientRect().bottom;
      const parent = scrollParent(button.current);
      const limit = parent ? parent.getBoundingClientRect().bottom : window.innerHeight;
      setUp(limit - bottom < PANEL_ROOM_PX);
    }
    setOpen((value) => !value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!open) return;
    if (event.key === "Escape") {
      // Stop here: the picker closes itself on Escape too.
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    const list = menuItems();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "ArrowDown"
        ? (at + 1) % list.length
        : event.key === "ArrowUp"
          ? (at - 1 + list.length) % list.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? list.length - 1
              : -1;
    if (next < 0 || at < 0) return;
    event.preventDefault();
    event.stopPropagation();
    list[next]?.focus();
  };

  const copy = async (value: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // A refused clipboard leaves the item as it was; the value stays visible
      // in the explorer link and the row.
    }
  };

  return (
    <div
      ref={wrap}
      className={`info-popover info-menu${className ? ` ${className}` : ""}`}
      onKeyDown={onKeyDown}
    >
      <InfoButton
        ref={button}
        label={label}
        expanded={open}
        controls={id}
        haspopup="menu"
        tabIndex={tabIndex}
        onClick={toggle}
      />
      <div
        ref={panel}
        id={id}
        role="menu"
        aria-label={label}
        hidden={!open}
        className={`info-popover__panel info-popover__panel--end info-menu__panel${up ? " info-menu__panel--up" : ""}`}
      >
        {items.map((item) =>
          item.kind === "copy" ? (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="info-menu__item"
              onClick={() => void copy(item.value)}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
              {copied ? "Copied" : item.label}
            </button>
          ) : (
            <a
              key={item.label}
              role="menuitem"
              tabIndex={-1}
              className="info-menu__item"
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => close(false)}
            >
              <LinkIcon />
              {item.label}
            </a>
          ),
        )}
        <span className="sr-only" role="status">
          {copied ? "Copied" : ""}
        </span>
      </div>
    </div>
  );
}
