import { useRef, useState } from "react";
import { API_URL } from "../config.js";

type Screen =
  | "swap"
  | "send"
  | "receive"
  | "activity"
  | "claims"
  | "onramp"
  | "offramp"
  | "quote_failed"
  | "intent_failed";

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
  const locked = useRef(false);
  const payload = useRef<string | undefined>(undefined);

  async function submit() {
    if (locked.current) return;
    locked.current = true;
    setState("sending");
    try {
      // Freeze the same submission across retries, even after a lost response.
      payload.current ??= JSON.stringify({
        submission_id: crypto.randomUUID(),
        widget: {
          screen,
          viewport: window.innerWidth < 480 ? "narrow" : "regular",
          look: candidateD ? "candidate-d" : "classic",
        },
        support_code: code,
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
        onClick={() => void submit()}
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
              : code
                ? "Sends screen details and support code."
                : "Sends screen name, layout and size."}
      </span>
    </div>
  );
}
