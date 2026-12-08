/**
 * The trade lifecycle events the frame reports to its host
 * (`@xochi/widget-lib` `XochiWidgetEvent`), derived from one machine step.
 *
 * Each event names its trade by `tradeRef`, a reference this frame mints from
 * random bytes when the trade starts (`@xochi/widget-lib` `mintTradeRef`) and
 * reuses on every event of that trade. It is never the intent id nor derived
 * from it: the host page can correlate a trade's events but learns nothing it
 * could look up at the Worker. Refs live in memory only, so a trade resumed
 * after a reload is reported under a fresh one.
 *
 * - `trade:started` / `trade:quoted`: the swap panel requested a quote and
 *   then received its first usable price. Requotes keep the same reference.
 * - `trade:signed`: the machine accepted the final wallet signature for a
 *   live swap quote and staged its first execute request.
 * - `trade:submitted`: the execute call answered and the API accepted the
 *   order. The Worker confirms acceptance with `success: true`, including
 *   when a stealth settlement is still in flight. The machine excludes
 *   failed and not-sent orders. A thrown
 *   execute leaves the status poll to report the terminal outcome or, for a
 *   not-accepted refusal, the resend's answer to report acceptance.
 * - `trade:completed` / `trade:failed`: the intent reached a terminal status.
 *   Only for a trade the user confirmed or an already-dispatched intent resumed
 *   after reload. A quote refusal or expiry while browsing can be requoted
 *   within the same attempt. The failure reason can be the server's unbounded
 *   status text, which the bridge cuts to the length the host accepts.
 */

import { executeDeadline, isTerminalIntentStatus, type Model, type MsgBody } from "@xochi/client";
import { mintTradeRef, type XochiWidgetEvent } from "@xochi/widget-lib";

/** Frame-local reporting state for one intent runtime. Ramps use only the legacy events. */
export function createTradeLifecycle() {
  const attempted = new Map<string, string>();
  let quoteRequested = false;
  let swap: { ref: string; quoted: boolean; signed: boolean; intentId: string | null } | null =
    null;

  return (
    before: Model,
    after: Model,
    body: MsgBody,
    swapFunnel: boolean,
    fetchingQuote: boolean,
  ): XochiWidgetEvent[] => {
    const events: XochiWidgetEvent[] = [];
    if (before.intent.intentId !== null && before.intent.intentId !== after.intent.intentId) {
      attempted.delete(before.intent.intentId);
    }
    if (swapFunnel) {
      if (
        body.type === "ResetRequested" ||
        (body.type === "QuoteRequested" && (!body.amount || body.amount === "0")) ||
        (body.type === "ResumeRequested" && before.intent !== after.intent)
      ) {
        quoteRequested = false;
        swap = null;
      } else if (!swap && (body.type === "QuoteRequested" || body.type === "RefreshRequested")) {
        quoteRequested = true;
      }

      // QuoteRequested is debounced and may never produce an API request.
      // Timers and visibility changes only continue an existing attempt.
      if (!swap && quoteRequested && fetchingQuote) {
        swap = { ref: mintTradeRef(), quoted: false, signed: false, intentId: null };
        quoteRequested = false;
        events.push({ name: "trade:started", tradeRef: swap.ref });
      }

      const quote = after.intent.quote;
      if (
        swap &&
        body.type === "QuoteReplied" &&
        body.result.ok &&
        before.flights.some((flight) => flight.id === body.flight && flight.stage === "api") &&
        after.intent !== before.intent &&
        after.intent.status === "quoted" &&
        quote === body.result.quote &&
        quote.canSolve &&
        !after.intent.error
      ) {
        // The displayed price can be a preview. An executable requote then
        // binds the same attempt to its intent without counting another quote.
        swap.intentId = after.intent.intentId;
        if (!swap.quoted) {
          swap.quoted = true;
          events.push({ name: "trade:quoted", tradeRef: swap.ref });
        }
      }
    }

    const quoteRef = swap?.quoted && swap.intentId === after.intent.intentId ? swap.ref : undefined;
    if (
      swapFunnel &&
      swap &&
      quoteRef &&
      !swap.signed &&
      body.type === "SignReplied" &&
      body.result.ok &&
      before.intent.status === "signing" &&
      before.intent.intentId === after.intent.intentId &&
      before.sign?.id === body.flow &&
      before.sign.stage === body.purpose &&
      after.intent.status === "executing" &&
      after.sign?.id === body.flow &&
      after.sign.stage === "execute" &&
      after.sign.execute
    ) {
      // The machine stages execute only on the last signature. The nonce is
      // the machine step time; a prompt can outlive the quote it signed.
      const deadline = executeDeadline(after.intent.quote);
      if (deadline !== null && after.sign.execute.request.nonce < deadline * 1000) {
        swap.signed = true;
        events.push({ name: "trade:signed", tradeRef: quoteRef });
      }
    }
    for (const event of tradeEvents(before, after, body, attempted, quoteRef)) {
      events.push(event);
      if (
        (event.name === "trade:completed" || event.name === "trade:failed") &&
        event.tradeRef === swap?.ref
      ) {
        quoteRequested = false;
        swap = null;
      }
    }
    return events;
  };
}

/**
 * The events one step produced. `attempted` maps the intent ids whose terminal
 * outcomes belong to the host to their trade refs; the caller keeps it across
 * steps and it never leaves the frame.
 */
export function tradeEvents(
  before: Model,
  after: Model,
  body: MsgBody,
  attempted: Map<string, string>,
  quoteRef?: string,
): XochiWidgetEvent[] {
  const events: XochiWidgetEvent[] = [];
  const intentId = after.intent.intentId;
  const status = after.intent.status;
  /** Reuse the quote's ref, or mint one for a legacy event without an in-frame quote. */
  const adopt = (id: string): string => {
    const known = attempted.get(id);
    if (known !== undefined) return known;
    const minted = quoteRef ?? mintTradeRef();
    attempted.set(id, minted);
    return minted;
  };
  if (intentId !== null) {
    if (before.sign === null && after.sign !== null) adopt(intentId);
    // Canceling or rejecting a pre-dispatch signature returns to browsing.
    // The quote can already expire in that step. Keep the swap ref for requoting.
    if (before.intent.status === "signing" && (status === "quoted" || status === "expired")) {
      attempted.delete(intentId);
    }
  }

  // Confirming a deposit route starts an attempt without an execute call.
  if (
    body.type === "SignRequested" &&
    before.intent.status === "quoted" &&
    status === "awaiting_deposit" &&
    intentId !== null &&
    before.intent.intentId === intentId
  ) {
    adopt(intentId);
  }

  // A reload can adopt an attempt whose execute or deposit confirmation happened
  // in the previous session. Quote-only and terminal resumes remain silent.
  if (
    body.type === "ResumeRequested" &&
    before.intent.status === "idle" &&
    !before.intent.intentId &&
    intentId &&
    body.intentId === intentId &&
    body.status === status &&
    body.owner &&
    (status === "awaiting_deposit" ||
      status === "executing" ||
      status === "bridging" ||
      status === "settling")
  ) {
    adopt(intentId);
  }

  // Mirror the machine's execute acceptance: a late reply it ignores must not
  // become a host event for whatever intent happens to be current now.
  const execute = before.sign?.stage === "execute" ? before.sign.execute : undefined;
  if (
    body.type === "ExecuteReplied" &&
    body.result.ok &&
    body.result.response.success === true &&
    after.sign === null &&
    before.sign?.id === body.flow &&
    execute !== undefined &&
    execute.resendAt === null &&
    intentId !== null &&
    before.intent.intentId === intentId &&
    execute.request.intentId === intentId &&
    body.result.response.intentId === intentId &&
    after.intent.status !== "failed" &&
    !after.intent.notSent
  ) {
    events.push({ name: "trade:submitted", tradeRef: adopt(intentId) });
  }

  const tradeRef = intentId === null ? undefined : attempted.get(intentId);
  if (
    status !== before.intent.status &&
    isTerminalIntentStatus(status) &&
    intentId !== null &&
    tradeRef !== undefined
  ) {
    attempted.delete(intentId);
    if (status === "completed") {
      events.push({ name: "trade:completed", tradeRef });
    } else {
      const error = after.intent.error;
      const reason =
        (typeof error === "string" ? error : error?.message) ||
        (status === "failed" ? "Trade failed" : `Trade ${status}`);
      events.push({ name: "trade:failed", tradeRef, error: reason });
    }
  }
  return events;
}
