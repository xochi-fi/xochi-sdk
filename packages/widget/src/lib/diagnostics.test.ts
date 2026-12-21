import { describe, expect, it, vi } from "vitest";
import {
  CLAIM_ERROR_CATEGORIES,
  INTENT_STATUSES,
  SUPPORTED_CHAIN_IDS,
  TRON_CHAIN_ID,
  RampAvailabilitySchema,
  classifyFailure,
  type Model,
  type MsgBody,
} from "@xochi/client";
import {
  DIAG_CHAIN_IDS,
  DIAG_CODES,
  toDiagFailureEvent,
  type XochiWidgetEvent,
} from "@xochi/widget-lib";
import {
  createSwapQuoteDiagnostics,
  diagCode,
  diagEvent,
  reportDiag,
  swapDiagReport,
  type DiagReport,
} from "./diagnostics.js";
import { sendDiagReport } from "../pages/send/useAddressSend.js";

const ADDRESS = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";

// swapDiagReport reads `sign`, `ctx.fromChainId` and `intent.{status,error,refusal}`.
const model = (
  status: string,
  opts: {
    error?: unknown;
    refusal?: unknown;
    signing?: "intent" | "execute";
    chain?: number;
    noWallet?: boolean;
  } = {},
): Model =>
  ({
    sign: opts.signing ? { id: "flow1", stage: opts.signing } : null,
    ctx: {
      fromChainId: opts.chain ?? 8453,
      wallet: { address: opts.noWallet ? null : "0xabc" },
    },
    intent: {
      status,
      intentId: "xi_secret_intent_id",
      error: opts.error ?? null,
      refusal: opts.refusal ?? null,
    },
  }) as unknown as Model;
const body = (type: string) => ({ type }) as unknown as MsgBody;

/** A bridge that refuses exactly what widget-lib's frame would refuse. */
function strictBridge() {
  const sent: XochiWidgetEvent[] = [];
  return {
    sent,
    emit(event: XochiWidgetEvent) {
      const wire = toDiagFailureEvent(event);
      if (wire === null) throw new TypeError("refused");
      sent.push(wire);
    },
  };
}

/** Nothing on the wire but vocabulary words, a supported chain id and a range index. */
function expectNoForbiddenFields(event: XochiWidgetEvent): void {
  expect(
    Object.keys(event).every((k) =>
      ["name", "kind", "flow", "stage", "code", "chainId", "amountBucket"].includes(k),
    ),
  ).toBe(true);
  const text = JSON.stringify(event);
  expect(text).not.toMatch(/0x[0-9a-f]/i);
  expect(text).not.toMatch(/tr_|ramp_|xi_/);
  expect(text).not.toMatch(/\s/);
}

describe("swap quote attempt diagnostics", () => {
  it("reports a walletless preview, deduplicates continuations and counts an explicit retry", () => {
    const report = createSwapQuoteDiagnostics();
    const base = model("quoting", { noWallet: true });
    const ctx: Model["ctx"] = { ...base.ctx, toChainId: 42161 };
    const flight = {
      id: "q1",
      stage: "api",
      preview: true,
      silent: false,
      allocate: null,
    } as Model["flights"][number];
    const quoting = { ...base, ctx, amount: "123456789", flights: [flight] };
    const declined = {
      ...quoting,
      flights: [],
      intent: {
        ...base.intent,
        status: "failed" as const,
        error: "Insufficient liquidity: $263.18",
      },
    };
    const reply = {
      type: "QuoteReplied",
      flight: "q1",
      result: { ok: true, quote: { errorCategory: "no_liquidity" } },
    } as MsgBody;
    const event = diagEvent(report(quoting, declined, reply)!);
    expect(event).toEqual({
      name: "diag:failure",
      kind: "failure",
      flow: "swap",
      stage: "quote",
      code: "no_liquidity",
      chainId: 8453,
    });
    expectNoForbiddenFields(event);

    const connected = {
      ...quoting,
      ctx: { ...ctx, wallet: { ...ctx.wallet, address: ADDRESS } },
      flights: [{ ...flight, id: "q2", preview: false }],
    };
    const connectedReply = { ...reply, flight: "q2" } as MsgBody;
    expect(report(connected, { ...declined, ctx: connected.ctx }, connectedReply)).toBeNull();
    expect(report(declined, connected, { type: "RefreshRequested" })).toBeNull();
    expect(report(connected, declined, reply)).toBeNull();
    expect(report(connected, connected, connectedReply)).toBeNull();
    expect(report(connected, declined, connectedReply)).toMatchObject({ code: "no_liquidity" });
    expect(report(connected, declined, connectedReply)).toBeNull();
  });
});

describe("swap failure reports", () => {
  it("report a quote decline by its failure kind, chain and USD range", () => {
    const report = swapDiagReport(
      model("quoting"),
      model("quoted", {
        error: { message: "No liquidity on Base for 1234.5 USDC", errorCategory: "no_liquidity" },
      }),
      body("QuoteReplied"),
      1234.5,
    );
    expect(report).toEqual({
      flow: "swap",
      stage: "quote",
      code: "no_liquidity",
      chainId: 8453,
      usd: 1234.5,
    });
    const event = diagEvent(report!);
    expect(event).toEqual({
      name: "diag:failure",
      kind: "failure",
      flow: "swap",
      stage: "quote",
      code: "no_liquidity",
      chainId: 8453,
      amountBucket: 3,
    });
    expectNoForbiddenFields(event);
  });

  it("omit the range without a live price", () => {
    const report = swapDiagReport(
      model("quoting"),
      model("quoted", { error: "Quote expired" }),
      body("Tick"),
      null,
    );
    expect(diagEvent(report!)).not.toHaveProperty("amountBucket");
  });

  it("name the stage the failing step was in", () => {
    const rejected = swapDiagReport(
      model("signing", { signing: "intent" }),
      model("quoted", { error: "Signature rejected" }),
      body("SignReplied"),
      null,
    );
    expect(rejected).toMatchObject({
      stage: "sign",
      code: classifyFailure("Signature rejected").kind,
    });
    expect(
      swapDiagReport(
        model("executing", { signing: "execute" }),
        model("failed", { error: { message: "x", code: 503 } }),
        body("ExecuteReplied"),
        null,
      ),
    ).toMatchObject({ flow: "swap", stage: "execute", code: "busy" });
    expect(
      swapDiagReport(model("settling"), model("refunded"), body("StatusReplied"), 50),
    ).toMatchObject({ flow: "swap", stage: "settle", code: "refunded" });
    expect(
      swapDiagReport(
        model("awaiting_deposit", { chain: TRON_CHAIN_ID }),
        model("expired", { chain: TRON_CHAIN_ID }),
        body("Tick"),
        null,
      ),
    ).toMatchObject({ flow: "deposit", stage: "route", code: "expired", chainId: TRON_CHAIN_ID });
  });

  it("report a sign refusal by its kind", () => {
    expect(
      swapDiagReport(
        model("quoted"),
        model("quoted", { refusal: { kind: "wrong_chain", chainId: 1 } }),
        body("SignRequested"),
        null,
      ),
    ).toMatchObject({ stage: "sign", code: "wrong_chain" });
  });

  it("report once per failure: a step that keeps the same error reports nothing", () => {
    const error = { message: "busy", code: 503 };
    const failed = model("quoted", { error });
    expect(swapDiagReport(failed, model("quoted", { error }), body("Tick"), null)).toBeNull();
    expect(
      swapDiagReport(model("quoting"), model("quoted"), body("QuoteReplied"), null),
    ).toBeNull();
    expect(
      swapDiagReport(model("settling"), model("completed"), body("StatusReplied"), 5),
    ).toBeNull();
  });

  it("never carries message text, even unrecognized prose with an address in it", () => {
    const bridge = strictBridge();
    const report = swapDiagReport(
      model("quoting"),
      model("quoted", { error: `Solver says ${ADDRESS} is blocked` }),
      body("QuoteReplied"),
      9,
    );
    reportDiag(report!, bridge);
    expect(bridge.sent).toHaveLength(1);
    expect(DIAG_CODES).toContain(bridge.sent[0].name === "diag:failure" && bridge.sent[0].code);
    expectNoForbiddenFields(bridge.sent[0]);
  });
});

describe("swap report dedupe", () => {
  it("treats equal error content as the same failure, string or structured", () => {
    const before = model("quoted", { error: { message: "busy", code: 503 } });
    const after = model("quoted", { error: { message: "busy", code: 503 } });
    expect(swapDiagReport(before, after, body("Tick"), null)).toBeNull();
    expect(
      swapDiagReport(
        model("quoted", { error: "x" }),
        model("quoted", { error: "x" }),
        body("Tick"),
        null,
      ),
    ).toBeNull();
  });

  it("does not report a quote-stage prompt while no wallet is connected", () => {
    expect(
      swapDiagReport(
        model("idle", { noWallet: true }),
        model("idle", { error: "Connect a wallet to quote this route", noWallet: true }),
        body("QuoteRequested"),
        null,
      ),
    ).toBeNull();
  });

  it("names each sign refusal by its own kind", () => {
    for (const kind of ["approval_required", "payout_mismatch", "pull_unpinned"])
      expect(
        swapDiagReport(
          model("quoted"),
          model("quoted", { refusal: { kind } }),
          body("SignRequested"),
          null,
        ),
      ).toMatchObject({ code: kind });
  });
});

describe("reportDiag", () => {
  it("drops a chain off the allowlist and keeps the report", () => {
    const bridge = strictBridge();
    reportDiag({ flow: "swap", stage: "quote", code: "busy", chainId: 31337, usd: 5 }, bridge);
    expect(bridge.sent).toEqual([
      {
        name: "diag:failure",
        kind: "failure",
        flow: "swap",
        stage: "quote",
        code: "busy",
        amountBucket: 0,
      },
    ]);
  });

  it("sends a range only for swap and deposit reports", () => {
    expect(
      diagEvent({ flow: "buy", stage: "pay", code: "provider_declined", usd: 99 } as DiagReport),
    ).not.toHaveProperty("amountBucket");
  });

  it("never throws into the failing flow", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bridge = {
      emit: () => {
        throw new TypeError("refused");
      },
    };
    expect(() =>
      reportDiag({ flow: "send", stage: "confirm", code: "reverted" }, bridge),
    ).not.toThrow();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("maps codes off the vocabulary to other", () => {
    expect(diagCode("no_liquidity")).toBe("no_liquidity");
    expect(diagCode("Some provider text")).toBe("other");
    expect(diagCode(undefined)).toBe("other");
    expect(diagCode("constructor")).toBe("other");
  });
});

describe("vocabulary parity with @xochi/client", () => {
  it("allows exactly the supported chains and Tron", () => {
    expect([...DIAG_CHAIN_IDS].sort((a, b) => a - b)).toEqual(
      [...SUPPORTED_CHAIN_IDS, TRON_CHAIN_ID].sort((a, b) => a - b),
    );
  });

  it("has a code for every failure kind the classifier can return", () => {
    const samples: [string | { message: string; code?: number }, string?][] = [
      ["x", "no_liquidity"],
      ["x", "auth"],
      ["x", "conversion_unavailable"],
      ["x", "settlement_type_unavailable"],
      ["x", "invalid_request"],
      ["x", "amount_too_large"],
      ["x", "amount_too_small"],
      ["x", "route_unsupported"],
      ["x", "gas_floor_unpriced"],
      ["x", "something_new"],
      [{ message: "x", code: 401 }],
      [{ message: "x", code: 429 }],
      [{ message: "x", code: 418 }],
      [{ message: "x", code: 503 }],
      ["Signature rejected"],
      ["Quote expired"],
      ["insufficient funds for gas"],
      ["Failed to fetch"],
    ];
    for (const [error, category] of samples) {
      expect(DIAG_CODES).toContain(classifyFailure(error, category).kind);
    }
  });

  it("has a code for every Worker claim refusal (claim_pending is not one)", () => {
    for (const category of CLAIM_ERROR_CATEGORIES.options.filter((c) => c !== "claim_pending"))
      expect(DIAG_CODES).toContain(category);
  });

  it("has a code for every ramp availability state and terminal intent status", () => {
    const states = RampAvailabilitySchema.options.map((o) => o.shape.state.value);
    for (const state of states.filter((s) => s !== "available"))
      expect(DIAG_CODES).toContain(state);
    for (const status of INTENT_STATUSES.filter((s) => s === "refunded" || s === "expired"))
      expect(DIAG_CODES).toContain(status);
  });
});

describe("send reports", () => {
  const order = { chainId: 8453 } as never;
  it("reports the failure states a send shows, and nothing for a healthy one", () => {
    expect(sendDiagReport({ step: "edit" })).toBeNull();
    expect(sendDiagReport({ step: "sent", order, hash: "0x1", outcome: "confirmed" })).toBeNull();
    expect(sendDiagReport({ step: "sent", order, hash: "0x1", outcome: "reverted" })).toEqual({
      flow: "send",
      stage: "confirm",
      code: "reverted",
      chainId: 8453,
    });
    expect(sendDiagReport({ step: "blocked" })).toMatchObject({ kind: "stuck", code: "other" });
    expect(
      sendDiagReport({
        step: "review",
        order,
        notice: "You declined in your wallet. Nothing was sent.",
      }),
    ).toMatchObject({ stage: "approve", code: "wallet_rejected" });
    expect(
      sendDiagReport({ step: "review", order, notice: "You declined the network switch." }),
    ).toMatchObject({ stage: "switch", code: "wallet_rejected" });
  });
});

describe("on-chain-visible codes", () => {
  it("drop the chain and the range at the emit", () => {
    const bridge = strictBridge();
    for (const report of [
      { flow: "send", stage: "confirm", code: "reverted", chainId: 8453 },
      { flow: "swap", stage: "settle", code: "refunded", chainId: 1, usd: 5_000 },
      { flow: "swap", stage: "execute", code: "in_doubt", chainId: 8453, usd: 50 },
      { flow: "deposit", stage: "route", code: "may_have_moved", chainId: TRON_CHAIN_ID, usd: 9 },
    ] as DiagReport[])
      reportDiag(report, bridge);
    expect(bridge.sent).toHaveLength(4);
    for (const event of bridge.sent) {
      expect(event).not.toHaveProperty("chainId");
      expect(event).not.toHaveProperty("amountBucket");
    }
  });

  it("keep both on a code that is not public on-chain", () => {
    expect(
      diagEvent({ flow: "swap", stage: "quote", code: "no_liquidity", chainId: 8453, usd: 50 }),
    ).toMatchObject({ chainId: 8453, amountBucket: 1 });
  });
});
