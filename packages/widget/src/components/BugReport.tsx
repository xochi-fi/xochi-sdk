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

type Kind = "bug" | "feedback";

/** What the reporter adds, both optional. */
interface Extra {
  readonly kind?: Kind;
  readonly note?: string;
}

/** The Worker's `BUG_REPORT_MAX_LENGTH`; it refuses a longer note. */
const NOTE_MAX = 2000;

/** The body of `POST /api/bug-reports`. */
interface Payload {
  readonly submission_id: string;
  readonly widget: {
    readonly screen: Screen;
    readonly viewport: "narrow" | "regular";
    readonly look: "candidate-d" | "classic";
  };
  readonly support_code?: string;
  readonly kind?: Kind;
  readonly note?: string;
}

const hasExtra = ({ kind, note }: Payload): boolean => kind !== undefined || note !== undefined;

/** The same report without kind and note, as a new submission. */
const plain = ({ widget, support_code }: Payload): Payload => ({
  submission_id: crypto.randomUUID(),
  widget,
  support_code,
});

async function post(body: Payload): Promise<number> {
  const response = await fetch(`${API_URL}/api/bug-reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  return response.status;
}

const KINDS: readonly (readonly [Kind, string])[] = [
  ["bug", "Bug"],
  ["feedback", "Feedback"],
];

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
 * the chosen screen, the viewport class, the look and the failure's support
 * code, plus an optional kind and note. The Worker cleans the note and
 * forwards it to the team's private alert as quoted plain text.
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
  /** The submission, frozen so a retry resends it, even after a lost response. */
  const payload = useRef<Payload | undefined>(undefined);
  const recent = useRecentFailures();

  // A failure screen adds itself to the page's list.
  useEffect(() => {
    if (isFailure(screen)) recordFailure(code === undefined ? { screen } : { screen, code });
  }, [screen, code]);

  const choices: readonly Choice[] = isFailure(screen)
    ? recent
    : [...recent, { screen } satisfies Choice];

  async function send() {
    if (locked.current || !payload.current) return;
    locked.current = true;
    setState("sending");
    try {
      let status = await post(payload.current);
      // A Worker older than kind and note refuses them (400). Send the report
      // without them once, as a new submission, rather than lose it.
      if (status === 400 && hasExtra(payload.current)) {
        payload.current = plain(payload.current);
        status = await post(payload.current);
      }
      if (status !== 201) throw new Error();
      setState("sent");
    } catch {
      locked.current = false;
      setState("error");
    }
  }

  function submit(choice: Choice, { kind, note }: Extra) {
    payload.current ??= {
      submission_id: crypto.randomUUID(),
      widget: {
        screen: choice.screen,
        viewport: window.innerWidth < 480 ? "narrow" : "regular",
        look: candidateD ? "candidate-d" : "classic",
      },
      support_code: choice.code,
      kind,
      note,
    };
    void send();
  }

  return (
    <div className="widget-report">
      <button
        className="btn btn--ghost btn--sm"
        type="button"
        disabled={state === "sending" || state === "sent"}
        aria-haspopup="dialog"
        onClick={() => (state === "error" && payload.current ? void send() : setOpen(true))}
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
          onSend={(choice, extra) => {
            setOpen(false);
            submit(choice, extra);
          }}
        />
      )}
    </div>
  );
}

interface SheetProps {
  choices: readonly Choice[];
  onClose: () => void;
  onSend: (choice: Choice, extra: Extra) => void;
}

function ReportSheet(props: SheetProps) {
  return createPortal(<ReportDialog {...props} />, document.body);
}

/** The sheet itself, outside its portal so a layout test can render it. */
export function ReportDialog({ choices, onClose, onSend }: SheetProps) {
  const titleId = useId();
  const [picked, setPicked] = useState(0);
  const [kind, setKind] = useState<Kind | undefined>(undefined);
  const [note, setNote] = useState("");
  const trapRef = useFocusTrap<HTMLDivElement>(true);
  const choice = choices[picked] ?? choices[0];

  return (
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
        <div className="order-type-toggle bug-report-sheet__kind" role="group" aria-label="Kind">
          {KINDS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`type-btn ${kind === value ? "active" : ""}`}
              aria-pressed={kind === value}
              onClick={() => setKind(kind === value ? undefined : value)}
            >
              {label}
            </button>
          ))}
        </div>
        <textarea
          className="bug-report-sheet__note"
          aria-label="Note"
          placeholder="Optional note"
          rows={3}
          maxLength={NOTE_MAX}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <div className="modal-actions">
          <button type="button" className="modal-btn modal-btn--cancel" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="modal-btn modal-btn--confirm"
            onClick={() =>
              choice !== undefined &&
              onSend(choice, { kind, note: note.trim() === "" ? undefined : note.trim() })
            }
            disabled={choice === undefined}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
