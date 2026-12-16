/**
 * Receive-amount quotes (item 404) on the machine alone: an amount typed in
 * the receive field is quoted `exact_output`, the served input is bound
 * before anything can be signed, and the side is part of the question.
 */

import { describe, it, expect } from "vitest";
import { holdsCurrentQuote } from "./machine.js";
import { mapQuoteResponse } from "./wire.js";
import { QuoteResponseSchema } from "../shared/index.js";
import {
  AMOUNT,
  Session,
  TO_AMOUNT,
  apiCalls,
  ctx,
  intentTypedData,
  only,
  quote,
  walletCalls,
} from "./test/session.js";

/** Type `amount` in the receive field and let the debounce fire. */
const requestReceive = (s: Session, amount = TO_AMOUNT) => {
  s.send({ type: "QuoteRequested", amount, side: "receive" });
  return only(apiCalls(s.send({ type: "TimerFired", timer: "debounce" }, 500), "quote"));
};

describe("exact_output quote", () => {
  it.each(["decline", "mismatched payout", "transport error"])(
    "clears a receive-side %s and bypasses cache after a tab switch",
    (failure) => {
      const s = new Session();
      const call = requestReceive(s);
      s.send({
        type: "QuoteReplied",
        flight: call.flight,
        result:
          failure === "transport error"
            ? { ok: false, error: { rejected: false, value: "offline", detail: "offline" } }
            : {
                ok: true,
                quote:
                  failure === "decline"
                    ? quote({ canSolve: false, error: "amount_too_small" })
                    : quote({ fromAmount: AMOUNT, toAmount: "1" }),
              },
      });
      expect(s.intent.status).toBe("failed");
      expect(s.intent.error).toBeTruthy();
      expect(s.intent.declinedRequest).toBeNull();
      s.send({ type: "ContextChanged", ctx: ctx({ quotesSuspended: true }) });
      expect(s.intent.status).toBe("idle");
      expect(s.intent.error).toBeNull();
      expect(s.intent.quote).toBeNull();
      s.send({ type: "ContextChanged", ctx: ctx() });
      const fresh = requestReceive(s);
      expect(fresh.forceRefresh).toBe(true);
      expect(fresh.request.outputAmount).toBe(TO_AMOUNT);
      s.send({
        type: "QuoteReplied",
        flight: fresh.flight,
        result: { ok: true, quote: quote({ fromAmount: AMOUNT }) },
      });
      expect(s.intent.status).toBe("quoted");
      expect(requestReceive(s).forceRefresh).toBe(false);
    },
  );

  it("asks for the typed payout, not an input", () => {
    const s = new Session();
    const call = requestReceive(s);
    expect(call.request).toMatchObject({ swapKind: "exact_output", outputAmount: TO_AMOUNT });
    expect(call.request.fromAmount).toBeUndefined();
  });

  it("holds the solver-sized input as the quoted pay amount and signs it", () => {
    const s = new Session();
    const call = requestReceive(s);
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: { ok: true, quote: quote({ fromAmount: AMOUNT }) },
    });
    expect(s.intent.status).toBe("quoted");
    expect(s.intent.quotedFromAmount).toBe(AMOUNT);
    expect(s.intent.quotedAmount).toBe(TO_AMOUNT);
    expect(s.intent.quotedSide).toBe("receive");
    expect(holdsCurrentQuote(s.model)).toBe(true);
    expect(s.receipt.signing).toEqual({ kind: "ready", signatures: 1 });
    expect(walletCalls(s.send({ type: "SignRequested" }), "signTypedData")).toHaveLength(1);
  });

  it.each([
    ["a payout other than the one typed", { fromAmount: AMOUNT, toAmount: "499999999999999" }],
    ["no served input", {}],
    ["a zero served input", { fromAmount: "0" }],
  ])("refuses %s", (_label, over) => {
    const s = new Session();
    const call = requestReceive(s);
    s.send({ type: "QuoteReplied", flight: call.flight, result: { ok: true, quote: quote(over) } });
    expect(s.intent.status).toBe("failed");
    expect(s.intent.quote).toBeNull();
  });

  it("refuses a signed input above the input the quote states", () => {
    const s = new Session();
    const call = requestReceive(s);
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: {
        ok: true,
        quote: quote({
          fromAmount: AMOUNT,
          eip712Data: intentTypedData({ fromAmount: "1000001" }),
        }),
      },
    });
    expect(s.intent.status).toBe("failed");
    expect(s.intent.quote).toBeNull();
  });

  it("reads the same digits on the other side as a new question", () => {
    const s = new Session();
    const call = requestReceive(s, AMOUNT);
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: {
        ok: true,
        quote: quote({
          fromAmount: "2000000",
          toAmount: AMOUNT,
          eip712Data: intentTypedData({ fromAmount: "2000000", toAmount: AMOUNT }),
        }),
      },
    });
    expect(holdsCurrentQuote(s.model)).toBe(true);
    // The same number, now as the input: the held quote no longer answers it.
    s.send({ type: "QuoteRequested", amount: AMOUNT, side: "pay" });
    expect(holdsCurrentQuote(s.model)).toBe(false);
    const repriced = only(
      apiCalls(s.send({ type: "TimerFired", timer: "debounce" }, 500), "quote"),
    );
    expect(repriced.request).toMatchObject({ fromAmount: AMOUNT });
    expect(repriced.request.swapKind).toBeUndefined();
  });

  it.each([
    ["a Tron deposit origin", ctx({ fromChainId: 728126428, fromToken: "TXYZ" })],
    ["a zk.money tag", ctx({ recipientTag: "alice" })],
  ])("never asks for a receive amount on %s", (_label, context) => {
    const s = new Session(context);
    s.send({ type: "QuoteRequested", amount: TO_AMOUNT, side: "receive" });
    const fx = s.send({ type: "TimerFired", timer: "debounce" }, 500);
    expect(apiCalls(fx, "quote")).toHaveLength(0);
    expect(s.intent.error).toBe("This route is not available right now.");
  });
});

describe("the taker-held input ceiling (SPEC 3.6 rule 7)", () => {
  /** A receive quote for TO_AMOUNT priced at `input`, signed for that input. */
  const priced = (input: string) =>
    quote({ fromAmount: input, eip712Data: intentTypedData({ fromAmount: input }) });

  /** Quote TO_AMOUNT on the receive side at AMOUNT, then open the confirm surface. */
  const confirming = () => {
    const s = new Session();
    const call = requestReceive(s);
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: { ok: true, quote: priced(AMOUNT) },
    });
    s.send({ type: "ContextChanged", ctx: ctx({ paused: true }) });
    return s;
  };
  const refresh = (s: Session) =>
    only(apiCalls(s.send({ type: "TimerFired", timer: "refresh" }, 1_000), "quote"));

  it("never lets a silent refresh raise the input the user is confirming", () => {
    const s = confirming();
    const call = refresh(s);
    expect(call.request).toMatchObject({ swapKind: "exact_output", outputAmount: TO_AMOUNT });
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: { ok: true, quote: priced("1000001") },
    });
    expect(s.intent.quotedFromAmount).toBe(AMOUNT);
    expect(s.intent.quote?.fromAmount).toBe(AMOUNT);
  });

  it("refuses it even when the signed intent alone carries the raise", () => {
    const s = confirming();
    const call = refresh(s);
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: {
        ok: true,
        quote: quote({
          fromAmount: AMOUNT,
          eip712Data: intentTypedData({ fromAmount: "1000001" }),
        }),
      },
    });
    expect(s.intent.quote?.eip712Data?.message?.fromAmount).toBe(AMOUNT);
  });

  it("takes a refresh that lowers the input", () => {
    const s = confirming();
    const call = refresh(s);
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: { ok: true, quote: priced("999999") },
    });
    expect(s.intent.quotedFromAmount).toBe("999999");
  });

  it("holds no ceiling before anything is confirmed: the new input is shown first", () => {
    const s = new Session();
    const call = requestReceive(s);
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: { ok: true, quote: priced(AMOUNT) },
    });
    const again = refresh(s);
    s.send({
      type: "QuoteReplied",
      flight: again.flight,
      result: { ok: true, quote: priced("1000001") },
    });
    expect(s.intent.quotedFromAmount).toBe("1000001");
  });
});

describe("recorded Worker exact_output quote", () => {
  it("binds, holds and signs the served input end to end", async () => {
    const { readFileSync } = await import("node:fs");
    const { _recorded_from: _provenance, ...recorded } = JSON.parse(
      readFileSync(
        new URL("./test/fixtures/worker-exact-output-quote.json", import.meta.url),
        "utf8",
      ),
    ) as Record<string, any>;
    // Rebase the time-relative fields onto the wall clock the signer bounds.
    const deadline = Math.floor(Date.now() / 1000) + 600;
    // A firm quote's expiry is its signed deadline (`assertFirmPayoutFloor`).
    recorded.expires_at = deadline;
    recorded.expiry = new Date(deadline * 1000).toISOString();
    recorded.eip712.message.deadline = deadline;
    recorded.pull_authorization.message.validBefore = deadline + 300;
    const served = QuoteResponseSchema.parse(recorded);
    const RIDDLER_WALLET = "0x1234567890abcdef1234567890abcdef12345678";
    const s = new Session(
      ctx(
        {
          toChainId: 10,
          fromToken: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          toToken: "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
        },
        { address: RIDDLER_WALLET },
      ),
    );
    const call = requestReceive(s, "1000000000");
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: { ok: true, quote: mapQuoteResponse(served) },
    });
    expect(s.intent.error).toBeNull();
    expect(s.intent.status).toBe("quoted");
    expect(s.intent.quote?.fromAmount).toBe("1003009028");
    expect(s.intent.quotedFromAmount).toBe("1003009028");
    expect(s.intent.quote?.toAmount).toBe("1000000000");
    expect(s.receipt.signing).toEqual({ kind: "ready", signatures: 2 });
    expect(walletCalls(s.send({ type: "SignRequested" }), "signTypedData")).toHaveLength(1);
  });
});
