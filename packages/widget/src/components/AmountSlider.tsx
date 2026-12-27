/**
 * Picks an amount between two ends (`lib/amountScale.ts`), on the browser's own
 * range input: arrows, Home and End are its own.
 *
 * - A press within 24 px of a quarter's dot or of an end lands on it; a drag
 *   moves in round steps. The right end is the exact amount.
 * - An amount outside the ends parks the thumb there and is never rewritten.
 * - A finger that turns out to scroll the page puts the amount back.
 * - `onDrag` brackets a press from its first change to its release, so the
 *   caller reads nothing in between. A key press is no drag.
 */

import { useEffect, useRef, type CSSProperties } from "react";
import { amountAt, amountScale, quarterStops, stopOf } from "../lib/amountScale.js";

/** The thumb's width (amount-slider.css `--knob`): its centre stops half of it from each edge. */
const KNOB = 20;
const LANDS_WITHIN = 24;
/** A press that moves less than this is still a press. */
const PRESS_SLOP = 4;

export function AmountSlider({
  low,
  high,
  amount,
  format,
  symbol,
  disabled = false,
  onAmount,
  onDrag,
}: {
  low: bigint;
  /** Above `low`: a caller with less shows no slider. */
  high: bigint;
  /** The amount in the field; undefined while it holds none. */
  amount: bigint | undefined;
  format: (amount: bigint) => string;
  symbol: string;
  disabled?: boolean;
  /** Undefined empties the field: a scroll took back the first amount picked. */
  onAmount: (amount: bigint | undefined) => void;
  onDrag?: (dragging: boolean) => void;
}) {
  const scale = amountScale(low, high);
  const { last } = scale;
  const dots = quarterStops(scale);
  const shown = amount ?? low;
  const stop = stopOf(scale, shown);
  const parked = amount === undefined || amount < low || amount > high;

  const input = useRef<HTMLInputElement>(null);
  const press = useRef<{ x: number; from: bigint | undefined; moved: boolean; changed: boolean }>(
    undefined,
  );
  const stopListening = useRef<AbortController>(undefined);

  function pick(next: number) {
    const picked = amountAt(scale, next);
    if (picked === amount) return;
    if (press.current && !press.current.changed) {
      press.current.changed = true;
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
    if (dragged) onDrag?.(false);
  }

  /** A browser that moves the thumb only when it is dragged: the press still counts. */
  function tap(x: number) {
    if (!input.current || input.current.disabled) return;
    if (!press.current || press.current.changed || press.current.moved) return;
    const box = input.current.getBoundingClientRect();
    const track = box.width - KNOB;
    if (track <= 0) return;
    const at = Math.min(Math.max((x - box.left - KNOB / 2) / track, 0), 1) * last;
    // On the thumb itself: nothing was picked, unless it is only parked there.
    if (!parked && (Math.abs(at - stop) / last) * track <= KNOB) return;
    pick(landing(Math.round(at)));
  }

  // The listeners outlive the render that added them.
  const latest = useRef({ release, tap, onAmount });
  useEffect(() => {
    latest.current = { release, tap, onAmount };
  });
  useEffect(() => () => latest.current.release(), []);

  return (
    <span
      className="amount-slider"
      data-disabled={disabled || undefined}
      style={{ "--at": stop / last } as CSSProperties}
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
        aria-valuetext={`${format(amount ?? 0n)} ${symbol}`}
        min={0}
        max={last}
        step={1}
        value={stop}
        disabled={disabled}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return;
          release();
          press.current = { x: event.clientX, from: amount, moved: false, changed: false };
          const { signal } = (stopListening.current = new AbortController());
          window.addEventListener(
            "pointermove",
            ({ clientX }) => {
              if (press.current && Math.abs(clientX - press.current.x) > PRESS_SLOP)
                press.current.moved = true;
            },
            { signal },
          );
          window.addEventListener(
            "pointerup",
            ({ clientX }) => {
              latest.current.tap(clientX);
              latest.current.release();
            },
            { signal },
          );
          window.addEventListener(
            "pointercancel",
            () => {
              if (press.current?.changed) latest.current.onAmount(press.current.from);
              latest.current.release();
            },
            { signal },
          );
        }}
        onKeyDown={({ key }) => {
          // The thumb is already there, so the browser reports no change.
          if (parked && (key === "Home" || key === "End")) pick(key === "Home" ? 0 : last);
        }}
        onChange={(event) => {
          const next = Number(event.target.value);
          pick(press.current && !press.current.moved ? landing(next) : next);
        }}
      />
    </span>
  );
}
