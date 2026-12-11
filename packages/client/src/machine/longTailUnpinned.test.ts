/**
 * The shipped long-tail seller allowlist is empty: a host's own seller pins
 * cannot make a firm long-tail quote signable on their own.
 */
import { PERMIT2_ADDRESS, PERMIT2_TYPES } from "@xochi/signer";
import { afterEach, expect, it, vi } from "vitest";
import {
  AMOUNT,
  CONFIG,
  SOLVER,
  TO_AMOUNT,
  ctx,
  intentTypedData,
  quote,
  Session,
} from "./test/session.js";

afterEach(() => vi.restoreAllMocks());

it("refuses a firm long-tail quote whose seller only the host pins", () => {
  const start = Math.floor(Date.now() / 1000);
  const expiry = start + 60;
  const pullDeadline = expiry + 60;
  vi.spyOn(Date, "now").mockReturnValue(start * 1000);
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
    ctx({
      expandedRoute: {
        quote: "firm",
        execute: true,
        longTail: true,
        newCorridor: true,
        fromAssetId: ctx().fromToken,
        toAssetId: ctx().toToken,
      },
    }),
    {
      ...CONFIG,
      longTailSellers: {
        8453: [{ seller: SOLVER, valid_from: start - 60, valid_until: pullDeadline }],
      },
    },
    start * 1000,
  );
  session.quoteWith(order);
  expect(session.intent.status).not.toBe("quoted");
});
