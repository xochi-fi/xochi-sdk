/** Candidate D's compact first-swap checklist, portaled outside the trade card. */

import { useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";

import { usePortaledNote } from "./usePortaledNote.js";
import {
  guideHidden,
  guideSteps,
  hideGuide,
  type FirstRunGuideInput,
  type FirstRunGuideStepId,
} from "../lib/firstRunGuide.js";

const LABELS: Record<FirstRunGuideStepId, string> = {
  connect: "Connect wallet",
  prove: "Prove trust",
  swap: "Swap",
  receive: "Receive",
};

function StepMark({ done }: { done: boolean }) {
  return done ? (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3 8 3 3 7-7" />
    </svg>
  ) : (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="4.5" />
    </svg>
  );
}

function GuideIcon() {
  return (
    <svg className="first-run-guide__icon" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8" />
      <path d="M7.8 7.4a2.4 2.4 0 0 1 4.7.7c0 1.8-2.5 2-2.5 3.8" />
      <circle cx="10" cy="14.7" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function FirstRunGuide({
  address,
  progress,
  stealth,
  onOpenTrust,
}: {
  address: string | undefined;
  progress: FirstRunGuideInput;
  /** The current payout path chooses Receive's one compact clue. */
  stealth: boolean;
  onOpenTrust?: () => void;
}) {
  const id = useId();
  const [hidden, setHidden] = useState(() => guideHidden(address));
  const [open, setOpen] = useState(false);
  const [finishedThisVisit, setFinishedThisVisit] = useState(false);
  const model = guideSteps(progress);
  const finished = finishedThisVisit || model.done === model.steps.length;
  const progressLabel = `${String(model.done)} of ${String(model.steps.length)} complete`;

  const close = useCallback(
    (reason: "escape" | "outside") => {
      setOpen(false);
      if (reason === "escape") {
        requestAnimationFrame(() => document.getElementById(`${id}-trigger`)?.focus());
      }
    },
    [id],
  );
  const { anchorRef, noteRef, place } = usePortaledNote<HTMLButtonElement, HTMLDivElement>({
    open,
    onClose: close,
  });

  useEffect(() => {
    if (address === undefined || model.done !== model.steps.length || hidden || finishedThisVisit)
      return;
    hideGuide(address);
    setFinishedThisVisit(true);
  }, [address, finishedThisVisit, hidden, model.done, model.steps.length]);

  if (address === undefined || hidden) return null;

  const aside = (step: FirstRunGuideStepId): string | null => {
    if (step === "prove") return "lower fee, 24h";
    if (step === "swap") return "wallet asks 2 times";
    if (step === "receive") return stealth ? "claim it in Claim" : "lands in your wallet";
    return null;
  };

  return (
    <>
      <button
        id={`${id}-trigger`}
        ref={anchorRef}
        type="button"
        className="first-run-guide__trigger"
        aria-label={`First swap guide, ${progressLabel}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <GuideIcon />
      </button>
      {open &&
        createPortal(
          <div
            ref={noteRef}
            id={id}
            role="dialog"
            aria-modal="false"
            aria-labelledby={`${id}-title`}
            className="first-run-guide__note"
            style={{
              left: `${String(place?.x ?? 0)}px`,
              top: `${String(place?.y ?? 0)}px`,
              visibility: place === null ? "hidden" : "visible",
            }}
          >
            <div className="first-run-guide__head">
              <h2 id={`${id}-title`}>First swap</h2>
              <p>{finished ? "Guide complete" : progressLabel}</p>
            </div>
            <p className="first-run-guide__summary">
              Orders skip the public mempool; privacy is included in the trading fee.
            </p>
            <ol>
              {model.steps.map((step) => {
                const content = (
                  <>
                    <span className="first-run-guide__mark" data-done={step.done || undefined}>
                      <StepMark done={step.done} />
                    </span>
                    <span className="first-run-guide__label">{LABELS[step.id]}</span>
                    {aside(step.id) !== null && (
                      <span className="first-run-guide__aside">{aside(step.id)}</span>
                    )}
                  </>
                );
                return (
                  <li
                    key={step.id}
                    data-done={step.done || undefined}
                    data-next={model.next === step.id || undefined}
                  >
                    {step.id === "prove" && !step.done && onOpenTrust !== undefined ? (
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          onOpenTrust();
                        }}
                      >
                        {content}
                      </button>
                    ) : (
                      <div>{content}</div>
                    )}
                  </li>
                );
              })}
            </ol>
            <button
              type="button"
              className="first-run-guide__hide"
              onClick={() => {
                hideGuide(address);
                setOpen(false);
                setHidden(true);
              }}
            >
              Hide guide
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
