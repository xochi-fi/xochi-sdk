/**
 * HoldButton
 *
 * One press-and-hold that confirms: it replaces a consent checkbox and a
 * Confirm click (and the clicks after it) with a single deliberate gesture.
 * Hold the pointer, or Space or Enter, for `HOLD_MS`; letting go early
 * cancels. The fill shows the hold's progress (static under reduced motion:
 * the label says "Keep holding…" instead). Assistive technology that
 * activates with a synthesized click (no pointer or key held) confirms
 * directly: the button's description already says what holding does.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/** How long a hold takes to confirm. */
export const HOLD_MS = 1_000;

export function HoldButton({
  label,
  holdingLabel = "Keep holding…",
  busyLabel,
  busy = false,
  disabled = false,
  describedBy,
  onConfirm,
}: {
  /** The action, e.g. "Hold to buy". */
  label: string;
  holdingLabel?: string;
  /** Shown while the confirmed action runs. */
  busyLabel?: ReactNode;
  busy?: boolean;
  disabled?: boolean;
  /** Ids of what holding accepts (terms), read before the action. */
  describedBy?: string;
  onConfirm: () => void;
}) {
  const hintId = useId();
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** A key or pointer started this interaction: its trailing click is not a confirm. */
  const physical = useRef(false);
  const inert = disabled || busy;

  function stop() {
    clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
  }
  function start(pointer: boolean) {
    // A pointer's press ends in a click that must not confirm on its own, also
    // when the button was inactive at the press and is not at the lift; a held
    // key's default (the click) is prevented, so nothing follows it, and a key
    // tapped during a pointer's press does not change what its click is.
    if (pointer) physical.current = true;
    if (inert || timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setHolding(false);
      onConfirm();
    }, HOLD_MS);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (inert) stop();
  }, [inert]);

  return (
    <>
      <button
        type="button"
        className={`submit-btn send-cta hold-btn${holding ? " hold-btn--holding" : ""}`}
        aria-disabled={inert}
        aria-describedby={[hintId, describedBy].filter(Boolean).join(" ")}
        style={{ ["--hold-ms" as string]: `${HOLD_MS}ms` }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          start(true);
        }}
        onPointerUp={stop}
        onPointerCancel={() => {
          // No click follows a cancelled press.
          physical.current = false;
          stop();
        }}
        onLostPointerCapture={stop}
        onKeyDown={(event) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          if (!event.repeat) start(false);
        }}
        onKeyUp={(event) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          stop();
        }}
        onBlur={stop}
        onContextMenu={(event) => event.preventDefault()}
        onClick={() => {
          // A click that no held key or pointer started: assistive technology.
          if (physical.current) {
            physical.current = false;
            return;
          }
          if (!inert) onConfirm();
        }}
      >
        <span className="hold-btn__fill" aria-hidden="true" />
        <span className="hold-btn__label">
          {busy ? (busyLabel ?? label) : holding ? holdingLabel : label}
        </span>
      </button>
      <span id={hintId} className="sr-only">
        Press and hold for one second to confirm.
      </span>
    </>
  );
}
