import { describe, expect, it } from "vitest";
import type { PreparedCashout, VerifiedCashout } from "@xochi/signer";
import {
  buildCashoutPrepareBody,
  cashoutSubmitBody,
  cashoutUpdate,
  initialCashoutModel,
  newCashoutIdempotencyKey,
  cashoutErrorCode,
  parseCashoutRails,
  parseCashoutStatus,
  type CashoutModel,
  type CashoutMsg,
} from "./stealthCashout.js";

const ORDER = "0x" + "22".repeat(32);
const WALLET = "0x" + "ab".repeat(20);
const META = "0x02" + "11".repeat(32) + "03" + "22".repeat(32);
const KEY_A = "0x" + "a1".repeat(32);
const KEY_B = "0x" + "b2".repeat(32);
const KEY_C = "0x" + "c3".repeat(32);

const prepared = { order_id: ORDER, quote_id: "0x" + "11".repeat(32) } as PreparedCashout;
const verified = (approve: boolean) =>
  ({ approve: approve ? { userOpHash: "0x" + "01".repeat(32) } : null }) as VerifiedCashout;

const status = (s: string, extra: Record<string, unknown> = {}) =>
  parseCashoutStatus({
    order_id: ORDER,
    status: s,
    updated_at: "1796054100",
    cancel_available: false,
    approval_state: "not_required",
    execution_ready: true,
    ...extra,
  });

const run = (msgs: CashoutMsg[], from: CashoutModel = initialCashoutModel) =>
  msgs.reduce(cashoutUpdate, from);

const toReview = (approve = true) =>
  run([{ type: "prepare" }, { type: "prepared", prepared, verified: verified(approve) }]);

const signed = {
  executeSignature: "0xexec",
  permit2Signature: "0xpermit",
  approve: { user_op_hash: "0x" + "01".repeat(32), signature: "0xop" },
};

describe("buildCashoutPrepareBody", () => {
  it("sends exactly the contract fields, the stealth source and the user's own meta-address", () => {
    const body = buildCashoutPrepareBody(
      {
        originChainId: 8453,
        stealthAddress: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf",
        originToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        originAmount: 76000000n,
        rail: "revolut",
        currency: "USD",
        minRate: 98500000n,
        refundMetaAddress: META,
        payeeAccount: "@me",
      },
      { nonce: "0x" + "5e".repeat(32), expires_at: "1796054400", signature: "0xsig" },
    );
    expect(Object.keys(body).sort()).toEqual(
      [
        "currency",
        "min_rate",
        "origin_amount",
        "origin_chain_id",
        "origin_token",
        "payee_setup",
        "prepare_proof",
        "rail",
        "refund_meta_address",
        "stealth_address",
      ].sort(),
    );
    expect(body).toMatchObject({
      origin_chain_id: "8453",
      stealth_address: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf",
      origin_amount: "76000000",
      min_rate: "98500000",
      refund_meta_address: META,
      payee_setup: { account: "@me" },
    });
    expect(JSON.stringify(body)).not.toContain(WALLET.slice(2));
  });
});

describe("newCashoutIdempotencyKey", () => {
  it("is a lowercase bytes32", () => {
    expect(newCashoutIdempotencyKey()).toMatch(/^0x[0-9a-f]{64}$/);
    expect(newCashoutIdempotencyKey((b) => b.fill(0xab))).toBe("0x" + "ab".repeat(32));
  });
});

describe("parseCashoutStatus", () => {
  it("reads the accounting, receipts and token", () => {
    const view = parseCashoutStatus({
      order_id: ORDER,
      status: "awaiting_buyer",
      updated_at: 1796054100,
      cancel_available: true,
      approval_state: "confirmed",
      execution_ready: true,
      funded_usdc: "75000000",
      filled_usdc: "0",
      returned_usdc: "0",
      open_usdc: "75000000",
      refund_receipts: [
        { chain_id: "1", token: "0x" + "33".repeat(20), amount: "1000", transaction_hash: "0xaa" },
      ],
      cancel_challenge: { domain: {}, types: {}, primaryType: "CancelCashout", message: {} },
      status_token: "opaque",
    });
    expect(view).toMatchObject({
      status: "awaiting_buyer",
      terminal: false,
      fundedUsdc: 75000000n,
      openUsdc: 75000000n,
      refundReceipts: [{ chainId: 1, amount: 1000n }],
      statusToken: "opaque",
    });
    expect(view.cancelChallenge?.primaryType).toBe("CancelCashout");
  });

  it("drops a cancel challenge when cancel is unavailable", () => {
    const view = status("matched", {
      cancel_challenge: { domain: {}, types: {}, primaryType: "CancelCashout", message: {} },
    });
    expect(view.cancelChallenge).toBe(null);
    expect(view.fundedUsdc).toBe(null);
  });

  it("keeps an unmodelled status as unknown, never terminal", () => {
    expect(status("something_new")).toMatchObject({ status: "unknown", terminal: false });
  });

  it.each(["delivered", "returned", "partially_delivered", "cancelled", "expired"])(
    "%s is terminal",
    (s) => expect(status(s).terminal).toBe(true),
  );

  it("refuses a malformed reply", () => {
    expect(() => parseCashoutStatus({ status: "funding" })).toThrow();
    expect(() => status("funding", { funded_usdc: "-1" })).toThrow();
  });
});

describe("cashoutUpdate", () => {
  it("prepare -> review -> approve -> execute -> track -> closed", () => {
    let m = toReview();
    expect(m.phase).toBe("review");
    m = cashoutUpdate(m, { type: "confirm", keys: { approve: KEY_A, execute: KEY_B } });
    expect(m).toMatchObject({ phase: "approving", keys: { approve: KEY_A, execute: KEY_B } });
    expect(cashoutSubmitBody(m, signed)).toMatchObject({
      phase: "approve",
      idempotency_key: KEY_A,
    });
    m = cashoutUpdate(m, {
      type: "approved",
      reply: status("awaiting_approval", {
        status_token: "tok",
        approval_state: "pending",
        execution_ready: false,
      }),
    });
    // awaiting_approval spans both phases: only execution_ready opens execute.
    expect(m).toMatchObject({ phase: "approving", statusToken: "tok" });
    expect(cashoutSubmitBody(m, signed)).toMatchObject({ phase: "approve" });
    m = cashoutUpdate(m, {
      type: "status",
      reply: status("awaiting_approval", { approval_state: "confirmed", execution_ready: true }),
    });
    expect(m).toMatchObject({ phase: "executing", statusToken: "tok" });
    expect(cashoutSubmitBody(m, signed)).toMatchObject({
      phase: "execute",
      idempotency_key: KEY_B,
      permit2_signature: "0xpermit",
    });
    m = cashoutUpdate(m, { type: "executed", reply: status("funding") });
    expect(m).toMatchObject({ phase: "tracking", statusToken: "tok" });
    for (const s of ["listing_delayed", "awaiting_buyer", "matched"]) {
      m = cashoutUpdate(m, { type: "status", reply: status(s) });
      expect(m.phase).toBe("tracking");
    }
    m = cashoutUpdate(m, { type: "status", reply: status("delivered") });
    expect(m.phase).toBe("closed");
  });

  it("skips approve when the account is already approved", () => {
    const m = cashoutUpdate(toReview(false), {
      type: "confirm",
      keys: { approve: KEY_A, execute: KEY_B },
    });
    expect(m).toMatchObject({ phase: "executing", keys: { approve: null, execute: KEY_B } });
  });

  it("approval_pending keeps the phase and the key, so the retry is exact", () => {
    let m = cashoutUpdate(toReview(false), {
      type: "confirm",
      keys: { approve: KEY_A, execute: KEY_B },
    });
    const first = cashoutSubmitBody(m, signed);
    m = cashoutUpdate(m, { type: "server_error", code: "approval_pending" });
    expect(m).toMatchObject({ phase: "executing", error: "approval_pending" });
    expect(cashoutSubmitBody(m, signed)).toEqual(first);
  });

  it("refuses equal or malformed keys", () => {
    const review = toReview();
    expect(
      cashoutUpdate(review, { type: "confirm", keys: { approve: KEY_A, execute: KEY_A } }),
    ).toBe(review);
    expect(
      cashoutUpdate(review, {
        type: "confirm",
        keys: { approve: KEY_A, execute: KEY_A.toUpperCase() },
      }),
    ).toBe(review);
  });

  it("nothing is submitted before the review is confirmed", () => {
    expect(cashoutSubmitBody(toReview(), signed)).toBe(null);
  });

  it("a refusal stops before any signature and allows a fresh prepare", () => {
    let m = run([{ type: "prepare" }, { type: "refused", reason: "bad quote" }]);
    expect(m).toMatchObject({ phase: "refused", refusal: "bad quote", prepared: null });
    m = cashoutUpdate(m, { type: "prepare" });
    expect(m).toMatchObject({ phase: "preparing", refusal: null });
  });

  it("quote_expired fails the order; a fresh prepare starts over", () => {
    const m = cashoutUpdate(
      cashoutUpdate(toReview(), { type: "confirm", keys: { approve: KEY_A, execute: KEY_B } }),
      { type: "server_error", code: "quote_expired" },
    );
    expect(m).toMatchObject({ phase: "failed", error: "quote_expired" });
    expect(cashoutUpdate(m, { type: "prepare" }).phase).toBe("preparing");
  });

  it("cancel: only while available, one key, back to tracking or closed", () => {
    let m = run(
      [
        { type: "confirm", keys: { approve: KEY_A, execute: KEY_B } },
        { type: "approved", reply: status("awaiting_approval", { status_token: "tok" }) },
        { type: "executed", reply: status("awaiting_buyer") },
      ],
      toReview(),
    );
    expect(cashoutUpdate(m, { type: "cancel", key: KEY_C })).toBe(m);
    m = cashoutUpdate(m, {
      type: "status",
      reply: status("awaiting_buyer", { cancel_available: true }),
    });
    m = cashoutUpdate(m, { type: "cancel", key: KEY_C });
    expect(m).toMatchObject({ phase: "cancelling", keys: { cancel: KEY_C } });
    const failed = cashoutUpdate(m, { type: "server_error", code: "cancel_unavailable" });
    expect(failed).toMatchObject({ phase: "tracking", error: "cancel_unavailable" });
    m = cashoutUpdate(m, { type: "cancelled", reply: status("return_pending") });
    expect(m.phase).toBe("tracking");
    m = cashoutUpdate(m, { type: "status", reply: status("cancelled") });
    expect(m.phase).toBe("closed");
  });

  it("ignores a reply for another order", () => {
    const m = cashoutUpdate(
      run(
        [
          { type: "confirm", keys: { approve: KEY_A, execute: KEY_B } },
          { type: "approved", reply: status("awaiting_approval") },
        ],
        toReview(),
      ),
      {
        type: "executed",
        reply: parseCashoutStatus({
          order_id: "0x" + "23".repeat(32),
          status: "delivered",
          updated_at: "1",
          cancel_available: false,
          approval_state: "confirmed",
          execution_ready: true,
        }),
      },
    );
    expect(m).toMatchObject({ phase: "executing", error: "unknown_error" });
  });

  it("an unknown server code is unknown_error", () => {
    expect(cashoutUpdate(toReview(), { type: "server_error", code: "boom" }).error).toBe(
      "unknown_error",
    );
  });
});

describe("parseCashoutRails", () => {
  const rail = {
    rail: "revolut",
    currency: "USD",
    min_bucket_amount: "20000000",
    max_bucket_amount: "250000000",
    buckets: ["25000000", "50000000", "100000000"],
    indicative_rate: "98500000",
    observed_at: "1796054100",
  };

  it("reads bounds, buckets and the indicative rate", () => {
    expect(parseCashoutRails({ rails: [rail, { ...rail, indicative_rate: null }] })).toEqual([
      {
        rail: "revolut",
        currency: "USD",
        minBucketAmount: 20_000_000n,
        maxBucketAmount: 250_000_000n,
        buckets: [25_000_000n, 50_000_000n, 100_000_000n],
        indicativeRate: 98_500_000n,
        observedAt: 1796054100,
      },
      expect.objectContaining({ indicativeRate: null }),
    ]);
    expect(parseCashoutRails({ rails: [] })).toEqual([]);
  });

  it("drops a malformed corridor and throws on a malformed body", () => {
    expect(
      parseCashoutRails({
        rails: [
          { ...rail, buckets: ["50000000", "25000000"] },
          { ...rail, buckets: ["10000000"] },
          { ...rail, min_bucket_amount: "300000000" },
          { ...rail, currency: "usd" },
          { ...rail, min_bucket_amount: "0" },
        ],
      }),
    ).toEqual([]);
    expect(() => parseCashoutRails({})).toThrow();
  });
});

describe("approval gating", () => {
  const approving = () =>
    cashoutUpdate(toReview(), { type: "confirm", keys: { approve: KEY_A, execute: KEY_B } });

  it.each([
    ["failed", "approval_failed"],
    ["closed", "approval_failed"],
    ["expired", "quote_expired"],
  ])("a %s approval ends the order as %s, with no execute", (state, error) => {
    const m = cashoutUpdate(approving(), {
      type: "status",
      reply: status("awaiting_approval", { approval_state: state, execution_ready: false }),
    });
    expect(m).toMatchObject({ phase: "failed", error });
    expect(cashoutSubmitBody(m, signed)).toBe(null);
  });

  it("keeps waiting on pending, awaiting_signature and unknown states", () => {
    for (const state of ["pending", "awaiting_signature", "brand_new"]) {
      const m = cashoutUpdate(approving(), {
        type: "approved",
        reply: status("awaiting_approval", { approval_state: state, execution_ready: false }),
      });
      expect(m.phase).toBe("approving");
    }
  });

  it("approval_failed from execute is a definitive failure", () => {
    const m = cashoutUpdate(
      cashoutUpdate(toReview(false), { type: "confirm", keys: { approve: KEY_A, execute: KEY_B } }),
      { type: "server_error", code: "approval_failed" },
    );
    expect(m).toMatchObject({ phase: "failed", error: "approval_failed" });
  });

  it("requires execution_ready and approval_state on every status reply", () => {
    expect(() =>
      parseCashoutStatus({
        order_id: ORDER,
        status: "funding",
        updated_at: "1",
        cancel_available: false,
      }),
    ).toThrow();
    expect(status("funding", { approval_state: "nope" }).approvalState).toBe("unknown");
  });

  it("cashoutErrorCode reads the Worker's category without its prefix", () => {
    expect(cashoutErrorCode("Approval not seen yet", "cashout_approval_pending")).toBe(
      "approval_pending",
    );
    expect(cashoutErrorCode("Signature not accepted", "cashout_approval_failed")).toBe(
      "approval_failed",
    );
    expect(cashoutErrorCode("feature_disabled")).toBe("feature_disabled");
    expect(cashoutErrorCode("Cash out is not available", undefined, 500)).toBe("unknown_error");
    // A bare-code error wins over any category (the contract envelope).
    expect(cashoutErrorCode("approval_failed", "rate_limited")).toBe("approval_failed");
    // Transport failures are retryable, never a refusal.
    expect(cashoutErrorCode("Request timeout")).toBe("service_unavailable");
    expect(cashoutErrorCode("HTTP 502: Bad Gateway", undefined, 502)).toBe("service_unavailable");
  });
});

describe("review findings", () => {
  const tracking = () =>
    run(
      [
        { type: "confirm", keys: { approve: KEY_A, execute: KEY_B } },
        { type: "approved", reply: status("awaiting_approval", { status_token: "tok" }) },
        { type: "executed", reply: status("awaiting_buyer", { cancel_available: true }) },
      ],
      toReview(),
    );

  it("a retryable cancel error returns to tracking, so cancel can be tried again", () => {
    let m = cashoutUpdate(tracking(), { type: "cancel", key: KEY_C });
    m = cashoutUpdate(m, { type: "server_error", code: "rate_limit_exceeded" });
    expect(m).toMatchObject({ phase: "tracking", error: "rate_limit_exceeded" });
  });

  it("a second cancel takes the host's new key (a renewed challenge is new content)", () => {
    let m = cashoutUpdate(tracking(), { type: "cancel", key: KEY_C });
    m = cashoutUpdate(m, { type: "server_error", code: "service_unavailable" });
    const KEY_D = "0x" + "d4".repeat(32);
    m = cashoutUpdate(m, { type: "cancel", key: KEY_D });
    expect(m.keys.cancel).toBe(KEY_D);
  });

  it("give_up ends a stalled approve: tracking with a token, failed without", () => {
    const approving = cashoutUpdate(toReview(), {
      type: "confirm",
      keys: { approve: KEY_A, execute: KEY_B },
    });
    expect(cashoutUpdate(approving, { type: "give_up" })).toMatchObject({
      phase: "failed",
      error: "unknown_error",
    });
    const waiting = cashoutUpdate(approving, {
      type: "approved",
      reply: status("awaiting_approval", {
        status_token: "tok",
        approval_state: "pending",
        execution_ready: false,
      }),
    });
    expect(cashoutUpdate(waiting, { type: "give_up" }).phase).toBe("tracking");
  });

  it("a reply for another order while approving fails instead of waiting", () => {
    const approving = cashoutUpdate(toReview(), {
      type: "confirm",
      keys: { approve: KEY_A, execute: KEY_B },
    });
    const other = parseCashoutStatus({
      order_id: "0x" + "23".repeat(32),
      status: "awaiting_approval",
      updated_at: "1",
      cancel_available: false,
      approval_state: "pending",
      execution_ready: false,
    });
    expect(cashoutUpdate(approving, { type: "approved", reply: other })).toMatchObject({
      phase: "failed",
      error: "unknown_error",
    });
  });
});

describe("resume after reload", () => {
  it("resumes tracking from a persisted order id and status token", () => {
    let m = cashoutUpdate(initialCashoutModel, {
      type: "resume",
      orderId: ORDER,
      statusToken: "tok",
    });
    expect(m).toMatchObject({
      phase: "tracking",
      orderId: ORDER,
      statusToken: "tok",
      verified: null,
    });
    m = cashoutUpdate(m, { type: "status", reply: status("awaiting_buyer") });
    expect(m.status?.status).toBe("awaiting_buyer");
    m = cashoutUpdate(m, { type: "status", reply: status("delivered") });
    expect(m.phase).toBe("closed");
  });

  it("refuses a malformed record and any resume outside idle", () => {
    expect(
      cashoutUpdate(initialCashoutModel, { type: "resume", orderId: "0x12", statusToken: "tok" })
        .phase,
    ).toBe("idle");
    expect(
      cashoutUpdate(initialCashoutModel, { type: "resume", orderId: ORDER, statusToken: "" }).phase,
    ).toBe("idle");
    const review = toReview();
    expect(cashoutUpdate(review, { type: "resume", orderId: ORDER, statusToken: "tok" })).toBe(
      review,
    );
  });

  it("a resumed order ignores replies for another order", () => {
    const m = cashoutUpdate(initialCashoutModel, {
      type: "resume",
      orderId: ORDER,
      statusToken: "tok",
    });
    const other = parseCashoutStatus({
      order_id: "0x" + "23".repeat(32),
      status: "delivered",
      updated_at: "1",
      cancel_available: false,
      approval_state: "confirmed",
      execution_ready: true,
    });
    expect(cashoutUpdate(m, { type: "status", reply: other })).toMatchObject({
      phase: "tracking",
      error: "unknown_error",
    });
  });
});
