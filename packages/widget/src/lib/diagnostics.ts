/**
 * Coded failure reports for the host (`@xochi/widget-lib` `diag:failure`).
 *
 * The frame posts them only to a host that asked (`failureEvents`); the bridge
 * drops them otherwise. Every value is drawn from widget-lib's closed
 * vocabulary and the bridge refuses anything else, so a call site can never
 * leak a message, an id, an address or an amount: the most it can say is a
 * code from the list, a supported chain id and a USD range index.
 *
 * One event per failure transition: the swap report is derived from one
 * machine step (a new error value or refusal, or a new terminal status), and
 * view reports (`useDiagOnce`) fire once per mount of the state they name.
 */

import { useEffect, useRef } from "react";
import {
  DIAG_CODES,
  diagCodeIsOnchain,
  diagAmountBucket,
  type DiagCode,
  type DiagFailureEvent,
  type DiagFlow,
  type DiagStage,
  type HostConnection,
} from "@xochi/widget-lib";
import { classifyFailure, type Model, type MsgBody, type SignRefusal } from "@xochi/client";
import { hostBridge } from "./hostBridge.js";

/** A report without its name; `diagEvent` fills it in. */
export type DiagReport = {
  [F in DiagFlow]: {
    kind?: "failure" | "stuck";
    flow: F;
    stage: DiagStage<F>;
    code: DiagCode;
    chainId?: number;
    usd?: number | null;
  };
}[DiagFlow];

/** A code from the vocabulary, or `other` for anything not on it. */
export function diagCode(value: string | undefined | null): DiagCode {
  return DIAG_CODES.find((code) => code === value) ?? "other";
}

/** The wire event for a report: the USD value becomes a range index (swap and deposit only). */
export function diagEvent(report: DiagReport): DiagFailureEvent {
  // A code whose outcome is public on-chain carries no chain and no range.
  const onchain = diagCodeIsOnchain(report.code);
  const chainId = onchain ? undefined : report.chainId;
  const bucket =
    !onchain && (report.flow === "swap" || report.flow === "deposit")
      ? diagAmountBucket(report.usd)
      : undefined;
  return {
    name: "diag:failure",
    kind: report.kind ?? "failure",
    flow: report.flow,
    stage: report.stage,
    code: report.code,
    ...(chainId === undefined ? {} : { chainId }),
    ...(bucket === undefined ? {} : { amountBucket: bucket }),
  } as DiagFailureEvent;
}

/**
 * Post one report. A side channel: a report the bridge refuses (a chain off
 * the allowlist) is retried without its chain, and nothing here throws into
 * the flow that failed.
 */
export function reportDiag(
  report: DiagReport,
  bridge: Pick<HostConnection, "emit"> | null = hostBridge,
): void {
  if (bridge === null) return;
  try {
    bridge.emit(diagEvent(report));
  } catch {
    try {
      bridge.emit(diagEvent({ ...report, chainId: undefined }));
    } catch (err) {
      console.error("[diagnostics] Dropped report", err);
    }
  }
}

/**
 * Report a view once per mount while `report` is non-null, and again only
 * after its code changes. For dead ends and blocked states shown to the user.
 */
export function useDiagOnce(report: DiagReport | null): void {
  const last = useRef<string | null>(null);
  const key = report === null ? null : `${report.flow}.${report.stage}.${report.code}`;
  useEffect(() => {
    if (key === null || report === null) {
      last.current = null;
      return;
    }
    if (last.current === key) return;
    last.current = key;
    reportDiag(report);
    // `key` names the report; its other fields do not make it a new one.
  }, [key]);
}

/**
 * Report the first visible failure for each requested route and amount.
 * Preview, wallet upgrade and background refresh share an attempt. A user
 * refresh opens a fresh attempt, even if the cached refusal is identical.
 */
export function createSwapQuoteDiagnostics() {
  let attemptKey: string | null = null;
  let reported = false;

  return (before: Model, after: Model, body: MsgBody): DiagReport | null => {
    const { fromChainId, toChainId, fromToken, toToken, settlementPreference } = after.ctx;
    const key = JSON.stringify([
      fromChainId,
      toChainId,
      fromToken,
      toToken,
      settlementPreference,
      after.amount,
    ]);
    if (
      key !== attemptKey ||
      body.type === "ResetRequested" ||
      (body.type === "RefreshRequested" &&
        after.flights.some((newFlight) => !before.flights.some(({ id }) => id === newFlight.id)))
    ) {
      attemptKey = key;
      reported = false;
    }
    if (
      reported ||
      body.type !== "QuoteReplied" ||
      before.intent === after.intent ||
      !after.intent.error
    ) {
      return null;
    }
    const flight = before.flights.find(({ id, stage }) => id === body.flight && stage === "api");
    if (!flight || flight.silent || flight.allocate) return null;
    reported = true;

    const error = after.intent.error;
    const category = body.result.ok
      ? body.result.quote.errorCategory
      : typeof error === "string"
        ? undefined
        : error.errorCategory;
    return {
      flow: "swap",
      stage: "quote",
      code: diagCode(classifyFailure(error, category).kind),
      chainId: fromChainId,
    };
  };
}

const REFUSAL_CODES: Record<SignRefusal["kind"], DiagCode> = {
  wrong_chain: "wrong_chain",
  wallet_changed: "wrong_wallet",
  payout_mismatch: "payout_mismatch",
  pull_unpinned: "pull_unpinned",
  approval_required: "approval_required",
};

function swapStage(before: Model, body: MsgBody): { flow: "swap" | "deposit"; stage: string } {
  const status = before.intent.status;
  if (status === "awaiting_deposit") return { flow: "deposit", stage: "route" };
  if (before.sign?.stage === "execute" || status === "executing")
    return { flow: "swap", stage: "execute" };
  if (status === "bridging" || status === "settling") return { flow: "swap", stage: "settle" };
  if (before.sign !== null || status === "signing" || body.type === "SignRequested")
    return { flow: "swap", stage: "sign" };
  return { flow: "swap", stage: "quote" };
}

/** What makes two error values the same failure: their content, not their identity. */
function errorKey(error: Model["intent"]["error"]): string | null {
  if (error === null) return null;
  return typeof error === "string"
    ? error
    : `${error.message}|${error.code ?? ""}|${error.errorCategory ?? ""}`;
}

/**
 * The swap report one machine step produced, or null. A step reports when it
 * sets a different error or a new sign refusal, or moves the intent to
 * `refunded` / `expired` without one. The code is the SDK's failure kind,
 * never its text. A quote-stage message with no wallet connected (a prompt to
 * connect, not a failure) is not reported.
 */
export function swapDiagReport(
  before: Model,
  after: Model,
  body: MsgBody,
  usd: number | null,
): DiagReport | null {
  const { error, refusal, status } = after.intent;
  let code: DiagCode | null = null;
  if (refusal !== null && refusal !== before.intent.refusal) {
    code = REFUSAL_CODES[refusal.kind];
  } else if (error !== null && errorKey(error) !== errorKey(before.intent.error)) {
    const category = typeof error === "string" ? undefined : error.errorCategory;
    code = diagCode(classifyFailure(error, category).kind);
  } else if (status !== before.intent.status && (status === "refunded" || status === "expired")) {
    code = status === "refunded" ? "refunded" : "expired";
  }
  if (code === null) return null;
  const { flow, stage } = swapStage(before, body);
  if (stage === "quote" && !after.ctx.wallet.address) return null;
  return {
    flow,
    stage,
    code,
    chainId: after.ctx.fromChainId,
    usd,
  } as DiagReport;
}
