import { describe, expect, it } from "vitest";
import type { Model, MsgBody, QuoteResponse } from "@xochi/client";
import { TRADE_REF_PATTERN } from "@xochi/widget-lib";
import { createTradeLifecycle, tradeEvents } from "./tradeLifecycle.js";

// tradeEvents reads only `sign` and `intent.{status,intentId,error,notSent}`.
const model = (
  status: string,
  opts: {
    intentId?: string | null;
    signing?: boolean;
    executeStage?: boolean;
    error?: unknown;
    notSent?: boolean;
    quote?: QuoteResponse;
    quoteFlight?: string;
  } = {},
): Model =>
  ({
    sign: opts.signing
      ? opts.executeStage
        ? {
            id: "flow1",
            stage: "execute",
            execute: {
              request: { intentId: opts.intentId ?? "xi_1" },
              resendAt: null,
            },
          }
        : { id: "flow1" }
      : null,
    flights: opts.quoteFlight ? [{ id: opts.quoteFlight, stage: "api" }] : [],
    intent: {
      status,
      intentId: opts.intentId === undefined ? "xi_1" : opts.intentId,
      error: opts.error ?? null,
      notSent: opts.notSent ?? false,
      quote: opts.quote ?? null,
    },
  }) as unknown as Model;

const executed = {
  type: "ExecuteReplied",
  flow: "flow1",
  result: { ok: true, response: { intentId: "xi_1", success: true } },
} as unknown as MsgBody;
const executedOtherIntent = {
  type: "ExecuteReplied",
  flow: "flow1",
  result: { ok: true, response: { intentId: "xi_2", success: true } },
} as unknown as MsgBody;
const executeInDoubt = {
  type: "ExecuteReplied",
  flow: "flow1",
  result: { ok: false, error: {} },
} as unknown as MsgBody;
const polled = { type: "StatusReplied" } as unknown as MsgBody;
const signRequested = { type: "SignRequested" } as unknown as MsgBody;
const resumed = (status: string, intentId = "xi_1") =>
  ({
    type: "ResumeRequested",
    intentId,
    status,
    owner: "0xabc",
    depositDeadline: null,
  }) as unknown as MsgBody;

/** A trade ref for each intent id in tests that start mid-trade. */
const REF: Record<string, string> = { xi_1: `tr_${"1".repeat(32)}`, xi_2: `tr_${"2".repeat(32)}` };
const known = (...ids: string[]): Map<string, string> => new Map(ids.map((id) => [id, REF[id]]));
/** Any ref this frame minted. */
const MINTED = expect.stringMatching(TRADE_REF_PATTERN);

describe("swap quote stages", () => {
  const request = { type: "QuoteRequested", amount: "123" } as const;
  const debounce = { type: "TimerFired", timer: "debounce" } as const;
  const refresh = { type: "TimerFired", timer: "refresh" } as const;
  const idle = model("idle", { intentId: null });
  const quoting = model("quoting", { intentId: null, quoteFlight: "q2" });
  const quote = { canSolve: true } as QuoteResponse;
  const reply = (flight: string, value = quote): MsgBody => ({
    type: "QuoteReplied",
    flight,
    result: { ok: true, quote: value },
  });

  it("uses only the first applied usable quote and follows a replacement intent", () => {
    const report = createTradeLifecycle();
    expect(report(idle, quoting, refresh, true, true)).toEqual([]);
    expect(report(idle, idle, request, true, false)).toEqual([]);
    const [started] = report(idle, quoting, debounce, true, true);
    expect(started).toEqual({ name: "trade:started", tradeRef: MINTED });

    expect(report(quoting, quoting, reply("q1"), true, false)).toEqual([]);
    const declined = { canSolve: false } as QuoteResponse;
    expect(
      report(quoting, model("failed", { quote: declined }), reply("q2", declined), true, false),
    ).toEqual([]);

    const preview = { canSolve: true, preview: true } as QuoteResponse;
    const shown = model("quoted", { quote: preview, intentId: null, quoteFlight: "q3" });
    expect(report(quoting, shown, reply("q2", preview), true, false)).toEqual([
      { ...started, name: "trade:quoted" },
    ]);
    const replacement = model("quoted", { quote });
    expect(report(shown, replacement, reply("q3"), true, false)).toEqual([]);
    const executing = model("executing", { signing: true, executeStage: true });
    expect(report(replacement, executing, signRequested, true, false)).toEqual([]);
    expect(report(executing, executing, executed, true, false)).toEqual([]);
    const failed = model("failed");
    expect(report(executing, failed, executed, true, false)).toEqual([
      { ...started, name: "trade:failed", error: "Trade failed" },
    ]);
    expect(report(failed, quoting, refresh, true, true)).toEqual([]);
    const next = report(failed, quoting, { type: "RefreshRequested" }, true, true);
    expect(next).toEqual([{ name: "trade:started", tradeRef: MINTED }]);
    expect(next).not.toEqual([started]);
  });

  it("closes an abandoned attempt and stays silent for ramps", () => {
    const report = createTradeLifecycle();
    expect(report(idle, quoting, request, false, true)).toEqual([]);
    expect(report(quoting, model("quoted", { quote }), reply("q2"), false, false)).toEqual([]);
    report(idle, idle, request, true, false);
    const first = report(idle, quoting, debounce, true, true);
    report(quoting, idle, { type: "ResetRequested" }, true, false);
    expect(report(idle, idle, reply("q2"), true, false)).toEqual([]);
    report(idle, idle, request, true, false);
    const second = report(idle, quoting, debounce, true, true);
    expect(second).toEqual([{ name: "trade:started", tradeRef: MINTED }]);
    expect(second).not.toEqual(first);
  });

  it.each(["quoted", "expired"])("keeps the swap ref when cancellation returns %s", (status) => {
    const report = createTradeLifecycle();
    const shown = model("quoted", { quote });
    const signing = model("signing", { quote, signing: true });
    const expired = model("expired", { quote });
    report(idle, idle, request, true, false);
    const [started] = report(idle, quoting, debounce, true, true);
    expect(report(quoting, shown, reply("q2"), true, false)).toEqual([
      { ...started, name: "trade:quoted" },
    ]);
    report(shown, signing, signRequested, true, false);
    const canceled = status === "quoted" ? shown : expired;
    expect(report(signing, canceled, { type: "CancelSignRequested" }, true, false)).toEqual([]);
    if (status === "quoted") {
      expect(report(shown, expired, { type: "TimerFired", timer: "expiry" }, true, false)).toEqual(
        [],
      );
    }
    expect(report(expired, quoting, { type: "RefreshRequested" }, true, true)).toEqual([]);
    expect(report(quoting, shown, reply("q2"), true, false)).toEqual([]);

    report(shown, signing, signRequested, true, false);
    const executing = model("executing", { signing: true, executeStage: true });
    expect(report(executing, model("completed"), executed, true, false)).toEqual([
      { ...started, name: "trade:submitted" },
      { ...started, name: "trade:completed" },
    ]);
  });
});

describe("tradeEvents", () => {
  it("reports submitted when execute answers, then completed on settlement", () => {
    const attempted = new Map<string, string>();
    expect(
      tradeEvents(model("quoted"), model("quoted", { signing: true }), polled, attempted),
    ).toEqual([]);
    expect(
      tradeEvents(
        model("quoted", { signing: true, executeStage: true }),
        model("executing"),
        executed,
        attempted,
      ),
    ).toEqual([{ name: "trade:submitted", tradeRef: MINTED }]);
    expect(tradeEvents(model("executing"), model("completed"), polled, attempted)).toEqual([
      { name: "trade:completed", tradeRef: MINTED },
    ]);
    // Reported once.
    expect(tradeEvents(model("completed"), model("completed"), polled, attempted)).toEqual([]);
  });

  it("names every event of one trade by the same minted ref, never the intent id", () => {
    const attempted = new Map<string, string>();
    tradeEvents(model("quoted"), model("quoted", { signing: true }), polled, attempted);
    const ref = attempted.get("xi_1");
    expect(ref).toMatch(TRADE_REF_PATTERN);
    const events = [
      ...tradeEvents(
        model("quoted", { signing: true, executeStage: true }),
        model("executing"),
        executed,
        attempted,
      ),
      ...tradeEvents(model("executing"), model("completed"), polled, attempted),
    ];
    expect(events).toEqual([
      { name: "trade:submitted", tradeRef: ref },
      { name: "trade:completed", tradeRef: ref },
    ]);
    expect(JSON.stringify(events)).not.toContain("xi_1");
    // The ref is forgotten with the trade.
    expect(attempted.size).toBe(0);
  });

  it("reports an inline fill as submitted and completed in one step", () => {
    const attempted = known("xi_1");
    expect(
      tradeEvents(
        model("quoted", { signing: true, executeStage: true }),
        model("completed"),
        executed,
        attempted,
      ),
    ).toEqual([
      { name: "trade:submitted", tradeRef: REF.xi_1 },
      { name: "trade:completed", tradeRef: REF.xi_1 },
    ]);
  });

  it("does not report an in-doubt execute as submitted", () => {
    const attempted = known("xi_1");
    expect(
      tradeEvents(
        model("quoted", { signing: true, executeStage: true }),
        model("quoted"),
        executeInDoubt,
        attempted,
      ),
    ).toEqual([]);
  });

  // The Worker's finish-fault answer (`200 { success: false, status: "quoted",
  // reconciling: true }`): it ended its own claim, so the API did not accept the
  // order and the machine shows it not sent. Not "submitted" to the host.
  it("does not report an execute reply that leaves the order not sent", () => {
    const attempted = known("xi_1");
    expect(
      tradeEvents(
        model("executing", { signing: true, executeStage: true }),
        model("executing", { notSent: true }),
        executed,
        attempted,
      ),
    ).toEqual([]);
  });

  it("ignores a stale execute reply after a new quote replaces the intent", () => {
    const attempted = known("xi_1");
    expect(
      tradeEvents(
        model("quoted", { intentId: "xi_2" }),
        model("quoted", { intentId: "xi_2" }),
        executed,
        attempted,
      ),
    ).toEqual([]);
  });

  it("ignores an execute response naming another intent", () => {
    const attempted = known("xi_1");
    expect(
      tradeEvents(
        model("quoted", { signing: true, executeStage: true }),
        model("executing"),
        executedOtherIntent,
        attempted,
      ),
    ).toEqual([]);
  });

  it("reports a failure of an attempted trade with its error", () => {
    const attempted = known("xi_1");
    expect(
      tradeEvents(
        model("quoted", { signing: true, executeStage: true }),
        model("failed", { error: "Signing failed" }),
        executed,
        attempted,
      ),
    ).toEqual([{ name: "trade:failed", tradeRef: REF.xi_1, error: "Signing failed" }]);

    const refunded = known("xi_2");
    expect(
      tradeEvents(
        model("settling", { intentId: "xi_2" }),
        model("refunded", { intentId: "xi_2", error: { message: "Refunded on origin" } }),
        polled,
        refunded,
      ),
    ).toEqual([{ name: "trade:failed", tradeRef: REF.xi_2, error: "Refunded on origin" }]);
  });

  it("reports a confirmed deposit completing without reporting it submitted", () => {
    const attempted = new Map<string, string>();
    expect(
      tradeEvents(model("quoted"), model("awaiting_deposit"), signRequested, attempted),
    ).toEqual([]);
    expect([...attempted.keys()]).toEqual(["xi_1"]);
    expect(tradeEvents(model("awaiting_deposit"), model("executing"), polled, attempted)).toEqual(
      [],
    );
    expect(tradeEvents(model("executing"), model("completed"), polled, attempted)).toEqual([
      { name: "trade:completed", tradeRef: MINTED },
    ]);
  });

  it("reports a confirmed deposit failing without reporting it submitted", () => {
    const attempted = new Map<string, string>();
    expect(
      tradeEvents(model("quoted"), model("awaiting_deposit"), signRequested, attempted),
    ).toEqual([]);
    expect(
      tradeEvents(
        model("awaiting_deposit"),
        model("failed", { error: "Deposit expired" }),
        polled,
        attempted,
      ),
    ).toEqual([{ name: "trade:failed", tradeRef: MINTED, error: "Deposit expired" }]);
  });

  it("reports a resumed executing intent completing without reporting it submitted", () => {
    const attempted = new Map<string, string>();
    expect(
      tradeEvents(
        model("idle", { intentId: null }),
        model("executing"),
        resumed("executing"),
        attempted,
      ),
    ).toEqual([]);
    expect([...attempted.keys()]).toEqual(["xi_1"]);
    expect(tradeEvents(model("executing"), model("completed"), polled, attempted)).toEqual([
      { name: "trade:completed", tradeRef: MINTED },
    ]);
  });

  it("reports a resumed settling intent failing without reporting it submitted", () => {
    const attempted = new Map<string, string>();
    expect(
      tradeEvents(
        model("idle", { intentId: null }),
        model("settling"),
        resumed("settling"),
        attempted,
      ),
    ).toEqual([]);
    expect(
      tradeEvents(
        model("settling"),
        model("failed", { error: "Settlement reverted" }),
        polled,
        attempted,
      ),
    ).toEqual([{ name: "trade:failed", tradeRef: MINTED, error: "Settlement reverted" }]);
  });

  it("does not attempt quote-only, refused, or stale deposit and resume transitions", () => {
    const attempted = new Map<string, string>();
    expect(
      tradeEvents(model("idle", { intentId: null }), model("quoted"), resumed("quoted"), attempted),
    ).toEqual([]);
    expect(tradeEvents(model("quoted"), model("failed"), polled, attempted)).toEqual([]);

    const current = model("executing", { intentId: "xi_2" });
    expect(tradeEvents(current, current, resumed("executing", "xi_2"), attempted)).toEqual([]);
    expect(
      tradeEvents(current, model("completed", { intentId: "xi_2" }), polled, attempted),
    ).toEqual([]);

    expect(
      tradeEvents(
        model("quoted", { intentId: "xi_1" }),
        model("awaiting_deposit", { intentId: "xi_2" }),
        signRequested,
        attempted,
      ),
    ).toEqual([]);
    expect(attempted.size).toBe(0);
  });

  it("stays silent for a quote that fails or expires without a trade being attempted", () => {
    const attempted = new Map<string, string>();
    expect(tradeEvents(model("quoted"), model("expired"), polled, attempted)).toEqual([]);
    expect(
      tradeEvents(model("quoting"), model("failed", { error: "HTTP 500" }), polled, attempted),
    ).toEqual([]);
  });
});
