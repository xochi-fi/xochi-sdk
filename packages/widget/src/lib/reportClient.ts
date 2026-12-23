/**
 * The one way a report leaves the widget. Only the Report popover's Send calls
 * it, so nothing is sent before a tap, and it answers whether the API saved the
 * report.
 *
 * Two endpoints, one path: a report about an order goes to `/api/report` with
 * the order and the wallet (the popover says so); any other goes to
 * `/api/bug-reports`, which takes neither.
 */

import { API_URL } from "../config.js";
import type { SwapFailureRef } from "./swapFlowPhase.js";

export type ReportScreen =
  | "swap"
  | "send"
  | "receive"
  | "activity"
  | "claims"
  | "onramp"
  | "offramp"
  | "quote_failed"
  | "intent_failed";

/** The Worker's `BUG_REPORT_MAX_LENGTH`, and its limit on an order's reason. */
export const NOTE_MAX = 2000;

/** The body of `POST /api/bug-reports`. */
interface WidgetReport {
  readonly submission_id: string;
  readonly widget: {
    readonly screen: ReportScreen;
    readonly viewport: "narrow" | "regular";
    readonly look: "candidate-d" | "classic";
  };
  readonly support_code?: string;
  readonly kind?: "bug" | "feedback";
  readonly note?: string;
}

/** A composed report. Keep it for a retry: the same submission is never saved twice. */
export type Report =
  | { readonly to: "widget"; body: WidgetReport }
  | { readonly to: "order"; readonly body: Readonly<Record<string, unknown>> };

export function widgetReport(input: Omit<WidgetReport, "submission_id">): Report {
  return { to: "widget", body: { submission_id: crypto.randomUUID(), ...input } };
}

export function orderReport(ref: SwapFailureRef, note?: string, supportCode?: string): Report {
  // The note first: the reason is cut at the Worker's limit.
  const reason = [
    note && `Note: ${note}`,
    ref.reason,
    supportCode && `Support code: ${supportCode}`,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, NOTE_MAX);
  return {
    to: "order",
    body: {
      intent_id: ref.intentId ?? undefined,
      quote_id: ref.quoteId ?? undefined,
      status: ref.status,
      reason,
      from_chain_id: ref.fromChainId,
      to_chain_id: ref.toChainId,
      from_token: ref.fromToken,
      to_token: ref.toToken,
      from_amount: ref.fromAmount,
      wallet: ref.wallet,
      app_version: ref.appVersion,
      // navigator.userAgent is intentionally NOT sent: binding a high-entropy
      // UA string to wallet + trade in an unauthenticated payload is a privacy
      // fingerprint.
      client_ts: ref.timestamp,
    },
  };
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
}

/** Whether the API saved the report. Never throws. */
export async function sendReport(report: Report): Promise<boolean> {
  try {
    if (report.to === "order") return (await post("/api/report", report.body)).ok;
    const first = await post("/api/bug-reports", report.body);
    if (first.status !== 400) return first.status === 201;
    // A Worker older than kind and note refuses them. Send the report without
    // them once, as a new submission, rather than lose it.
    const { kind, note, ...plain } = report.body;
    if (kind === undefined && note === undefined) return false;
    report.body = { ...plain, submission_id: crypto.randomUUID() };
    return (await post("/api/bug-reports", report.body)).status === 201;
  } catch {
    return false;
  }
}
