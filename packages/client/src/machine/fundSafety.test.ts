/**
 * The `@xochi/signer` checks the machine runs at quote ingest, driven through
 * `update` exactly as a host drives it. No mocks: deposit attestations are real
 * EIP-191 signatures by published Anvil test keys, and every refusal is read off
 * the model and the effects.
 *
 * The signer bounds deadlines against the wall clock and takes no `now`, so the
 * served deadlines here are built from `Date.now()` where the bound matters, and
 * from the fixtures' past T0 where only "not too far ahead" is asserted.
 */

import { describe, it, expect } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import {
  buildDepositAttestationMessage,
  parseCapabilities,
  type DepositAttestationFields,
} from "@xochi/signer";
import { resolveRouteModel } from "../routeModel.js";
import { TRON_CHAIN_ID, trustedPullRecipients } from "../shared/index.js";
import type { Context, Effect, MachineConfig } from "./machine.js";
import { verifyStoredDeposit } from "./deposit.js";
import { checkSignableQuote } from "./quoteChecks.js";
import type { QuoteRequest, QuoteResponse } from "./wire.js";
import {
  AMOUNT,
  ATTACKER,
  CONFIG,
  SOLVER,
  TO_AMOUNT,
  WALLET,
  WETH_ARBITRUM,
  Session,
  apiCalls,
  ctx,
  erc3009Pull,
  intentTypedData,
  logs,
  only,
  quote,
  walletCalls,
} from "./test/session.js";

/** Anvil account 0 and 1: public test keys, not secrets. */
const ATTESTER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const OTHER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const ATTESTER = privateKeyToAccount(ATTESTER_KEY).address;

const TRON_USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const DEPOSIT_ADDRESS = "TCwnBmvhtqLpBiKrFEfMzXWCq1YB2sPX8N";
const REFUND = "TQ5NMqJjHEuBSyqAJqiZKYHRLmVYFvQvsP";
const MIN_TO_AMOUNT = "497500000000000";

const REFUSED_QUOTE = "This quote did not match the requested trade, so it cannot be signed.";
const REFUSED_DEPOSIT = "This deposit route is not available right now.";

// ============================================================
// Signable (pull-route) quotes
// ============================================================

describe("intent checked against the request at ingest", () => {
  it("accepts the honest quote and signs it", () => {
    const s = new Session();
    s.quoteWith(quote());
    expect(s.intent.status).toBe("quoted");
    expect(only(walletCalls(s.send({ type: "SignRequested" }), "signTypedData")).purpose).toBe(
      "intent",
    );
  });

  it.each([
    ["recipient", { recipient: ATTACKER }],
    ["wallet", { wallet: ATTACKER }],
    ["fromAmount", { fromAmount: "2000000" }],
    ["fromToken", { fromToken: ATTACKER }],
    ["toChainId", { toChainId: 10 }],
    ["settlementPreference", { settlementPreference: "stealth" }],
  ])("refuses an intent whose %s differs from the request", (field, over) => {
    const s = new Session();
    const fx = s.quoteWith(quote({ eip712Data: intentTypedData(over) }));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.quote).toBeNull();
    expect(s.intent.error).toBe(REFUSED_QUOTE);
    expect(logs(fx, "error")).toContain(
      "[useIntent] Refusing a quote that does not match the request:",
    );
    const logged = fx.find(
      (e) => e.type === "Emit" && e.event.kind === "log" && e.event.level === "error",
    );
    expect(JSON.stringify(logged)).toContain(`intent ${field}`);
    // Nothing to sign: Confirm finds no quote.
    expect(walletCalls(s.send({ type: "SignRequested" }), "signTypedData")).toHaveLength(0);
  });

  it("refuses an intent deadline more than an hour past the wall clock", () => {
    const s = new Session();
    s.quoteWith(
      quote({ eip712Data: intentTypedData({ deadline: Math.floor(Date.now() / 1000) + 7200 }) }),
    );
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toBe(REFUSED_QUOTE);
  });

  it("keeps the held quote when a silent refresh is refused", () => {
    // A refresh under an open confirm surface is silent; a refused one must not
    // replace the quote the user is reading, and must not sign either.
    const s = new Session(ctx({ paused: true }));
    s.quoteWith(quote());
    const refresh = only(
      apiCalls(s.send({ type: "TimerFired", timer: "refresh" }, 55_000), "quote"),
    );
    s.send({
      type: "QuoteReplied",
      flight: refresh.flight,
      result: {
        ok: true,
        quote: quote({ quoteId: "xq_2", eip712Data: intentTypedData({ recipient: ATTACKER }) }),
      },
    });
    expect(s.intent.status).toBe("quoted");
    expect(s.intent.quoteId).toBe("xq_1");
  });
});

// ============================================================
// zk.money tag requests
// ============================================================

const DAI_MAINNET = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const BOUND = "0x2222222222222222222222222222222222222222";
const REFUSED_TAG = "[useIntent] Refusing a quote that does not bind the requested recipient tag:";

/** An Ethereum DAI payout to `alice.zk.money`, as the Worker resolves it. */
const tagCtx = () => ctx({ toChainId: 1, toToken: DAI_MAINNET, recipientTag: "alice" });

function tagQuote(over: Partial<QuoteResponse> = {}, recipient = BOUND): QuoteResponse {
  return quote({
    recipientTag: "alice",
    recipientAddress: BOUND,
    eip712Data: intentTypedData({ toChainId: 1, toToken: DAI_MAINNET, recipient }),
    ...over,
  });
}

describe("served EIP-712 schemas pinned at ingest, as the CLI signer pins them", () => {
  const intent = intentTypedData();
  const pull = erc3009Pull();

  it.each([
    [
      "an extra intent field",
      {
        ...intent,
        types: {
          ...intent.types,
          XochiIntent: [...intent.types.XochiIntent!, { name: "spender", type: "address" }],
        },
      },
    ],
    [
      "a retyped intent field",
      {
        ...intent,
        types: {
          ...intent.types,
          XochiIntent: intent.types.XochiIntent!.map((f) =>
            f.name === "fromToken" ? { ...f, type: "address" } : f,
          ),
        },
      },
    ],
    [
      "an extra struct type",
      { ...intent, types: { ...intent.types, Permit: [{ name: "spender", type: "address" }] } },
    ],
  ])("refuses %s before any prompt", (_case, eip712Data) => {
    const s = new Session();
    const fx = s.quoteWith(quote({ eip712Data }));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toBe(REFUSED_QUOTE);
    expect(JSON.stringify(fx)).toContain("intent_mismatch");
    expect(JSON.stringify(fx)).toContain("unrecognised EIP-712 schema");
    expect(walletCalls(s.send({ type: "SignRequested" }), "signTypedData")).toHaveLength(0);
  });

  it("refuses a pull whose type list is not ERC-3009 or Permit2", () => {
    const s = new Session();
    const fx = s.quoteWith(
      quote({
        pullAuthorization: {
          ...pull,
          types: {
            ReceiveWithAuthorization: [
              ...pull.types.ReceiveWithAuthorization!,
              { name: "data", type: "bytes" },
            ],
          },
        },
      }),
    );
    expect(s.intent.status).toBe("failed");
    expect(JSON.stringify(fx)).toContain("pull_mismatch");
    expect(JSON.stringify(fx)).toContain("unrecognised EIP-712 schema");
  });

  it("accepts the served schemas with their EIP712Domain entry", () => {
    const s = new Session();
    s.quoteWith(
      quote({
        eip712Data: {
          ...intent,
          types: { EIP712Domain: [{ name: "name", type: "string" }], ...intent.types },
        },
        pullAuthorization: pull,
      }),
    );
    expect(s.intent.status).toBe("quoted");
  });
});

describe("tag request bound to the resolved address at ingest", () => {
  it("accepts a quote that echoes the tag and binds its address, and signs that address", () => {
    const s = new Session(tagCtx());
    const call = s.requestQuote();
    expect(call.request.recipientTag).toBe("alice");
    expect(call.request.recipientAddress).toBeUndefined();
    s.send({ type: "QuoteReplied", flight: call.flight, result: { ok: true, quote: tagQuote() } });
    expect(s.intent.status).toBe("quoted");
    const prompt = only(walletCalls(s.send({ type: "SignRequested" }), "signTypedData"));
    expect(prompt.purpose).toBe("intent");
    expect(prompt.typedData.message.recipient).toBe(BOUND);
  });

  it.each([false, true])("invalidates a missing-tag refresh (silent: %s)", (paused) => {
    const s = new Session({ ...tagCtx(), paused });
    s.quoteWith(tagQuote());
    const refresh = only(apiCalls(s.send({ type: "TimerFired", timer: "refresh" }), "quote"));
    const error = "No address found for @alice.";
    s.send({
      type: "QuoteReplied",
      flight: refresh.flight,
      result: {
        ok: true,
        quote: tagQuote({
          success: false,
          canSolve: false,
          error,
          errorCategory: "tag_unresolved",
          eip712Data: undefined,
          recipientAddress: undefined,
        }),
      },
    });
    expect(s.intent).toMatchObject({
      status: "failed",
      quote: null,
      quoteId: null,
      error: { message: error, errorCategory: "tag_unresolved" },
    });
    expect(s.model.refresh).toBeNull();
    expect(s.model.quoteExpiresIn).toBeNull();
    expect(s.receipt.payout).toEqual({ kind: "none" });
    expect(walletCalls(s.send({ type: "SignRequested" }), "signTypedData")).toEqual([]);
    expect(apiCalls(s.send({ type: "TimerFired", timer: "refresh" }), "quote")).toEqual([]);
  });

  it.each([
    ["no tag echo", { recipientTag: undefined }],
    ["another tag", { recipientTag: "mallory" }],
    ["no bound address", { recipientAddress: undefined }],
    ["an empty bound address", { recipientAddress: "" }],
  ] as [string, Partial<QuoteResponse>][])("refuses a tag quote with %s", (_name, over) => {
    const s = new Session(tagCtx());
    const fx = s.quoteWith(tagQuote(over));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.quote).toBeNull();
    expect(s.intent.error).toBe(REFUSED_QUOTE);
    expect(logs(fx, "error")).toContain(REFUSED_TAG);
    expect(walletCalls(s.send({ type: "SignRequested" }), "signTypedData")).toHaveLength(0);
  });

  it("refuses a tag quote whose intent pays the wallet instead of the bound address", () => {
    const s = new Session(tagCtx());
    const fx = s.quoteWith(tagQuote({}, WALLET));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toBe(REFUSED_QUOTE);
    expect(JSON.stringify(fx)).toContain("intent recipient");
  });

  it("refuses a tag quote whose bound address is the destination token", () => {
    const s = new Session(tagCtx());
    s.quoteWith(tagQuote({ recipientAddress: DAI_MAINNET }, DAI_MAINNET));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toMatch(/token's own contract/);
  });

  it("still refuses a non-tag quote whose intent pays anyone but the wallet", () => {
    // The tag path binds the quoted address only when a tag was sent: a quote
    // that volunteers a tag and an address on a plain request is held to the
    // wallet as before.
    const s = new Session();
    const fx = s.quoteWith(
      quote({
        recipientTag: "alice",
        recipientAddress: BOUND,
        eip712Data: intentTypedData({ recipient: BOUND }),
      }),
    );
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toBe(REFUSED_QUOTE);
    expect(JSON.stringify(fx)).toContain("intent recipient");
  });
});

describe("the intent's signing domain checked at ingest", () => {
  const served = (chainId: number, settlementPreference = "public") => {
    const typed = intentTypedData({ settlementPreference });
    return quote({ eip712Data: { ...typed, domain: { ...typed.domain, chainId } } });
  };

  it("refuses the quote when the domain is not on the origin chain", () => {
    const s = new Session();
    s.quoteWith(served(42161));
    expect(s.intent).toMatchObject({ status: "failed", error: REFUSED_QUOTE });
  });

  it("refuses an intent with no domain", () => {
    const { request } = new Session().requestQuote();
    const { domain: _, ...bare } = intentTypedData();
    const check = checkSignableQuote(
      request,
      quote({ eip712Data: bare as ReturnType<typeof intentTypedData> }),
      undefined,
    );
    expect(check).toMatchObject({ ok: false, kind: "intent_mismatch" });
    expect(JSON.stringify(check)).toContain("intent domain.chainId is undefined but 8453");
  });

  it.each(["public", "stealth", "shielded"] as const)("holds a %s intent to it", (mode) => {
    const request = { ...new Session().requestQuote().request, settlementPreference: mode };
    const check = (chainId: number) =>
      checkSignableQuote(request, served(chainId, mode), undefined);
    expect(check(8453)).toMatchObject({ ok: true });
    expect(check(42161)).toMatchObject({ ok: false, kind: "intent_mismatch" });
  });
});

describe("origin pull checked against the intent at ingest", () => {
  it("refuses a pull on another chain", () => {
    const pull = erc3009Pull();
    const s = new Session();
    s.quoteWith(quote({ pullAuthorization: { ...pull, domain: { ...pull.domain, chainId: 10 } } }));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toBe(REFUSED_QUOTE);
  });

  it("refuses a pull for more than the intent moves", () => {
    const s = new Session();
    s.quoteWith(quote({ pullAuthorization: erc3009Pull(SOLVER, "1000001") }));
    expect(s.intent.status).toBe("failed");
  });

  it("refuses a pull that outlives the intent by more than the ceiling", () => {
    const pull = erc3009Pull();
    const s = new Session();
    s.quoteWith(
      quote({
        pullAuthorization: {
          ...pull,
          message: {
            ...pull.message,
            validBefore: Number(intentTypedData().message.deadline) + 3601,
          },
        },
      }),
    );
    expect(s.intent.status).toBe("failed");
  });

  const pinned: MachineConfig = {
    ...CONFIG,
    pullRecipients: { 8453: { erc3009: SOLVER, permit2: ATTACKER } },
  };

  it("accepts a pull to the pinned recipient", () => {
    const s = new Session(ctx(), pinned);
    s.quoteWith(quote({ pullAuthorization: erc3009Pull() }));
    expect(s.intent.status).toBe("quoted");
  });

  it("refuses a pull to an address the caller did not pin, before any prompt", () => {
    // The machine's own solver allowlist would also refuse this, but only after
    // signature 1, at the approval step. The pin refuses it at ingest.
    const s = new Session(ctx(), {
      ...pinned,
      solverPin: { ...CONFIG.solverPin, erc3009Allowlist: [ATTACKER.toLowerCase()] },
    });
    const fx = s.quoteWith(quote({ pullAuthorization: erc3009Pull(ATTACKER) }));
    expect(s.intent.status).toBe("failed");
    expect(JSON.stringify(fx)).toContain("pull_mismatch");
  });

  it("refuses a pull on an origin chain the pin has no entry for, at ingest", () => {
    const s = new Session(ctx(), { ...CONFIG, pullRecipients: { 10: { erc3009: SOLVER } } });
    const fx = s.quoteWith(quote({ pullAuthorization: erc3009Pull() }));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toBe(REFUSED_QUOTE);
    expect(JSON.stringify(fx)).toContain("pull_mismatch");
    expect(JSON.stringify(fx)).toContain("not for origin chain 8453");
  });

  it("refuses a pull on a chain outside the trusted pin, at ingest", () => {
    // The machine never requests a quote on an unsupported chain; the ingest
    // check refuses one regardless of how the request was built.
    const chain = 31337;
    const request = {
      ...new Session().requestQuote().request,
      fromChainId: chain as QuoteRequest["fromChainId"],
    };
    const pull = erc3009Pull();
    const check = checkSignableQuote(
      request,
      quote({
        eip712Data: intentTypedData({ fromChainId: chain }),
        pullAuthorization: { ...pull, domain: { ...pull.domain, chainId: chain } },
      }),
      trustedPullRecipients(),
    );
    expect(check).toMatchObject({ ok: false, kind: "pull_mismatch" });
    expect(JSON.stringify(check)).toContain("not for origin chain 31337");
  });

  it("refuses a pinned chain that names no pin for the method served", () => {
    const s = new Session(ctx(), { ...CONFIG, pullRecipients: { 8453: { permit2: SOLVER } } });
    s.quoteWith(quote({ pullAuthorization: erc3009Pull() }));
    expect(s.intent.status).toBe("failed");
  });
});

// ============================================================
// Deposit routes
// ============================================================

const depositCtx = () =>
  ctx({ fromChainId: TRON_CHAIN_ID, fromToken: TRON_USDT, refundAddress: REFUND });

function signedFields(over: Partial<DepositAttestationFields> = {}): DepositAttestationFields {
  return {
    intent_id: "xi_dep1",
    quote_id: "xq_dep1",
    wallet: WALLET,
    from_chain_id: TRON_CHAIN_ID,
    from_token: TRON_USDT,
    from_amount: AMOUNT,
    deposit_address: DEPOSIT_ADDRESS,
    deposit_deadline: Math.floor(Date.now() / 1000) + 1800,
    refund_address: REFUND,
    to_chain_id: 42161,
    to_token: WETH_ARBITRUM,
    to_amount: TO_AMOUNT,
    min_to_amount: MIN_TO_AMOUNT,
    recipient: WALLET,
    stealth_spending_pub_key: null,
    stealth_viewing_pub_key: null,
    settlement_preference: "public",
    ...over,
  };
}

async function attest(
  fields: DepositAttestationFields,
  key: `0x${string}` = ATTESTER_KEY,
): Promise<string> {
  return privateKeyToAccount(key).signMessage({ message: buildDepositAttestationMessage(fields) });
}

function depositQuote(
  fields: DepositAttestationFields,
  attestation: string | undefined,
): QuoteResponse {
  return quote({
    intentId: fields.intent_id,
    quoteId: fields.quote_id,
    toAmount: fields.to_amount,
    minToAmount: fields.min_to_amount,
    paymentMethod: "deposit",
    gasless: false,
    eip712Data: undefined,
    depositAddress: fields.deposit_address,
    depositAttestation: attestation,
    depositDeadline: fields.deposit_deadline ?? undefined,
    settlementType: "public",
  });
}

/** Allocate a Tron deposit route and answer it with `served`. */
function allocate(s: Session, served: QuoteResponse) {
  s.send({ type: "QuoteRequested", amount: AMOUNT });
  const session = only(
    walletCalls(s.send({ type: "AllocateRequested", key: "k1", ref: "r1" }), "ensureSession"),
  );
  const call = only(
    apiCalls(s.send({ type: "SessionReplied", flight: session.flight, result: "ok" }), "quote"),
  );
  return s.send({ type: "QuoteReplied", flight: call.flight, result: { ok: true, quote: served } });
}

const DEPOSIT_CONFIG: MachineConfig = { ...CONFIG, depositAttestationSigner: ATTESTER };

describe("Tron tag allocation identity", () => {
  const context: Context = {
    ...depositCtx(),
    toChainId: 1,
    toToken: DAI_MAINNET,
    recipientTag: "alice",
  };

  it("keeps one identity across a refused sign-in, equivalent inputs and explicit retry", () => {
    const s = new Session(context, DEPOSIT_CONFIG);
    s.send({ type: "QuoteRequested", amount: AMOUNT });
    const first = only(
      walletCalls(s.send({ type: "AllocateRequested", key: "k1", ref: "r1" }), "ensureSession"),
    );
    s.send({ type: "SessionReplied", flight: first.flight, result: "refused" });
    s.send({ type: "ContextChanged", ctx: { ...context, recipientTag: " @ALICE " } });
    s.send({ type: "QuoteRequested", amount: AMOUNT });
    const retry = only(
      walletCalls(s.send({ type: "AllocateRequested", key: "k2", ref: "r2" }), "ensureSession"),
    );
    const call = only(
      apiCalls(s.send({ type: "SessionReplied", flight: retry.flight, result: "ok" }), "quote"),
    );
    expect(call.request).toMatchObject({
      preview: false,
      allocationKey: "k1",
      recipientTag: "alice",
      refundAddress: REFUND,
      toChainId: 1,
      toToken: DAI_MAINNET,
      settlementPreference: "public",
    });
  });

  it("retries a timed-out allocation with the same key after upstream outcome becomes unknown", () => {
    const s = new Session(context, DEPOSIT_CONFIG);
    s.send({ type: "QuoteRequested", amount: AMOUNT });
    const first = only(
      walletCalls(s.send({ type: "AllocateRequested", key: "k1", ref: "r1" }), "ensureSession"),
    );
    const call = only(
      apiCalls(s.send({ type: "SessionReplied", flight: first.flight, result: "ok" }), "quote"),
    );
    s.send({
      type: "QuoteReplied",
      flight: call.flight,
      result: { ok: false, error: { rejected: false, value: null, detail: "fetch failed" } },
    });
    const retry = only(
      walletCalls(s.send({ type: "AllocateRequested", key: "k2", ref: "r2" }), "ensureSession"),
    );
    const repeated = only(
      apiCalls(s.send({ type: "SessionReplied", flight: retry.flight, result: "ok" }), "quote"),
    );
    expect(repeated.request.allocationKey).toBe(call.request.allocationKey);
    expect(repeated.request.allocationKey).toBe("k1");
  });

  it.each([
    ["tag", { recipientTag: "bob" }],
    ["refund", { refundAddress: "TJYeasTPa6gpEEfYGfp5LQjWXmdZQBpLzX" }],
    ["origin chain", { fromChainId: 8453 }],
    ["origin asset", { fromToken: TRON_USDT.toLowerCase() }],
    ["destination chain", { toChainId: 42161 }],
    ["destination asset", { toToken: WETH_ARBITRUM }],
    ["settlement", { settlementPreference: "stealth" }],
    ["owner", { wallet: { ...context.wallet, address: ATTACKER } }],
  ] satisfies [string, Partial<Context>][])(
    "invalidates the allocation immediately when %s changes, even without an active flight",
    (_name, changed) => {
      const s = new Session(context, DEPOSIT_CONFIG);
      s.send({ type: "QuoteRequested", amount: AMOUNT });
      const first = only(
        walletCalls(s.send({ type: "AllocateRequested", key: "k1", ref: "r1" }), "ensureSession"),
      );
      s.send({ type: "SessionReplied", flight: first.flight, result: "refused" });
      expect(s.model.allocationKey).toBe("k1");
      s.send({ type: "ContextChanged", ctx: { ...context, ...changed } });
      expect(s.model.allocationKey).toBeNull();
      s.send({ type: "ContextChanged", ctx: context });
      const replacement = only(
        walletCalls(s.send({ type: "AllocateRequested", key: "k2", ref: "r2" }), "ensureSession"),
      );
      const call = only(
        apiCalls(
          s.send({ type: "SessionReplied", flight: replacement.flight, result: "ok" }),
          "quote",
        ),
      );
      expect(call.request.allocationKey).toBe("k2");
    },
  );

  it("keeps the allocation identity when only the wallet's chain changes", () => {
    // The deposit request never carries the wallet's chain, so a switch alone
    // is the same trade and must not mint a second Tron deposit address.
    const s = new Session(context, DEPOSIT_CONFIG);
    s.send({ type: "QuoteRequested", amount: AMOUNT });
    const first = only(
      walletCalls(s.send({ type: "AllocateRequested", key: "k1", ref: "r1" }), "ensureSession"),
    );
    s.send({ type: "SessionReplied", flight: first.flight, result: "refused" });
    s.send({
      type: "ContextChanged",
      ctx: { ...context, wallet: { ...context.wallet, chainId: 1 } },
    });
    expect(s.model.allocationKey).toBe("k1");
  });

  it("clears a failed allocation identity when its amount changes or is cleared", () => {
    for (const amount of ["2000000", "0"]) {
      const s = new Session(context, DEPOSIT_CONFIG);
      s.send({ type: "QuoteRequested", amount: AMOUNT });
      const first = only(
        walletCalls(s.send({ type: "AllocateRequested", key: "k1", ref: "r1" }), "ensureSession"),
      );
      s.send({ type: "SessionReplied", flight: first.flight, result: "refused" });
      s.send({ type: "QuoteRequested", amount });
      expect(s.model.allocationKey).toBeNull();
      s.send({ type: "QuoteRequested", amount: AMOUNT });
      const replacement = only(
        walletCalls(s.send({ type: "AllocateRequested", key: "k2", ref: "r2" }), "ensureSession"),
      );
      const call = only(
        apiCalls(
          s.send({ type: "SessionReplied", flight: replacement.flight, result: "ok" }),
          "quote",
        ),
      );
      expect(call.request.allocationKey).toBe("k2");
    }
  });

  it("drops pending wallet authority on a tag edit and mints a fresh identity after an amount edit", () => {
    const s = new Session(context, DEPOSIT_CONFIG);
    s.send({ type: "QuoteRequested", amount: AMOUNT });
    const first = only(
      walletCalls(s.send({ type: "AllocateRequested", key: "k1", ref: "r1" }), "ensureSession"),
    );
    s.send({ type: "ContextChanged", ctx: { ...context, recipientTag: "bob" } });
    expect(
      apiCalls(s.send({ type: "SessionReplied", flight: first.flight, result: "ok" }), "quote"),
    ).toEqual([]);
    expect(s.model.allocationKey).toBeNull();
    s.send({ type: "QuoteRequested", amount: "2000000" });
    const replacement = only(
      walletCalls(s.send({ type: "AllocateRequested", key: "k2", ref: "r2" }), "ensureSession"),
    );
    const call = only(
      apiCalls(
        s.send({ type: "SessionReplied", flight: replacement.flight, result: "ok" }),
        "quote",
      ),
    );
    expect(call.request).toMatchObject({
      allocationKey: "k2",
      recipientTag: "bob",
      fromAmount: "2000000",
    });
  });
});

describe("deposit attestation verified by the signer at ingest", () => {
  it("accepts a route attested by the pinned signer and stores the verified binding", async () => {
    const fields = signedFields();
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    const attestation = await attest(fields);
    allocate(s, depositQuote(fields, attestation));
    expect(s.intent.status).toBe("quoted");
    expect(s.intent.attestedDeposit).toEqual({ attested: fields, attestation });
    expect(s.model.seenDepositAddresses).toEqual({ [DEPOSIT_ADDRESS]: "xi_dep1" });
    // No signature on a deposit route: Confirm reveals the address.
    s.send({ type: "SignRequested" });
    expect(s.intent.status).toBe("awaiting_deposit");
  });

  it("quotes a Tron row of a 0.15 matrix unmarked, through to the deposit address", async () => {
    const usdtArbitrum = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9";
    const matrix = parseCapabilities({
      spec_version: "0.15.0",
      chains: [
        { chain_id: TRON_CHAIN_ID, vm_type: "tvm" },
        { chain_id: 42161, vm_type: "evm" },
      ],
      tokens: [
        {
          symbol: "USDT",
          decimals: 6,
          roles: ["origin", "destination"],
          addresses: { [TRON_CHAIN_ID]: TRON_USDT, 42161: usdtArbitrum },
        },
      ],
      routes: [
        {
          origin: { chain_id: TRON_CHAIN_ID, token: "USDT", asset_id: TRON_USDT },
          destination: { kind: "chain", chain_id: 42161, token: "USDT", asset_id: usdtArbitrum },
          privacy_modes: ["public"],
          settlement: "inventory",
          quote: "firm",
          execute: true,
        },
      ],
    })!;
    const model = resolveRouteModel(matrix, "live", {
      chainEnabledForRole: () => true,
      presentationTokens: {},
      requestedSpecVersion: "0.15",
      expandedRoutes: { longTail: true },
    });
    const route = model.resolve(
      { chainId: TRON_CHAIN_ID, token: model.originTokens.get(TRON_CHAIN_ID)![0]! },
      { kind: "chain", chainId: 42161, token: model.destinationTokens.get(42161)![0]! },
    );
    if (route.status !== "available") throw new Error(route.reason);

    const fields = signedFields({ to_token: usdtArbitrum });
    const s = new Session(
      { ...depositCtx(), toToken: usdtArbitrum, expandedRoute: route.expanded },
      DEPOSIT_CONFIG,
    );
    s.send({ type: "QuoteRequested", amount: AMOUNT });
    const price = only(apiCalls(s.send({ type: "TimerFired", timer: "debounce" }), "quote"));
    const session = only(
      walletCalls(s.send({ type: "AllocateRequested", key: "k1", ref: "r1" }), "ensureSession"),
    );
    const order = only(
      apiCalls(s.send({ type: "SessionReplied", flight: session.flight, result: "ok" }), "quote"),
    );
    expect(price.request).not.toHaveProperty("expandedQuote");
    expect(order.request).not.toHaveProperty("expandedQuote");
    const served = depositQuote(fields, await attest(fields));
    s.send({ type: "QuoteReplied", flight: order.flight, result: { ok: true, quote: served } });
    s.send({ type: "SignRequested" });
    expect(s.intent.status).toBe("awaiting_deposit");
  });

  it("binds a Tron tag deposit to public Ethereum DAI without an intent signature", async () => {
    const fields = signedFields({
      to_chain_id: 1,
      to_token: DAI_MAINNET,
      recipient: BOUND,
    });
    const s = new Session(
      { ...depositCtx(), toChainId: 1, toToken: DAI_MAINNET, recipientTag: "alice" },
      DEPOSIT_CONFIG,
    );
    const attestation = await attest(fields);
    allocate(s, {
      ...depositQuote(fields, attestation),
      recipientTag: "alice",
      recipientAddress: BOUND,
    });
    expect(s.intent.status).toBe("quoted");
    expect(s.intent.attestedDeposit).toEqual({ attested: fields, attestation });
    const reveal = s.send({ type: "SignRequested" });
    expect(s.intent.status).toBe("awaiting_deposit");
    expect(s.receipt.settlement.mode).toBe("public");
    expect(walletCalls(reveal, "signTypedData")).toEqual([]);
    expect(apiCalls(reveal, "execute")).toEqual([]);
  });

  it("refuses a genuine Tron tag attestation paying the wallet rather than the resolved address", async () => {
    const fields = signedFields({ to_chain_id: 1, to_token: DAI_MAINNET });
    const s = new Session(
      { ...depositCtx(), toChainId: 1, toToken: DAI_MAINNET, recipientTag: "alice" },
      DEPOSIT_CONFIG,
    );
    allocate(s, {
      ...depositQuote(fields, await attest(fields)),
      recipientTag: "alice",
      recipientAddress: BOUND,
    });
    expect(s.intent.status).toBe("failed");
    expect(s.intent.attestedDeposit).toBeNull();
    expect(s.intent.quote).toBeNull();
  });

  it("refuses every deposit route when no signer is pinned", async () => {
    const fields = signedFields();
    const s = new Session(depositCtx(), CONFIG);
    allocate(s, depositQuote(fields, await attest(fields)));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toBe(REFUSED_DEPOSIT);
  });

  it("refuses an attestation by another key", async () => {
    const fields = signedFields();
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    allocate(s, depositQuote(fields, await attest(fields, OTHER_KEY)));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.attestedDeposit).toBeNull();
  });

  it("refuses a quote whose served terms differ from the signed ones", async () => {
    const signed = signedFields();
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    allocate(s, depositQuote({ ...signed, to_amount: "1" }, await attest(signed)));
    expect(s.intent.status).toBe("failed");
  });

  it("refuses a genuine attestation for a different refund address", async () => {
    // Replaying the victim's request with an attacker's refund address yields a
    // genuine signature over a different deal; the request side rebuilds REFUND.
    const theirs = signedFields({ refund_address: "TJYeasTPa6gpEEfYGfp5LQjWXmdZQBpLzX" });
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    allocate(s, depositQuote(theirs, await attest(theirs)));
    expect(s.intent.status).toBe("failed");
  });

  it("refuses an absent or malformed attestation", async () => {
    const fields = signedFields();
    const absent = new Session(depositCtx(), DEPOSIT_CONFIG);
    allocate(absent, depositQuote(fields, undefined));
    expect(absent.intent.status).toBe("failed");

    // A 64-byte EIP-2098 compact signature: recoverable in general, never served.
    const compact = new Session(depositCtx(), DEPOSIT_CONFIG);
    allocate(compact, depositQuote(fields, "0x" + "ab".repeat(64)));
    expect(compact.intent.status).toBe("failed");
  });

  it("refuses a route whose attested window is under a minute", async () => {
    const fields = signedFields({ deposit_deadline: Math.floor(Date.now() / 1000) + 30 });
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    allocate(s, depositQuote(fields, await attest(fields)));
    expect(s.intent.status).toBe("failed");
  });

  it("refuses a route served under another settlement type, naming it", async () => {
    const fields = signedFields();
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    const fx = allocate(s, {
      ...depositQuote(fields, await attest(fields)),
      settlementType: "stealth",
    });
    expect(s.intent.status).toBe("failed");
    expect(JSON.stringify(fx)).toContain(
      "quote resolved settlement type stealth but public was requested",
    );
  });

  it("refuses an address re-issued under another intent, with the reuse copy", async () => {
    const first = signedFields();
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    allocate(s, depositQuote(first, await attest(first)));
    expect(s.intent.status).toBe("quoted");

    const second = signedFields({ intent_id: "xi_dep2", quote_id: "xq_dep2" });
    s.send({ type: "ResetRequested" });
    allocate(s, depositQuote(second, await attest(second)));
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toBe(
      "We were given a deposit address that was already in use. Reload the page and try again.",
    );
  });

  it("refuses a deposit route carrying an escrow envelope, never showing the address", async () => {
    const fields = signedFields();
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    const fx = allocate(s, {
      ...depositQuote(fields, await attest(fields)),
      escrow: { order_id: "0x1" },
    });
    expect(s.intent.status).toBe("failed");
    expect(s.intent.error).toBe(REFUSED_DEPOSIT);
    expect(JSON.stringify(fx)).toContain("escrow envelope");
  });
});

describe("verifyStoredDeposit (resume)", () => {
  it("accepts a stored binding for its own intent and owner", async () => {
    const fields = signedFields();
    const stored = { attested: fields, attestation: await attest(fields) };
    expect(
      verifyStoredDeposit(stored, ATTESTER, {
        intentId: "xi_dep1",
        owner: WALLET.toUpperCase().replace("0X", "0x"),
      }),
    ).toEqual({ ok: true, stored });
  });

  it("refuses a binding transplanted into another owner's record", async () => {
    const fields = signedFields();
    const stored = { attested: fields, attestation: await attest(fields) };
    expect(verifyStoredDeposit(stored, ATTESTER, { intentId: "xi_dep1", owner: ATTACKER }).ok).toBe(
      false,
    );
    expect(verifyStoredDeposit(stored, ATTESTER, { intentId: "xi_other", owner: WALLET }).ok).toBe(
      false,
    );
  });

  it("refuses a tampered stored field, and does not apply the deposit window", async () => {
    const fields = signedFields({ deposit_deadline: Math.floor(Date.now() / 1000) - 600 });
    const attestation = await attest(fields);
    expect(
      verifyStoredDeposit({ attested: fields, attestation }, ATTESTER, {
        intentId: "xi_dep1",
        owner: WALLET,
      }),
    ).toEqual({ ok: true, stored: { attested: fields, attestation } });
    const tampered = {
      attested: { ...fields, deposit_address: "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf" },
      attestation,
    };
    expect(verifyStoredDeposit(tampered, ATTESTER, { intentId: "xi_dep1", owner: WALLET }).ok).toBe(
      false,
    );
    expect(
      verifyStoredDeposit({ attested: fields, attestation }, null, {
        intentId: "xi_dep1",
        owner: WALLET,
      }).ok,
    ).toBe(false);
  });
});

describe("refusals the server cannot switch off", () => {
  const allocations = (fx: Effect[]) =>
    fx.flatMap((e) => (e.type === "Emit" && e.event.kind === "allocation" ? [e.event] : []));

  it("does not report an allocation answered with a preview as allocated", () => {
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    const fx = allocate(s, quote({ preview: true, eip712Data: undefined }));
    expect(allocations(fx)).toEqual([{ kind: "allocation", ref: "r1", ok: false }]);
    expect(s.intent.quote).toBeNull();
  });

  it("expires an allocated route instead of revealing it inside its last minute", async () => {
    const start = Date.now();
    const fields = signedFields({ deposit_deadline: Math.floor(start / 1000) + 600 });
    const s = new Session(depositCtx(), DEPOSIT_CONFIG, start);
    allocate(s, depositQuote(fields, await attest(fields)));
    expect(s.intent.status).toBe("quoted");

    s.send({ type: "SignRequested" }, 570_000);
    expect(s.intent.status).toBe("expired");
    expect(s.receipt.signing).toEqual({ kind: "unavailable" });
  });

  it("refuses a new allocation once the deposit address is revealed", async () => {
    const fields = signedFields();
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    allocate(s, depositQuote(fields, await attest(fields)));
    s.send({ type: "SignRequested" });
    expect(s.intent.status).toBe("awaiting_deposit");

    const fx = s.send({ type: "AllocateRequested", key: "k2", ref: "r2" });
    expect(allocations(fx)).toEqual([{ kind: "allocation", ref: "r2", ok: false }]);
    expect(walletCalls(fx, "ensureSession")).toEqual([]);
    expect(s.model.flights).toEqual([]);
    expect(s.intent.status).toBe("awaiting_deposit");
  });

  it("ends a failed deposit route as may have moved unless it is marked not_executed", async () => {
    // The deposit may have been sent while the poll never saw it detected.
    for (const [substatus, phase] of [
      [undefined, "may-have-moved"],
      ["not_executed", "failed"],
    ] as const) {
      const fields = signedFields();
      const s = new Session(depositCtx(), DEPOSIT_CONFIG);
      allocate(s, depositQuote(fields, await attest(fields)));
      s.send({ type: "SignRequested" });
      expect(s.intent.status).toBe("awaiting_deposit");
      s.send({
        type: "StreamStatus",
        message: {
          type: "intent_status",
          intentId: "xi_dep1",
          status: "failed",
          ...(substatus ? { substatus } : {}),
          timestamp: "t",
        },
      });
      expect(s.intent.status, String(substatus)).toBe("failed");
      expect(s.receipt.phase, String(substatus)).toBe(phase);
    }
  });

  it("refuses a new allocation on a settled deposit, never reopening its route", async () => {
    const fields = signedFields();
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    allocate(s, depositQuote(fields, await attest(fields)));
    s.send({ type: "SignRequested" });
    s.send({
      type: "StreamStatus",
      message: { type: "intent_status", intentId: "xi_dep1", status: "completed", timestamp: "t" },
    });
    expect(s.intent.status).toBe("completed");

    const fx = s.send({ type: "AllocateRequested", key: "k2", ref: "r2" });
    expect(allocations(fx)).toEqual([{ kind: "allocation", ref: "r2", ok: false }]);
    expect(walletCalls(fx, "ensureSession")).toEqual([]);
    expect(s.model.flights).toEqual([]);
    expect(s.intent.status).toBe("completed");
    expect(s.receipt.signing).not.toEqual({ kind: "deposit" });
    expect(walletCalls(s.send({ type: "SignRequested" }), "signTypedData")).toEqual([]);
    expect(s.intent.status).toBe("completed");
  });

  it("drops an allocation waiting on sign-in when a stored deposit is resumed", () => {
    const s = new Session(depositCtx(), DEPOSIT_CONFIG);
    s.send({ type: "QuoteRequested", amount: AMOUNT });
    const session = only(
      walletCalls(s.send({ type: "AllocateRequested", key: "k1", ref: "r1" }), "ensureSession"),
    );
    const resumed = s.send({
      type: "ResumeRequested",
      intentId: "xi_resumed",
      status: "awaiting_deposit",
      owner: WALLET,
      depositDeadline: Math.floor(Date.now() / 1000) + 1800,
    });
    expect(allocations(resumed)).toEqual([{ kind: "allocation", ref: "r1", ok: false }]);

    // The sign-in completing afterwards must not re-quote over the resumed intent.
    const fx = s.send({ type: "SessionReplied", flight: session.flight, result: "ok" });
    expect(apiCalls(fx, "quote")).toEqual([]);
    expect(s.intent.status).toBe("awaiting_deposit");
    expect(s.intent.intentId).toBe("xi_resumed");
  });
});
