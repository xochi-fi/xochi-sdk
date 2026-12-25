/**
 * "Report a bug": the first click opens a popover at the control, the second
 * sends. It lists what went wrong lately (`recentFailures.ts`, or the one order
 * it is about), then Feedback, then Other with a short text field. The first
 * option is already chosen, so Send is the second click; no single click sends.
 *
 * As a text link the popover opens under the link, in the page's flow, so it
 * never covers the failure message or the main button above it. As an icon (an
 * Activity row) it hangs under the row.
 */

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { TIMEOUTS, WIDGET_LOOK } from "../config.js";
import { recentFailures, recordFailure } from "../lib/recentFailures.js";
import {
  NOTE_MAX,
  orderReport,
  sendReport,
  widgetReport,
  type Report,
  type ReportScreen,
} from "../lib/reportClient.js";
import type { SwapFailureRef } from "../lib/swapFlowPhase.js";
import { formatTimeAgo } from "../utils/format.js";
import { BugIcon, DoneIcon, FailedIcon, IconButton } from "./Icons.js";

interface Option {
  readonly id: string;
  readonly label: string;
  readonly at?: number;
  /** Opens the text field; "required" also holds Send until something is typed. */
  readonly note?: "required";
  readonly compose: (note?: string) => Report;
}

/** An order the report is about; sending it shares the order and the wallet. */
export interface ReportedOrder {
  /** "Swap failed": what the option is called. */
  readonly label: string;
  readonly at?: number;
  /** Read on Send, so the reference carries the time of the report. */
  readonly ref: () => SwapFailureRef;
}

interface BugReportProps {
  screen: ReportScreen;
  /** The failure's support code; it goes with the report and is not shown. */
  code?: string;
  order?: ReportedOrder;
  /** A text link (default), or the icon an Activity row uses. */
  trigger?: "link" | "icon";
}

const FAILURE_LABELS = { quote_failed: "Quote failed", intent_failed: "Swap failed" } as const;

const isFailure = (screen: ReportScreen): screen is keyof typeof FAILURE_LABELS =>
  screen === "quote_failed" || screen === "intent_failed";

const widget = (screen: ReportScreen) => ({
  screen,
  viewport: window.innerWidth < 480 ? ("narrow" as const) : ("regular" as const),
  look: WIDGET_LOOK === "candidate-d" ? ("candidate-d" as const) : ("classic" as const),
});

export function BugReport({ screen, code, order, trigger = "link" }: BugReportProps) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [picked, setPicked] = useState<string>();
  const [note, setNote] = useState("");
  const panelId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** Set from Send until the answer: a second tap sends nothing. */
  const locked = useRef(false);
  /** The composed report, kept so a retry resends the same submission. */
  const composed = useRef<Report | undefined>(undefined);
  // Fixed while the form is open: a failure that arrives then neither moves the
  // options under a finger nor drops the chosen one.
  const [listed, setListed] = useState(recentFailures);

  // A failure screen adds itself to the page's list before it can be clicked.
  useLayoutEffect(() => {
    if (isFailure(screen)) recordFailure(code === undefined ? { screen } : { screen, code });
  }, [screen, code]);

  const failures: readonly Option[] = order
    ? [
        {
          id: "order",
          label: order.label,
          at: order.at,
          compose: () => orderReport(order.ref(), undefined, code),
        },
      ]
    : listed.map((failure) => ({
        id: `${failure.screen}-${failure.code ?? ""}`,
        label: FAILURE_LABELS[failure.screen],
        at: failure.at,
        compose: () => widgetReport({ widget: widget(failure.screen), support_code: failure.code }),
      }));
  const options: readonly Option[] = [
    ...failures,
    {
      id: "feedback",
      label: "Feedback",
      note: "required",
      compose: (text) => widgetReport({ widget: widget(screen), kind: "feedback", note: text }),
    },
    {
      id: "other",
      label: "Other",
      note: "required",
      compose: (text) =>
        order
          ? orderReport(order.ref(), text, code)
          : widgetReport({
              widget: widget(screen),
              support_code: isFailure(screen) ? code : undefined,
              kind: "bug",
              note: text,
            }),
    },
  ];
  // With nothing that failed, Other is the way in: its field is open at once.
  const first = failures[0] ?? options.at(-1)!;
  const chosen = options.find(({ id }) => id === picked) ?? first;
  const text = note.trim();
  const sharesOrder = order !== undefined && chosen.id !== "feedback";

  const change = (apply: () => void) => {
    if (locked.current) return;
    composed.current = undefined;
    if (state === "error") setState("idle");
    apply();
  };

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) wrap.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
  };

  useEffect(() => {
    if (!open) return;
    panel.current?.scrollIntoView?.({ block: "nearest" });
    panel.current
      ?.querySelector<HTMLElement>("textarea, input:checked")
      ?.focus({ preventScroll: true });
    const onPress = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPress);
    return () => document.removeEventListener("pointerdown", onPress);
  }, [open]);

  // "Sent" is an answer, not an end: the link comes back for the next problem.
  useEffect(() => {
    if (state !== "sent") return;
    const timer = setTimeout(() => {
      composed.current = undefined;
      setPicked(undefined);
      setNote("");
      setState("idle");
    }, TIMEOUTS.toastDuration);
    return () => clearTimeout(timer);
  }, [state]);

  async function send() {
    if (locked.current) return;
    locked.current = true;
    setState("sending");
    composed.current ??= chosen.compose(chosen.note ? text : undefined);
    const saved = await sendReport(composed.current);
    locked.current = false;
    setState(saved ? "sent" : "error");
    if (saved) setOpen(false);
  }

  const wrapClass = `report report--${trigger}${trigger === "link" ? " widget-report" : ""}`;

  if (state === "sent")
    return (
      <div className={`${wrapClass} report--sent`} role="status">
        <DoneIcon />
        <span className={trigger === "icon" ? "sr-only" : undefined}>Sent</span>
      </div>
    );

  const toggle = {
    "aria-haspopup": "dialog" as const,
    "aria-expanded": open,
    "aria-controls": open ? panelId : undefined,
    onClick: () => {
      // An unsent report keeps its option and its text for "Send again".
      if (!open && state !== "error") {
        setListed(recentFailures());
        setPicked(undefined);
      }
      setOpen(!open);
    },
  };

  return (
    <div
      ref={wrap}
      className={wrapClass}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        close(true);
      }}
    >
      {trigger === "icon" ? (
        <IconButton label="Report a bug" {...toggle}>
          <BugIcon />
        </IconButton>
      ) : (
        <button type="button" className="report__link" {...toggle}>
          Report a bug
        </button>
      )}
      {open && (
        <div
          ref={panel}
          id={panelId}
          className="report__panel"
          role="dialog"
          aria-label="Report a bug"
          aria-busy={state === "sending"}
        >
          <div className="report__options" role="radiogroup" aria-label="What to report">
            {options.map((option) => (
              <label key={option.id} className="report__option">
                <input
                  type="radio"
                  name={panelId}
                  checked={chosen === option}
                  onChange={() => change(() => setPicked(option.id))}
                />
                <span>{option.label}</span>
                {option.at !== undefined && <time>{formatTimeAgo(option.at)}</time>}
              </label>
            ))}
          </div>
          {chosen.note && (
            <textarea
              className="report__note"
              aria-label={chosen.id === "feedback" ? "Your feedback" : "What went wrong?"}
              placeholder={chosen.id === "feedback" ? "Your feedback" : "What went wrong?"}
              rows={2}
              maxLength={NOTE_MAX}
              value={note}
              readOnly={state === "sending"}
              onChange={(event) => {
                const next = event.target.value;
                change(() => setNote(next));
              }}
            />
          )}
          {sharesOrder && <p className="report__shares">Shares this order and your wallet.</p>}
          <div className="report__end">
            <span role="status" className="report__result">
              {state === "error" && (
                <>
                  <FailedIcon /> Not sent
                </>
              )}
              {state === "sending" && <span className="sr-only">Sending…</span>}
            </span>
            <button
              type="button"
              className="report__send"
              disabled={chosen.note === "required" && text === ""}
              aria-disabled={state === "sending" || undefined}
              onClick={() => void send()}
            >
              {state === "sending" ? (
                <span className="spinner spinner--small" aria-label="Sending" />
              ) : state === "error" ? (
                "Send again"
              ) : (
                "Send"
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
