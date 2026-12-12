import { expect, it } from "vitest";
import { apiCalls, ctx, erc3009Pull, only, quote, Session, walletCalls } from "./test/session.js";

it.each(["intent", "approval", "pull"] as const)(
  "does not advance a non-tail signing flow after authority is revoked during %s",
  (stage) => {
    const session = new Session(ctx({ quoteAuthorized: true }));
    session.quoteWith(quote({ pullAuthorization: erc3009Pull() }));
    const prompt = only(walletCalls(session.send({ type: "SignRequested" }), "signTypedData"));
    const signed = {
      type: "SignReplied" as const,
      flow: prompt.flow,
      purpose: "intent" as const,
      result: { ok: true as const, signature: "0x1" },
    };
    const approved = {
      type: "ApprovalReplied" as const,
      flow: prompt.flow,
      result: { ok: true as const, approved: true },
    };
    if (stage !== "intent")
      expect(walletCalls(session.send(signed), "ensureApproval")).toHaveLength(1);
    if (stage === "pull")
      expect(walletCalls(session.send(approved), "signTypedData")).toHaveLength(1);
    session.send({ type: "ContextChanged", ctx: ctx({ quoteAuthorized: false }) });
    // Restoring capability access cannot revive the superseded wallet ceremony.
    session.send({ type: "ContextChanged", ctx: ctx({ quoteAuthorized: true }) });
    const effects = session.send(
      stage === "intent"
        ? signed
        : stage === "approval"
          ? approved
          : {
              ...signed,
              purpose: "pull",
            },
    );
    expect(walletCalls(effects, "ensureApproval")).toEqual([]);
    expect(walletCalls(effects, "signTypedData")).toEqual([]);
    expect(apiCalls(effects, "execute")).toEqual([]);
    expect(session.model.sign).toBeNull();
    expect(session.intent.status).toBe("quoted");
  },
);
