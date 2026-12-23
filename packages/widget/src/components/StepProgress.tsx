/**
 * One thin bar in segments with one label under it, for Buy, Move and Cash out.
 *
 * A segment fills only on proof. `run` is a fixed half (or `fraction`, where the
 * chain gives a real figure), never an estimate. In doubt has no value: it is
 * striped, never reads as progress and never fills. The label is the live
 * region, so each step is read once; the time is hidden from it.
 */

import { useEffect, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { FailedIcon, WarningIcon } from "./Icons.js";

export type StepState =
  | "running"
  /** Waiting for the user. */
  | "waiting"
  /** Slow or held. */
  | "slow"
  | "failed"
  | "doubt"
  /** The user's own exit: neutral, not a failure. */
  | "stopped"
  | "done";

export interface StepProgressProps {
  /** Names the bar: "Buy", "Move", "Cash out". */
  name: string;
  steps: number;
  /** Zero-based current step; every step before it is confirmed. */
  step: number;
  state: StepState;
  label: string;
  /** Elapsed or due time, drawn at the end of the label's line. */
  time?: ReactNode;
  /** A real completed share of the current step, 0 to 1. */
  fraction?: number;
  /** The outcome is already said above the bar: keep the bar, drop its line. */
  hideLabel?: boolean;
  labelRef?: Ref<HTMLParagraphElement>;
}

export function StepProgress({
  name,
  steps,
  step,
  state,
  label,
  time,
  fraction,
  hideLabel = false,
  labelRef,
}: StepProgressProps) {
  const confirmed = state === "done" ? steps : state === "doubt" ? 0 : step;
  const moving = state === "running" || state === "waiting" || state === "slow";
  return (
    <div className="step-progress">
      <div
        className="step-progress__bar"
        role="progressbar"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={steps}
        aria-valuenow={state === "doubt" ? undefined : confirmed}
        aria-valuetext={moving ? `Step ${step + 1} of ${steps}: ${label}` : label}
      >
        {Array.from({ length: steps }, (_, index) => (
          <i
            key={index}
            data-step={
              state === "done" || index < step ? "done" : index === step ? state : "not-started"
            }
            style={
              index === step && fraction !== undefined
                ? ({
                    "--step-fraction": `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`,
                  } as CSSProperties)
                : undefined
            }
          />
        ))}
      </div>
      {!hideLabel && (
        <p className="step-progress__line" ref={labelRef} tabIndex={labelRef ? -1 : undefined}>
          {(state === "slow" || state === "doubt") && (
            <span className="tone-warn">
              <WarningIcon />
            </span>
          )}
          {state === "failed" && (
            <span className="tone-bad">
              <FailedIcon />
            </span>
          )}
          <span role="status">{label}</span>
          {time !== undefined && <span className="step-progress__time">{time}</span>}
        </p>
      )}
    </div>
  );
}

/** "now", "12 min", "3 h": how long something has run, never an estimate. */
export function elapsedLabel(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

/** "0:18": seconds count, for moves that finish within minutes. */
export function clockLabel(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Live time for a step's line: "12 min" for a wait on someone else, or
 * "0:18 of ≈ 0:40" for a move, whose quote gave a real estimate.
 */
export function Elapsed({ since, of }: { since: number; of?: number | null }) {
  const clock = of !== undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), clock ? 1_000 : 30_000);
    return () => clearInterval(timer);
  }, [clock]);
  const elapsed = Math.max(0, now - since);
  if (!clock) return <>{elapsedLabel(elapsed)}</>;
  return (
    <>
      {clockLabel(elapsed)}
      {of ? ` of ≈ ${clockLabel(of)}` : ""}
    </>
  );
}
