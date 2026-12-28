/**
 * SPEC 0.19 §2.3 firm long-tail terms, at quote ingest (`checkSignableQuote`)
 * and before every wallet prompt (`longTailSellerAuthorized`): the 0.18 checks,
 * the proceeds-token allowlist and the `atomic_sale` orderId recompute. Each
 * refusal names its spec reason in the logged refusal.
 */
import { computeAtomicSaleOrderId, pullNonceKey } from "@xochi/signer";
import { afterEach, expect, it, vi } from "vitest";
import type { QuoteResponse } from "./wire.js";
import {
  CONFIG,
  MIN_SALE_PROCEEDS,
  SOLVER,
  TO_AMOUNT,
  WALLET,
  apiCalls,
  ctx,
  firmLongTailQuote,
  only,
  quote as plainQuote,
  Session,
  walletCalls,
} from "./test/session.js";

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
          ],
        },
      },
    },
  };
});

afterEach(() => vi.restoreAllMocks());

const JUNK = "0x00000000000000000000000000000000DeaDBeef";
/** Base DAI: allowlisted, but not the destination's symbol (WETH). */
const DAI_BASE = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";
const ZERO = "0x0000000000000000000000000000000000000000";

function clock() {
  const start = Math.floor(Date.now() / 1000);
  vi.spyOn(Date, "now").mockReturnValue(start * 1000);
  return { start, expiry: start + 60, pullDeadline: start + 120 };
}

function session(
  config: Partial<typeof CONFIG> = {},
  stepwise = false,
  settlementPreference: "public" | "shielded" = "public",
) {
  const { start, pullDeadline } = clock();
  return new Session(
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
        settlementPreference,
      },
      { stepwise },
    ),
    {
      ...CONFIG,
      longTailDeployment: "https://riddler.axol.io",
      longTailSellers: {
        8453: [{ seller: SOLVER, valid_from: start - 60, valid_until: pullDeadline + 600 }],
      },
      ...config,
    },
    start * 1000,
  );
}

/** The held trade, as if its Shielded quote had been accepted. */
function shield(s: Session) {
  const { ctx: held, quotedTrade } = s.model;
  s.model = {
    ...s.model,
    ctx: { ...held, settlementPreference: "shielded" },
    quotedTrade: quotedTrade!.replace('"public"', '"shielded"'),
  };
}

function served(
  patch: (q: QuoteResponse & Record<string, any>) => void = () => {},
  opts: { pullDeadline?: number; nonce?: string } = {},
) {
  const { expiry, pullDeadline } = clock();
  const q = firmLongTailQuote({
    expiry,
    pullDeadline: opts.pullDeadline ?? pullDeadline,
    ...(opts.nonce ? { nonce: opts.nonce } : {}),
  }) as QuoteResponse & Record<string, any>;
  patch(q);
  return q;
}

const witness = (q: any, over: Record<string, unknown>) => {
  q.pullAuthorization.message.witness.orderId = computeAtomicSaleOrderId({
    chainId: 8453,
    seller: SOLVER,
    intentId: "xi_1",
    tokenOut: MIN_SALE_PROCEEDS.asset_id,
    minOut: MIN_SALE_PROCEEDS.amount,
    recipient: ZERO,
    payout: 0,
    ...over,
  });
};

it("quotes a firm atomic_sale whose orderId recomputes", () => {
  const s = session();
  s.quoteWith(served());
  expect(s.intent.status).toBe("quoted");
});

it("holds the verified terms on the intent for the confirm surface", () => {
  const { pullDeadline } = clock();
  const s = session();
  s.quoteWith(served());
  expect(s.intent.longTailTerms).toMatchObject({
    seller: SOLVER,
    executionOrder: "atomic_sale",
    minSaleProceeds: MIN_SALE_PROCEEDS,
    proceedsFloor: {
      symbol: "WETH",
      payout: TO_AMOUNT,
      payoutDecimals: 18,
      minOutInPayoutUnits: MIN_SALE_PROCEEDS.amount,
    },
    pull: { deadline: pullDeadline },
    atomicSale: { recipient: ZERO, payout: "0" },
  });
});

it("holds no long-tail terms on any other quote", () => {
  const s = new Session();
  s.quoteWith(plainQuote());
  expect(s.intent.status).toBe("quoted");
  expect(s.intent.longTailTerms).toBeNull();
});

it.each<[string, (q: any) => void, string]>([
  ["execution order missing", (q) => delete q.executionOrder, "execution_order_unknown"],
  [
    "execution order unknown",
    (q) => (q.executionOrder = "pull_then_sell"),
    "execution_order_unknown",
  ],
  ["payment method not permit2", (q) => (q.paymentMethod = "pimlico"), "payment_method_mismatch"],
  ["min_sale_proceeds missing", (q) => delete q.minSaleProceeds, "min_proceeds_invalid"],
  [
    "min_sale_proceeds zero",
    (q) => (q.minSaleProceeds = { ...MIN_SALE_PROCEEDS, amount: "0" }),
    "min_proceeds_invalid",
  ],
  [
    "min_sale_proceeds on another chain",
    (q) => (q.minSaleProceeds = { ...MIN_SALE_PROCEEDS, chain_id: 42161 }),
    "min_proceeds_invalid",
  ],
  [
    "junk proceeds token whose orderId recomputes",
    (q) => {
      q.minSaleProceeds = { ...MIN_SALE_PROCEEDS, asset_id: JUNK, amount: "10".repeat(20) };
      witness(q, { tokenOut: JUNK, minOut: "10".repeat(20) });
    },
    "proceeds_token_unlisted",
  ],
  [
    "minOut not the hashed one",
    (q) => (q.minSaleProceeds = { ...MIN_SALE_PROCEEDS, amount: "600000000000001" }),
    "order_id_mismatch",
  ],
  [
    "a payout leg on a cross-chain order",
    (q) => witness(q, { recipient: WALLET, payout: q.eip712Data.message.toAmount }),
    "order_id_mismatch",
  ],
  [
    "opaque witness",
    (q) => (q.pullAuthorization.message.witness.orderId = `0x${"11".repeat(32)}`),
    "order_id_mismatch",
  ],
  [
    "proceeds token is the token sold",
    (q) => {
      q.minSaleProceeds = { ...MIN_SALE_PROCEEDS, asset_id: ctx().fromToken, decimals: 6 };
      witness(q, { tokenOut: ctx().fromToken });
    },
    "atomic_sale_terms_invalid",
  ],
  [
    "served intent id differs from the signed one",
    (q) => (q.intentId = "xi_2"),
    "atomic_sale_terms_invalid",
  ],
  [
    "proceeds token of another symbol than the destination's",
    (q) => {
      q.minSaleProceeds = { ...MIN_SALE_PROCEEDS, asset_id: DAI_BASE };
      witness(q, { tokenOut: DAI_BASE });
    },
    "proceeds_symbol_mismatch",
  ],
  [
    "payout above the proceeds floor",
    (q) => {
      const g = "600000000000001";
      q.eip712Data.message.toAmount = q.toAmount = q.guaranteedToAmount = g;
      q.expectedToAmount = g;
    },
    "proceeds_below_payout",
  ],
  [
    "solver_fronted, whose orderId names another token under an inflated minimum",
    (q) => {
      q.executionOrder = "solver_fronted";
      q.minSaleProceeds = { ...MIN_SALE_PROCEEDS, amount: "999000000000000000000" };
      witness(q, { tokenOut: JUNK, minOut: "1" });
    },
    "execution_order_refused",
  ],
])("refuses at ingest: %s (%s)", (_label, patch, reason) => {
  const s = session();
  const fx = s.quoteWith(served(patch));
  expect(s.intent.status).not.toBe("quoted");
  expect(JSON.stringify(fx)).toContain(`${reason}:`);
});

it("refuses a pull deadline past the default 600 s cap, and past a host's tighter cap", () => {
  const { expiry } = clock();
  const far = session();
  expect(
    JSON.stringify(far.quoteWith(served(undefined, { pullDeadline: expiry + 601 }))),
  ).toContain("pull_deadline_too_far:");
  const tight = session({ longTailPullDeadlineBufferCapSeconds: 59 });
  expect(JSON.stringify(tight.quoteWith(served()))).toContain("pull_deadline_too_far:");
  const atCap = session({ longTailPullDeadlineBufferCapSeconds: 60 });
  atCap.quoteWith(served());
  expect(atCap.intent.status).toBe("quoted");
});

it("a host can narrow the proceeds tokens, never widen them", () => {
  const narrowed = session({ longTailProceedsTokens: { 8453: [] } });
  expect(JSON.stringify(narrowed.quoteWith(served()))).toContain("proceeds_token_unlisted:");
  const widened = session({ longTailProceedsTokens: { 8453: [MIN_SALE_PROCEEDS.asset_id, JUNK] } });
  const junk = served((q: any) => {
    q.minSaleProceeds = { ...MIN_SALE_PROCEEDS, asset_id: JUNK };
    witness(q, { tokenOut: JUNK });
  });
  expect(JSON.stringify(widened.quoteWith(junk))).toContain("proceeds_token_unlisted:");
});

it("records the signed pull and refuses a later quote reusing its nonce", () => {
  const s = session();
  s.quoteWith(served());
  const intent = only(walletCalls(s.send({ type: "SignRequested" }), "signTypedData"));
  const approval = only(
    walletCalls(
      s.send({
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
      s.send({
        type: "ApprovalReplied",
        flow: approval.flow,
        result: { ok: true, approved: true },
      }),
      "signTypedData",
    ),
  );
  const fx = s.send({
    type: "SignReplied",
    flow: pull.flow,
    purpose: "pull",
    result: { ok: true, signature: "0x2" },
  });
  // The quote's own nonce does not block its own dispatch.
  expect(apiCalls(fx, "execute")).toHaveLength(1);
  const { pullDeadline } = clock();
  expect(s.model.signedPullNonces).toEqual({
    [pullNonceKey(8453, WALLET, "1")]: pullDeadline,
  });

  const again = session();
  again.model = { ...again.model, signedPullNonces: s.model.signedPullNonces };
  expect(JSON.stringify(again.quoteWith(served()))).toContain("pull_nonce_reused:");
  const fresh = session();
  fresh.model = { ...fresh.model, signedPullNonces: s.model.signedPullNonces };
  fresh.quoteWith(served(undefined, { nonce: "2" }));
  expect(fresh.intent.status).toBe("quoted");
});

it("admits a reissued nonce once the earlier pull's deadline has passed (a reverted sale)", () => {
  // Riddler reissues the lowest unset Permit2 bit once its lock lapses, so a
  // retry after a pull that never landed gets the same nonce again.
  const { pullDeadline } = clock();
  const key = pullNonceKey(8453, WALLET, "1");
  const lapsed = session();
  lapsed.model = {
    ...lapsed.model,
    signedPullNonces: { [key]: Math.floor(Date.now() / 1000) - 1 },
  };
  lapsed.quoteWith(served());
  expect(lapsed.intent.status).toBe("quoted");
  const live = session();
  live.model = { ...live.model, signedPullNonces: { [key]: pullDeadline } };
  expect(JSON.stringify(live.quoteWith(served()))).toContain("pull_nonce_reused:");
});

it("holds the served proceeds decimals to the registry's", () => {
  const s = session();
  const fx = s.quoteWith(
    served((q: any) => (q.minSaleProceeds = { ...MIN_SALE_PROCEEDS, decimals: 6 })),
  );
  expect(s.intent.status).not.toBe("quoted");
  expect(JSON.stringify(fx)).toContain("min_proceeds_invalid:");
});

/** The held quote, as if it had been accepted with another execution order. */
const front = (s: Session) => {
  const held = s.model.intent.quote!;
  s.model = {
    ...s.model,
    intent: {
      ...s.model.intent,
      quote: { ...held, executionOrder: "solver_fronted" } as QuoteResponse,
    },
  };
};

it.each([
  ["execution order", front, "execution_order_refused:"],
  ["Shielded mode", shield, "Refusing a Shielded long-tail sale"],
])("rechecks the %s before the intent, approval and pull prompts", (_label, spoil, reason) => {
  const signIntent = (s: Session) => {
    const { flow } = only(walletCalls(s.send({ type: "SignRequested" }), "signTypedData"));
    return {
      type: "SignReplied",
      flow,
      purpose: "intent",
      result: { ok: true, signature: "0x1" },
    } as const;
  };
  const beforeIntent = session();
  beforeIntent.quoteWith(served());
  spoil(beforeIntent);
  const refused = beforeIntent.send({ type: "SignRequested" });
  expect(walletCalls(refused, "signTypedData")).toEqual([]);
  expect(JSON.stringify(refused)).toContain(reason);

  const beforeApproval = session();
  beforeApproval.quoteWith(served());
  const signed = signIntent(beforeApproval);
  spoil(beforeApproval);
  expect(walletCalls(beforeApproval.send(signed), "ensureApproval")).toEqual([]);

  const beforePull = session();
  beforePull.quoteWith(served());
  const { flow } = only(walletCalls(beforePull.send(signIntent(beforePull)), "ensureApproval"));
  spoil(beforePull);
  const approved = { ok: true, approved: true } as const;
  const after = beforePull.send({ type: "ApprovalReplied", flow, result: approved });
  expect(walletCalls(after, "signTypedData")).toEqual([]);
});

it("asks no Shielded quote on a long-tail sale", () => {
  const s = session({}, false, "shielded");
  const fx = [
    ...s.send({ type: "QuoteRequested", amount: "1000000" }),
    ...s.send({ type: "TimerFired", timer: "debounce" }),
  ];
  expect(apiCalls(fx, "quote")).toEqual([]);
  expect(JSON.stringify(fx)).toContain("Refusing a Shielded long-tail sale");
});

it("rechecks the terms before the pull prompt", () => {
  const s = session();
  s.quoteWith(served());
  const intent = only(walletCalls(s.send({ type: "SignRequested" }), "signTypedData"));
  // A quote cannot change while signing; this stands in for a check that would
  // fail only at the recheck (the held quote's terms are what it reads).
  const held = s.model.intent.quote as any;
  s.model = {
    ...s.model,
    intent: {
      ...s.model.intent,
      quote: { ...held, minSaleProceeds: { ...MIN_SALE_PROCEEDS, amount: "1" } },
    },
  };
  const fx = s.send({
    type: "SignReplied",
    flow: intent.flow,
    purpose: "intent",
    result: { ok: true, signature: "0x1" },
  });
  expect(walletCalls(fx, "ensureApproval")).toEqual([]);
  expect(JSON.stringify(fx)).toContain("order_id_mismatch:");
});
