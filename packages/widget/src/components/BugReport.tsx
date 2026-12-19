import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { API_URL } from "../config.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import { recordFailure, useRecentFailures, type FailureScreen } from "../lib/recentFailures.js";

type Screen =
  | "swap"
  | "send"
  | "receive"
  | "activity"
  | "claims"
  | "onramp"
  | "offramp"
  | FailureScreen;

/** One thing to report: a failure this page showed, or the screen itself. */
interface Choice {
  readonly screen: Screen;
  readonly code?: string;
}

const isFailure = (screen: Screen): screen is FailureScreen =>
  screen === "quote_failed" || screen === "intent_failed";

/** Proposed labels (item 531), pending owner approval. */
function choiceLabel({ screen, code }: Choice): string {
  const name =
    screen === "quote_failed"
      ? "Quote failed"
      : screen === "intent_failed"
        ? "Swap failed"
        : "Other";
  return code ? `${name} · ${code}` : name;
}

/**
 * "Report a bug" in two steps (item 531): the button opens a sheet listing the
 * failures this page showed (`recentFailures.ts`) and the current screen; only
 * its Send posts the report, so one stray click sends nothing. The report is
 * the same anonymous diagnostic as before: the chosen screen, the viewport
 * class, the look and the failure's support code.
 */
export function BugReport({
  screen,
  candidateD,
  code,
}: {
  screen: Screen;
  candidateD: boolean;
  code?: string;
}) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [open, setOpen] = useState(false);
  const locked = useRef(false);
  const payload = useRef<string | undefined>(undefined);
  /** What was sent: a retry resends it without asking again. */
  const chosen = useRef<Choice | undefined>(undefined);
  const recent = useRecentFailures();

  // A failure screen adds itself to the page's list.
  useEffect(() => {
    if (isFailure(screen)) recordFailure(code === undefined ? { screen } : { screen, code });
  }, [screen, code]);

  const choices: readonly Choice[] = isFailure(screen)
    ? recent
    : [...recent, { screen } satisfies Choice];

  async function submit(choice: Choice) {
    if (locked.current) return;
    locked.current = true;
    chosen.current = choice;
    setState("sending");
    try {
      // Freeze the same submission across retries, even after a lost response.
      payload.current ??= JSON.stringify({
        submission_id: crypto.randomUUID(),
        widget: {
          screen: choice.screen,
          viewport: window.innerWidth < 480 ? "narrow" : "regular",
          look: candidateD ? "candidate-d" : "classic",
        },
        support_code: choice.code,
      });
      const response = await fetch(`${API_URL}/api/bug-reports`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload.current,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
      if (response.status !== 201) throw new Error();
      setState("sent");
    } catch {
      locked.current = false;
      setState("error");
    }
  }

  return (
    <div className="widget-report">
      <button
        className="btn btn--ghost btn--sm"
        type="button"
        disabled={state === "sending" || state === "sent"}
        aria-haspopup="dialog"
        onClick={() =>
          state === "error" && chosen.current ? void submit(chosen.current) : setOpen(true)
        }
      >
        {state === "error" ? "Retry report" : "Report a bug"}
      </button>
      <span role="status">
        {state === "sent"
          ? "Report received."
          : state === "sending"
            ? "Sending…"
            : state === "error"
              ? "Couldn’t confirm receipt."
              : null}
      </span>
      {open && (
        <ReportSheet
          choices={choices}
          onClose={() => setOpen(false)}
          onSend={(choice) => {
            setOpen(false);
            void submit(choice);
          }}
        />
      )}
    </div>
  );
}

function ReportSheet({
  choices,
  onClose,
  onSend,
}: {
  choices: readonly Choice[];
  onClose: () => void;
  onSend: (choice: Choice) => void;
}) {
  const titleId = useId();
  const [picked, setPicked] = useState(0);
  const trapRef = useFocusTrap<HTMLDivElement>(true);
  const choice = choices[picked] ?? choices[0];

  return createPortal(
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <div
        ref={trapRef}
        className="modal-content bug-report-sheet"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <h3 id={titleId} className="modal-title">
            Report a bug
          </h3>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
            <svg
              viewBox="0 0 12 12"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M2 2l8 8M10 2l-8 8" />
            </svg>
          </button>
        </div>
        {choices.length > 1 && (
          <fieldset className="bug-report-sheet__choices" aria-labelledby={titleId}>
            {choices.map((option, index) => (
              <label
                key={`${option.screen}-${option.code ?? ""}`}
                className="bug-report-sheet__choice"
              >
                <input
                  type="radio"
                  name={titleId}
                  checked={index === picked}
                  onChange={() => setPicked(index)}
                />
                {choiceLabel(option)}
              </label>
            ))}
          </fieldset>
        )}
        <div className="modal-actions">
          <button type="button" className="modal-btn modal-btn--cancel" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="modal-btn modal-btn--confirm"
            onClick={() => choice !== undefined && onSend(choice)}
            disabled={choice === undefined}
          >
            Send
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
