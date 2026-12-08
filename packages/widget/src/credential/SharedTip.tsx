/**
 * The Candidate D look's shared tooltip (artboard v2.1's `data-tip`): one
 * `role="tooltip"` element per section, in place of native `title`. Shown
 * for the nearest `[data-tip]` after 350 ms on mouse or pen hover (at once
 * while another is shown), and at once on keyboard focus, which also sets
 * `aria-describedby` (not for `data-tip-focus="off"`, a pointer-only tip); a
 * focused proof segment shows its (i) note, and a focused control holding a
 * `data-tip-host-focus="on"` element shows that element's tip (Activity's
 * route in its row: words the row's name already carries, so no
 * description). Touch shows it only on a tap of a
 * `data-tip-touch="on"` element; pointer down (inside the section or
 * anywhere else in the document), scroll, Escape, focus out and a mouse or
 * pen leaving hide it (a touch tap's own pointerleave does not). Above the
 * element, else below; kept inside the section.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";

import { RULES_FLAGS } from "../assets/flags/index.js";
import type { RulesFlag } from "./rules.js";

const isRulesFlag = (value: string | null): value is RulesFlag =>
  value !== null && Object.hasOwn(RULES_FLAGS, value);

interface Tip {
  text: string;
  /** A rules mark (`data-tip-flag`), drawn before the rules at the end of the tip (`FlaggedTip`). */
  flag: RulesFlag | null;
  x: number;
  y: number;
  placed: boolean;
}

const HOVER_DELAY_MS = 350;
/** Gap between the element and the tip, and the tip's inset from the section's edge. */
const GAP = 6;

export function useSharedTip(
  enabled: boolean,
  /** `clamp` keeps it inside the root; `end` lines its right edge up with the element's. */
  align: "clamp" | "end" = "clamp",
) {
  const id = useId();
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const described = useRef<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const hide = useCallback(() => {
    clearTimeout(timer.current);
    anchor.current = null;
    described.current?.removeAttribute("aria-describedby");
    described.current = null;
    setTip(null);
  }, []);

  useEffect(() => {
    if (!enabled || root === null) return undefined;
    const show = (source: HTMLElement, at: HTMLElement, keyboard: boolean) => {
      const text = source.getAttribute("data-tip");
      if (!text || !source.isConnected) return;
      clearTimeout(timer.current);
      anchor.current = at;
      if (keyboard) {
        at.setAttribute("aria-describedby", id);
        described.current = at;
      }
      const flag = source.getAttribute("data-tip-flag");
      setTip({ text, flag: isRulesFlag(flag) ? flag : null, x: 0, y: 0, placed: false });
    };
    const near = (target: EventTarget | null): HTMLElement | null =>
      target instanceof Element ? target.closest<HTMLElement>("[data-tip]") : null;
    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const el = near(event.target);
      if (el === null || !root.contains(el)) {
        hide();
        return;
      }
      if (el === anchor.current) return;
      clearTimeout(timer.current);
      const shown = anchor.current !== null;
      timer.current = setTimeout(() => show(el, el, false), shown ? 0 : HOVER_DELAY_MS);
    };
    const focusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      let keyboard = true;
      try {
        keyboard = target.matches(":focus-visible");
      } catch {
        keyboard = true;
      }
      if (!keyboard) return;
      const info = target.querySelector<HTMLElement>(":scope > .credential-info[data-tip]");
      // `data-tip-focus="off"`: a pointer-only tip, whose words the accessible
      // name already carries (no repeat through aria-describedby).
      const el =
        info ??
        (target.hasAttribute("data-tip") && target.getAttribute("data-tip-focus") !== "off"
          ? target
          : null);
      if (el !== null) {
        show(el, target, true);
        return;
      }
      const hosted = target.hasAttribute("data-tip")
        ? null
        : target.querySelector<HTMLElement>('[data-tip][data-tip-host-focus="on"]');
      if (hosted === null) hide();
      else show(hosted, hosted, false);
    };
    // A tap hides the tip, or shows a `data-tip-touch="on"` element's (touch
    // has no hover; a second tap on it, or anywhere else in the section, hides
    // it; a tap outside the section is the document listener below).
    const down = (event: PointerEvent) => {
      const el = event.pointerType === "touch" ? near(event.target) : null;
      const tap = el !== null && el.getAttribute("data-tip-touch") === "on" && root.contains(el);
      const again = tap && el === anchor.current;
      hide();
      if (tap && !again) show(el, el, false);
    };
    // A touch tap ends with pointerleave: that is not the finger moving away,
    // so it keeps a tapped tip (the next tap anywhere, scroll or Escape hides it).
    const leave = (event: PointerEvent) => {
      if (event.pointerType !== "touch") hide();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    root.addEventListener("pointerover", over);
    root.addEventListener("pointerleave", leave);
    root.addEventListener("pointerdown", down, true);
    root.addEventListener("scroll", hide, true);
    root.addEventListener("keydown", key);
    root.addEventListener("focusin", focusIn);
    root.addEventListener("focusout", hide);
    return () => {
      clearTimeout(timer.current);
      root.removeEventListener("pointerover", over);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("pointerdown", down, true);
      root.removeEventListener("scroll", hide, true);
      root.removeEventListener("keydown", key);
      root.removeEventListener("focusin", focusIn);
      root.removeEventListener("focusout", hide);
    };
  }, [enabled, root, id, hide]);

  // While a tip is shown, a pointer down anywhere outside the section hides it:
  // a tap elsewhere on the page need not move focus (iOS Safari does not focus
  // a tapped button), so focusout alone would leave the tip up.
  const shown = enabled && tip !== null;
  useEffect(() => {
    if (!shown || root === null) return undefined;
    const doc = root.ownerDocument;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !root.contains(event.target)) hide();
    };
    doc.addEventListener("pointerdown", outside, true);
    return () => doc.removeEventListener("pointerdown", outside, true);
  }, [shown, root, hide]);

  // Place it once it has a size: above the element, else below; inside the section.
  useEffect(() => {
    if (tip === null || tip.placed || root === null) return;
    const el = tipRef.current;
    const at = anchor.current;
    if (el === null || at === null) return;
    const box = root.getBoundingClientRect();
    const a = at.getBoundingClientRect();
    const t = el.getBoundingClientRect();
    let y = a.top - box.top - GAP - t.height;
    if (y < GAP) y = a.bottom - box.top + GAP;
    const cx = a.left - box.left + a.width / 2;
    // `end` may reach past the root's start, but never past the viewport's.
    const x =
      align === "end"
        ? Math.max(GAP - box.left, a.right - box.left - t.width)
        : Math.max(GAP, Math.min(box.width - GAP - t.width, cx - t.width / 2));
    setTip({ ...tip, x, y, placed: true });
  }, [tip, root, align]);

  const element =
    enabled && tip !== null ? (
      <span
        ref={tipRef}
        id={id}
        role="tooltip"
        className="credential-tip"
        style={{
          left: `${String(tip.x)}px`,
          top: `${String(tip.y)}px`,
          visibility: tip.placed ? "visible" : "hidden",
        }}
      >
        {tip.flag === null ? tip.text : <FlaggedTip text={tip.text} flag={tip.flag} />}
      </span>
    ) : null;

  return { rootRef: setRoot, element };
}

/**
 * A tip whose last segment (after the last line's last ` · `, else the whole
 * last line) is the rules: the region mark goes right before it.
 */
function FlaggedTip({ text, flag }: { text: string; flag: RulesFlag }) {
  const cut = text.lastIndexOf(" · ");
  const lineStart = text.lastIndexOf("\n") + 1;
  const at = cut >= lineStart ? cut + 3 : lineStart;
  return (
    <>
      {text.slice(0, at)}
      <img className="trust-flag" src={RULES_FLAGS[flag]} alt="" aria-hidden="true" />
      {text.slice(at)}
    </>
  );
}

/** The (i) beside a label: decorative; its note is the shared tip. */
export function InfoTip({ text }: { text: string }) {
  return (
    <span className="credential-info" data-tip={text} aria-hidden="true">
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      >
        <circle cx="6" cy="6" r="5" />
        <path d="M6 5.4v3" />
        <circle cx="6" cy="3.6" r="0.35" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}
