/**
 * Picks an amount between two ends (`lib/amountScale.ts`), on the browser's own
 * range input: arrows, Home and End are its own.
 *
 * - A press picks when it lifts: within 24 px of a quarter's dot or of an end it
 *   lands on it, and on the thumb it picks nothing. Moved sideways first, it is
 *   a drag, in round steps. The right end is the exact amount.
 * - A finger that scrolls the page picks nothing; one that went sideways before
 *   it did puts the caller's own text back.
 * - With its right end not above its left (no balance, or none known) it is
 *   off, its thumb at the left.
 * - An amount outside the ends parks the thumb there and is never rewritten.
 * - `onDrag` brackets a press from its first pick to its release, so the caller
 *   reads nothing in between, and the ends stand still under it. A key press is
 *   no drag.
 */

import { tokenLabel } from "@xochi/client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { amountAt, amountScale, quarterStops, stopOf } from "../lib/amountScale.js";

/** The thumb's width (amount-slider.css `--knob`): its centre stops half of it from each edge. */
const KNOB = 20;
const LANDS_WITHIN = 24;
/** A press that moves less than this is still a press. */
const PRESS_SLOP = 4;

export function AmountSlider({
  low,
  high,
  text,
  amount,
  format,
  symbol,
  disabled: off = false,
  onAmount,
  onCancel,
  onDrag,
}: {
  low: bigint;
  /** Not above `low` turns the slider off. */
  high: bigint;
  /** The field as it reads, an amount or not: what `onCancel` gives back. */
  text: string;
  /** The amount in the field; undefined while it holds none. */
  amount: bigint | undefined;
  format: (amount: bigint) => string;
  symbol: string;
  disabled?: boolean;
  onAmount: (amount: bigint) => void;
  /** The press became a scroll: `text` is the field as it was before it. */
  onCancel: (text: string) => void;
  onDrag?: (dragging: boolean) => void;
}) {
  /** The ends a drag started on: a balance read under it moves nothing. */
  const [held, setHeld] = useState<{ low: bigint; high: bigint }>();
  const scale = amountScale(held?.low ?? low, held?.high ?? high);
  const { last } = scale;
  const disabled = off || last === 0;
  const dots = quarterStops(scale);
  const stop = stopOf(scale, amount ?? scale.low);
  /** At an end that is not the amount. */
  const parked = (stop === 0 || stop === last) && amountAt(scale, stop) !== amount;

  const input = useRef<HTMLInputElement>(null);
  const press = useRef<{
    id: number;
    x: number;
    text: string;
    /** Sideways, past the slop. */
    moved: boolean;
    changed: boolean;
  }>(undefined);
  const stopListening = useRef<AbortController>(undefined);

  function pick(next: number) {
    const picked = amountAt(scale, next);
    if (picked === amount) return;
    if (press.current && !press.current.changed) {
      press.current.changed = true;
      setHeld({ low, high });
      onDrag?.(true);
    }
    onAmount(picked);
  }

  /** The dot or end within reach of `near`, else `near`. */
  function landing(near: number): number {
    const track = (input.current?.getBoundingClientRect().width ?? 0) - KNOB;
    const px = (at: number) => (Math.abs(at - near) / last) * track;
    const closest = [0, ...dots, last].reduce((a, b) => (px(b) < px(a) ? b : a));
    return track > 0 && px(closest) <= LANDS_WITHIN ? closest : near;
  }

  function release() {
    stopListening.current?.abort();
    const dragged = press.current?.changed;
    press.current = undefined;
    if (!dragged) return;
    setHeld(undefined);
    onDrag?.(false);
  }

  /** A press that lifts where it landed. */
  function tap() {
    if (!input.current || input.current.disabled) return;
    if (!press.current || press.current.moved) return;
    const box = input.current.getBoundingClientRect();
    const track = box.width - KNOB;
    if (track <= 0) return;
    const at = Math.min(Math.max((press.current.x - box.left - KNOB / 2) / track, 0), 1) * last;
    // On the thumb itself: nothing was picked, unless it is only parked there.
    if (!parked && (Math.abs(at - stop) / last) * track <= KNOB / 2) return;
    // On screen before its release: the caller sees a press that starts and ends at once.
    flushSync(() => pick(landing(Math.round(at))));
  }

  // The listeners outlive the render that added them.
  const latest = useRef({ release, tap, onCancel });
  useEffect(() => {
    latest.current = { release, tap, onCancel };
  });
  useEffect(() => () => latest.current.release(), []);

  return (
    <span
      className="amount-slider"
      data-disabled={disabled || undefined}
      style={{ "--at": last && stop / last } as CSSProperties}
    >
      {dots.map((dot) => (
        <i
          key={dot}
          data-ahead={dot > stop || undefined}
          style={{ "--dot": dot / last } as CSSProperties}
        />
      ))}
      <input
        ref={input}
        type="range"
        aria-label="Choose amount"
        aria-valuetext={`${format(amount ?? 0n)} ${tokenLabel(symbol)}`}
        min={0}
        max={last}
        step={1}
        value={stop}
        disabled={disabled}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return;
          const id = event.pointerId;
          // A second finger. The same pointer again: its release was never seen.
          if (press.current && press.current.id !== id) return;
          release();
          press.current = { id, x: event.clientX, text, moved: false, changed: false };
          const { signal } = (stopListening.current = new AbortController());
          const listen = (
            type: "pointermove" | "pointerup" | "pointercancel" | "lostpointercapture",
            then: (x: number) => void,
          ) =>
            window.addEventListener(
              type,
              ({ pointerId, clientX }) => {
                if (pointerId === id) then(clientX);
              },
              { signal },
            );
          listen("pointermove", (x) => {
            if (press.current && Math.abs(x - press.current.x) > PRESS_SLOP)
              press.current.moved = true;
          });
          listen("pointerup", () => {
            latest.current.tap();
            latest.current.release();
          });
          listen("pointercancel", () => {
            if (press.current?.changed) latest.current.onCancel(press.current.text);
            latest.current.release();
          });
          // A release that never came. The browser holds the pointer to the control until it
          // lifts (its own "lost" follows the lift), and a new first finger means none is down.
          listen("lostpointercapture", () => latest.current.release());
          const { pointerType } = event;
          window.addEventListener(
            "pointerdown",
            (next) => {
              if (next.isPrimary && next.pointerType === pointerType) latest.current.release();
            },
            { signal, capture: true },
          );
        }}
        onKeyDown={({ key }) => {
          // The thumb is already there, so the browser reports no change.
          if (!disabled && parked && (key === "Home" || key === "End"))
            pick(key === "Home" ? 0 : last);
        }}
        onChange={(event) => {
          // Not a drag yet: lifting picks, and React puts the thumb back until then.
          if (press.current && !press.current.moved) return;
          pick(Number(event.target.value));
        }}
      />
    </span>
  );
}
