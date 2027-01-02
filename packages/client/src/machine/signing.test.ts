import { describe, expect, it } from "vitest";
import { SIGN_PROMPT_TIMEOUT_MS, type Effect } from "./machine.js";
import {
  ATTACKER,
  CONFIG,
  SOLVER,
  Session,
  T0,
  apiCalls,
  ctx,
  erc3009Pull,
  firmLongTailQuote,
  intentTypedData,
  only,
  quote,
  walletCalls,
} from "./test/session.js";

const expiry = T0 + 300_000;
const early = T0 + 30_000;
const earlySec = early / 1000;

// Deliberately shorten one field at a time in synthetic quotes. A firm
// quote's intent deadline must equal its expiry, so the earlier intent is legacy.
function order(first: "quote" | "intent" | "erc3009" | "permit2" = "quote") {
  const pull = erc3009Pull();
  return quote({
    expiry: new Date(expiry).toISOString(),
    ...(first === "intent" && { eip712Data: intentTypedData({ deadline: String(earlySec) }) }),
    pullAuthorization:
      first === "intent"
        ? undefined
        : first === "permit2"
          ? firmLongTailQuote({ expiry: expiry / 1000, pullDeadline: earlySec }).pullAuthorization
          : first === "erc3009"
            ? { ...pull, message: { ...pull.message, validBefore: String(earlySec) } }
            : pull,
  });
}

function setup(stepwise: boolean, served = order()) {
  const s = new Session(ctx({}, { stepwise }), {
    ...CONFIG,
    solverPin: { ...CONFIG.solverPin, permit2Allowlist: [SOLVER.toLowerCase()] },
  });
  s.quoteWith(served);
  expect(s.intent.status).toBe("quoted");
  return s;
}

const confirm = (s: Session) =>
  only(walletCalls(s.send({ type: "SignRequested" }), "signTypedData"));
const tap = (s: Session) =>
  only(walletCalls(s.send({ type: "PullSignRequested" }), "ensureApproval"));
const approve = (s: Session, flow: string) =>
  s.send({ type: "ApprovalReplied", flow, result: { ok: true, approved: true } });
const reply = (s: Session, prompt: { flow: string; purpose: "intent" | "pull" }, ms = 0) =>
  s.send(
    {
      type: "SignReplied",
      flow: prompt.flow,
      purpose: prompt.purpose,
      result: { ok: true, signature: "0x" + prompt.purpose },
    },
    ms,
  );
const timeout = { type: "TimerFired", timer: "signPrompt" } as const;

function noProgress(fx: Effect[]) {
  expect(walletCalls(fx, "signTypedData")).toEqual([]);
  expect(walletCalls(fx, "ensureApproval")).toEqual([]);
  expect(apiCalls(fx, "execute")).toEqual([]);
}

describe.each([false, true])("prompt deadlines (stepwise = %s)", (stepwise) => {
  it.each([-1, 0, 1])("checks each reply at 90s %i ms without timer delivery", (offset) => {
    const ms = SIGN_PROMPT_TIMEOUT_MS + offset;
    const s = setup(stepwise);
    s.hidden = true;
    const first = confirm(s);
    let fx = reply(s, first, ms);
    if (offset >= 0) {
      noProgress(fx);
      expect(s.intent.status).toBe("quoted");
      expect(s.model.pendingIntentSig).toBeNull();
      const retry = confirm(s);
      expect(retry.flow).not.toBe(first.flow);
      noProgress(reply(s, first));
      fx = reply(s, retry);
    }
    const approval = stepwise ? tap(s) : only(walletCalls(fx, "ensureApproval"));
    noProgress(s.send(timeout)); // stale first timer during approval
    const pull = only(walletCalls(approve(s, approval.flow), "signTypedData"));
    noProgress(s.send(timeout, 1)); // first timer cannot end prompt two
    const answered = reply(s, pull, ms - 1);
    if (offset < 0) {
      expect(apiCalls(answered, "execute")).toHaveLength(1);
      const submitted = s.model.sign;
      noProgress(s.send(timeout, 1000));
      noProgress(s.send({ type: "PullSignRequested" }, 310_000));
      expect(s.model.sign).toBe(submitted);
    } else {
      noProgress(answered);
      expect(s.receipt.signing.kind).toBe(stepwise ? "awaiting_second" : "ready");
      expect(s.model.pendingIntentSig).toBe(stepwise ? "0xintent" : null);
      if (stepwise) {
        const retry = tap(s);
        expect(s.intent.error).toBeNull();
        expect(retry.flow).not.toBe(pull.flow);
        const fresh = only(walletCalls(approve(s, retry.flow), "signTypedData"));
        noProgress(reply(s, pull));
        noProgress(s.send(timeout));
        expect(apiCalls(reply(s, fresh), "execute")).toHaveLength(1);
        noProgress(reply(s, fresh));
      }
    }
  });
});

it.each(["reply", "timer"])("ends a prompt when the clock was set back (%s)", (first) => {
  const s = setup(false, order("intent"));
  const prompt = confirm(s);
  s.now -= 3_600_000;
  if (first === "timer") noProgress(s.send(timeout));
  noProgress(reply(s, prompt));
  expect(s.intent.status).toBe("quoted");
  expect(s.model.sign).toBeNull();
  expect(s.model.pendingIntentSig).toBeNull();
});

it("abandons a held signature on Cancel but not on navigation", () => {
  const s = setup(true);
  const old = confirm(s);
  noProgress(reply(s, old));
  for (const quotesSuspended of [true, false]) {
    noProgress(s.send({ type: "ContextChanged", ctx: { ...s.model.ctx, quotesSuspended } }));
    expect(s.receipt.signing.kind).toBe("awaiting_second");
  }
  noProgress(s.send({ type: "CancelSignRequested" }));
  expect(s.receipt.signing).toEqual({ kind: "ready", signatures: 2 });
  expect(s.model.pendingIntentSig).toBeNull();
  noProgress(s.send({ type: "PullSignRequested" }));
  const fresh = confirm(s);
  expect(fresh.flow).not.toBe(old.flow);
  expect(s.intent.error).toBeNull();
  noProgress(reply(s, old));
  expect(s.model.sign?.id).toBe(fresh.flow);
});

it.each([
  ["account", ctx({}, { stepwise: true, address: ATTACKER })],
  ["chain", ctx({}, { stepwise: true, chainId: 1 })],
  ["connector mode", ctx()],
  ["recipient", ctx({ recipientAddress: ATTACKER }, { stepwise: true })],
  ["authorization", ctx({ quoteAuthorized: false }, { stepwise: true })],
  ["reset", null],
] as const)("does not revive a held signature after a change of %s", (_, changed) => {
  const s = setup(true);
  const original = s.model.ctx;
  const prompt = confirm(s);
  noProgress(reply(s, prompt));
  s.send(changed ? { type: "ContextChanged", ctx: changed } : { type: "ResetRequested" });
  s.send({ type: "ContextChanged", ctx: original });
  noProgress(reply(s, prompt));
  noProgress(s.send({ type: "PullSignRequested" }));
  expect(s.model.pendingIntentSig).toBeNull();
  expect(s.model.awaitingPull).toBe(false);
});

it("discards step one when the order runs out before the second prompt timeout", () => {
  const s = setup(true, quote({ pullAuthorization: erc3009Pull() }));
  reply(s, confirm(s));
  const pull = only(walletCalls(approve(s, tap(s).flow), "signTypedData"));
  noProgress(s.send(timeout, SIGN_PROMPT_TIMEOUT_MS));
  expect(s.intent.status).toBe("expired");
  expect(s.model.pendingIntentSig).toBeNull();
  noProgress(reply(s, pull));
});

it("releases a withheld first execute with no poll or submission clock", () => {
  const s = setup(false, order("intent"));
  s.now = early - 1;
  const { flow } = only(apiCalls(reply(s, confirm(s)), "execute"));
  const stopped = {
    type: "ExecuteReplied",
    flow,
    withheld: true,
    result: {
      ok: false,
      error: { rejected: false, value: null, detail: "before fetch" },
    },
  } as const;
  noProgress(s.send(stopped, 1));
  expect(s.intent.status).toBe("expired");
  expect(s.model.submittedAt).toBeNull();
  expect(s.model.poll).toBeNull();
  expect(s.model.sign).toBeNull();
  expect(s.model.pendingIntentSig).toBeNull();
  noProgress(s.send(stopped));
});

it("does not take the order back on a withheld reply that carries a response", () => {
  const s = setup(false, order("intent"));
  const { flow } = only(apiCalls(reply(s, confirm(s)), "execute"));
  s.send({
    type: "ExecuteReplied",
    flow,
    withheld: true,
    result: { ok: true, response: { success: true, intentId: "xi_1", status: "executing" } },
  });
  expect(s.intent.status).toBe("executing");
  expect(s.model.submittedAt).not.toBeNull();
  expect(s.model.poll?.stopped).toBe(false);
});

describe.each(["quote", "intent", "erc3009", "permit2"] as const)(
  "earliest deadline: %s",
  (first) => {
    const end = first === "quote" ? expiry : early;
    it.each([-1, 0, 1])("checks the initial execute at deadline %i ms", (offset) => {
      const s = setup(false, order(first));
      s.now = end - 2000;
      const intent = confirm(s);
      let last = intent;
      if (first !== "intent") {
        const approval = only(walletCalls(reply(s, intent), "ensureApproval"));
        last = only(walletCalls(approve(s, approval.flow), "signTypedData"));
      }
      s.now = end + offset;
      expect(apiCalls(reply(s, last), "execute")).toHaveLength(offset < 0 ? 1 : 0);
      expect(s.intent.status).toBe(offset < 0 ? "executing" : "expired");
      noProgress(reply(s, last));
    });

    it("keeps a fresh attempt available up to the exact deadline", () => {
      const s = setup(true, order(first));
      s.now = end - 1;
      s.send({ type: "TimerFired", timer: "expiry" });
      expect(s.intent.status).toBe("quoted");
      const prompt = confirm(s);
      s.now = end;
      noProgress(reply(s, prompt));
      expect(s.intent.status).toBe("expired");
    });

    it("stops before the first prompt and every continuation", () => {
      const served = order(first);
      const start = setup(true, served);
      start.now = end;
      noProgress(start.send({ type: "SignRequested" }));
      expect(start.intent.status).toBe("expired");
      if (first === "intent") return;
      for (const stage of ["intent", "waiting", "tap", "approval", "return"]) {
        const s = setup(true, served);
        s.now = end - 2000;
        const prompt = confirm(s);
        if (stage !== "intent") noProgress(reply(s, prompt));
        const approval = stage === "approval" ? tap(s) : null;
        s.now = end;
        if (approval) noProgress(approve(s, approval.flow));
        else if (stage === "intent") noProgress(reply(s, prompt));
        else if (stage === "tap") noProgress(s.send({ type: "PullSignRequested" }));
        else if (stage === "return") noProgress(s.send({ type: "VisibilityChanged" }));
        else noProgress(s.send({ type: "TimerFired", timer: "expiry" }));
        expect(s.intent.status, stage).toBe("expired");
        expect(s.model.pendingIntentSig).toBeNull();
        expect(s.model.sign).toBeNull();
      }
    });
  },
);
