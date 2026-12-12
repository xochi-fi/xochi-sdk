import { PERMIT2_ADDRESS, PERMIT2_TYPES } from "@xochi/signer";
import { afterEach, expect, it, vi } from "vitest";
import {
  AMOUNT,
  CONFIG,
  SOLVER,
  TO_AMOUNT,
  apiCalls,
  ctx,
  intentTypedData,
  only,
  quote,
  Session,
  walletCalls,
} from "./test/session.js";

// The shipped allowlist is empty, so these tests pin the sellers their host
// config names. A host's own `longTailSellers` can only narrow the allowlist.
vi.mock("../shared/longTailSellers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/longTailSellers.js")>();
  return {
    ...actual,
    TRUSTED_LONG_TAIL_SELLERS: {
      riddler: {
        "https://riddler.axol.io": {
          8453: [
            {
              seller: "0x0000000000000000000000000000000000005011",
              valid_from: 0,
              valid_until: Number.MAX_SAFE_INTEGER,
            },
            {
              seller: "0x9999999999999999999999999999999999999999",
              valid_from: 0,
              valid_until: Number.MAX_SAFE_INTEGER,
            },
          ],
        },
      },
    },
  };
});

afterEach(() => vi.restoreAllMocks());

function setup(stepwise = false) {
  const start = Math.floor(Date.now() / 1000);
  const expiry = start + 60;
  const pullDeadline = expiry + 60;
  const clock = vi.spyOn(Date, "now").mockReturnValue(start * 1000);
  const order = quote({
    quoteKind: "firm",
    delivery: "exact",
    guaranteedToAmount: TO_AMOUNT,
    expectedToAmount: TO_AMOUNT,
    expiry: new Date(expiry * 1000).toISOString(),
    eip712Data: intentTypedData({ quoteId: "xq_1", deadline: expiry }),
    pullAuthorization: {
      domain: { name: "Permit2", chainId: 8453, verifyingContract: PERMIT2_ADDRESS },
      types: PERMIT2_TYPES,
      primaryType: "PermitWitnessTransferFrom",
      message: {
        permitted: { token: ctx().fromToken, amount: AMOUNT },
        spender: SOLVER,
        deadline: pullDeadline,
        nonce: "1",
        witness: { orderId: `0x${"11".repeat(32)}` },
      },
    },
  });
  const session = new Session(
    ctx(
      {
        expandedRoute: {
          quote: "firm",
          execute: true,
          longTail: true,
          newCorridor: true,
          fromAssetId: ctx().fromToken,
          toAssetId: ctx().toToken,
        },
      },
      { stepwise },
    ),
    {
      ...CONFIG,
      longTailDeployment: "https://riddler.axol.io",
      longTailSellers: {
        8453: [
          { seller: SOLVER, valid_from: start - 60, valid_until: pullDeadline },
          {
            seller: "0x9999999999999999999999999999999999999999",
            valid_from: start,
            valid_until: pullDeadline + 30,
          },
        ],
      },
    },
    start * 1000,
  );
  session.quoteWith(order);
  expect(session.intent.status).toBe("quoted");
  return { session, elapse: () => clock.mockReturnValue((pullDeadline + 1) * 1000) };
}

it("rechecks the seller before the intent wallet prompt", () => {
  const { session, elapse } = setup();
  elapse();
  expect(walletCalls(session.send({ type: "SignRequested" }), "signTypedData")).toEqual([]);
});

it.each([false, true])("rechecks seller validity after approval with stepwise=%s", (stepwise) => {
  const { session, elapse } = setup(stepwise);
  const intent = only(walletCalls(session.send({ type: "SignRequested" }), "signTypedData"));
  const reply = session.send({
    type: "SignReplied",
    flow: intent.flow,
    purpose: "intent",
    result: { ok: true, signature: "0x1" },
  });
  const approval = only(
    walletCalls(stepwise ? session.send({ type: "PullSignRequested" }) : reply, "ensureApproval"),
  );
  elapse();
  const after = session.send({
    type: "ApprovalReplied",
    flow: approval.flow,
    result: { ok: true, approved: true },
  });
  expect(walletCalls(after, "signTypedData")).toEqual([]);
  expect(apiCalls(after, "execute")).toEqual([]);
});

it("drops a pull signature that returns after the seller window", () => {
  const { session, elapse } = setup();
  const intent = only(walletCalls(session.send({ type: "SignRequested" }), "signTypedData"));
  const approval = only(
    walletCalls(
      session.send({
        type: "SignReplied",
        flow: intent.flow,
        purpose: "intent",
        result: { ok: true, signature: "0x1" },
      }),
      "ensureApproval",
    ),
  );
  const pull = only(
    walletCalls(
      session.send({
        type: "ApprovalReplied",
        flow: approval.flow,
        result: { ok: true, approved: true },
      }),
      "signTypedData",
    ),
  );
  elapse();
  expect(
    apiCalls(
      session.send({
        type: "SignReplied",
        flow: pull.flow,
        purpose: "pull",
        result: { ok: true, signature: "0x2" },
      }),
      "execute",
    ),
  ).toEqual([]);
});
