import { afterEach, expect, it, vi } from "vitest";
import {
  CONFIG,
  SOLVER,
  apiCalls,
  ctx,
  firmLongTailQuote,
  intentTypedData,
  only,
  Session,
  walletCalls,
} from "./test/session.js";
import { SIMPLE_ACCOUNT_FACTORY } from "../shared/stealth.js";
import { findTokenBySymbol } from "../shared/tokens.js";

// The shipped allowlist pins no seller on Base (8453), so these tests pin the
// sellers their host config names. A host's own `longTailSellers` can only narrow the allowlist.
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

interface Payout {
  context: Parameters<typeof ctx>[0];
  served: Parameters<typeof firmLongTailQuote>[1];
}

/** The same sale paid as WETH on Ethereum, to a public or a Stealth address. */
const wethOnEthereum =
  (settlementPreference: "public" | "stealth") =>
  (expiry: number): Payout => {
    const route = {
      toChainId: 1,
      toToken: findTokenBySymbol(1, "WETH")!.address,
      settlementPreference,
    } as const;
    const stealth = settlementPreference === "stealth";
    return {
      context: {
        ...route,
        ...(stealth && {
          stealthMetaAddress: {
            spendingPubKey: `0x02${"11".repeat(32)}`,
            viewingPubKey: `0x03${"22".repeat(32)}`,
            chainId: 1,
          },
        }),
      },
      served: {
        eip712Data: intentTypedData({
          ...route,
          intentId: "xi_1",
          quoteId: "xq_1",
          deadline: expiry,
        }),
        ...(stealth && { claimInfo: { factoryAddress: SIMPLE_ACCOUNT_FACTORY, salt: 0 } }),
      },
    };
  };

function setup(stepwise = false, payout?: (expiry: number) => Payout) {
  const start = Math.floor(Date.now() / 1000);
  const expiry = start + 60;
  const pullDeadline = expiry + 60;
  const clock = vi.spyOn(Date, "now").mockReturnValue(start * 1000);
  const { context, served } = payout?.(expiry) ?? {};
  const order = firmLongTailQuote({ expiry, pullDeadline }, served);
  const session = new Session(
    ctx(
      {
        expandedRoute: {
          quote: "firm",
          execute: true,
          longTail: true,
          newCorridor: true,
          fromAssetId: ctx().fromToken,
          toAssetId: context?.toToken ?? ctx().toToken,
        },
        ...context,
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
  // The seller window reads the machine's stamped clock; the wall clock moves too.
  const elapse = () => {
    clock.mockReturnValue((pullDeadline + 1) * 1000);
    session.now = (pullDeadline + 1) * 1000;
  };
  return { session, elapse };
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

it.each(["public", "stealth"] as const)(
  "signs and executes a sale paid in WETH on Ethereum, %s",
  (settlement) => {
    const { session } = setup(false, wethOnEthereum(settlement));
    const intent = only(walletCalls(session.send({ type: "SignRequested" }), "signTypedData"));
    expect(intent.typedData.message).toMatchObject({
      toChainId: 1,
      settlementPreference: settlement,
    });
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
    expect(pull.typedData.message).toMatchObject({ spender: SOLVER });
    const executed = session.send({
      type: "SignReplied",
      flow: pull.flow,
      purpose: "pull",
      result: { ok: true, signature: "0x2" },
    });
    expect(only(apiCalls(executed, "execute")).request).toMatchObject({
      signature: "0x1",
      pullSignature: "0x2",
    });
  },
);
