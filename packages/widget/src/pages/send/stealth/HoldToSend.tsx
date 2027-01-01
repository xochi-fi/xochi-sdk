import { useEffect, useRef, useState } from "react";
import { HOLD_MS } from "../../../components/HoldButton.js";
import { STEALTH_SEND_COPY as COPY } from "./copy.js";

/** A press shorter than this is a tap (or a screen reader's): it opens the confirm step. */
export const TAP_MS = 300;

/** The confirm button ignores presses this soon after it shows, so a double tap can't skip the hold. */
export const CONFIRM_GUARD_MS = 500;

export function HoldToSend({
  disabled,
  describedBy,
  label = COPY.hold,
  confirmLabel = COPY.send,
  onConfirm,
}: {
  disabled: boolean;
  label?: string;
  /** The button a tap or a screen reader opens. */
  confirmLabel?: string;
  describedBy?: string;
  onConfirm: () => void;
}) {
  const [holding, setHolding] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pressedAt = useRef<number | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const shownAt = useRef(0);

  const stop = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (disabled) {
      stop();
      setConfirming(false);
    }
  }, [disabled]);

  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);

  if (confirming)
    return (
      <button
        type="button"
        className="send-secondary stealth-send__cta stealth-send__confirm"
        aria-describedby={describedBy}
        ref={confirmRef}
        disabled={disabled}
        onKeyDown={(event) => {
          if (event.key === "Escape") setConfirming(false);
          // A held Enter or Space repeats: the press that opened this step must not send.
          if (event.repeat) event.preventDefault();
        }}
        onClick={() => {
          if (performance.now() - shownAt.current < CONFIRM_GUARD_MS) return;
          setConfirming(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </button>
    );

  return (
    <button
      type="button"
      className={`send-secondary hold-btn stealth-send__cta${holding ? " hold-btn--holding" : ""}`}
      aria-disabled={disabled}
      aria-describedby={describedBy}
      style={{ ["--hold-ms" as string]: `${HOLD_MS}ms` }}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0 || timer.current) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        pressedAt.current = performance.now();
        setHolding(true);
        timer.current = setTimeout(() => {
          timer.current = undefined;
          setHolding(false);
          onConfirm();
        }, HOLD_MS);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onBlur={stop}
      onContextMenu={(event) => event.preventDefault()}
      onClick={() => {
        const pressed = pressedAt.current;
        pressedAt.current = null;
        if (disabled) return;
        if (pressed === null || performance.now() - pressed < TAP_MS) {
          shownAt.current = performance.now();
          setConfirming(true);
        }
      }}
    >
      <span className="hold-btn__fill" aria-hidden="true" />
      <span className="hold-btn__label">{holding ? COPY.holding : label}</span>
    </button>
  );
}
