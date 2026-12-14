/**
 * `PULL_RECIPIENTS` is `@xochi/client`'s `TRUSTED_PULL_RECIPIENTS` narrowed by
 * the host's `solverPin`, handed to the machine as `MachineConfig.pullRecipients`
 * and from there to `@xochi/signer`'s `assertPullMatchesIntent` on every
 * signable quote. These tests drive the widget's own configuration through the
 * client machine with served quotes and record whether the pull ever reaches
 * the wallet.
 */

import { describe, expect, it, vi } from "vitest";
// Imported here, at collection, rather than first inside a test's timeout:
// evaluating the client is the slow step, and `vi.resetModules` keeps it cached.
import {
  ERC3009_TYPES,
  PERMIT2_ADDRESS,
  PERMIT2_TYPES,
  XOCHI_TYPES,
  assertPullMatchesIntent,
} from "@xochi/signer";
import {
  TRUSTED_PULL_RECIPIENTS,
  init,
  update,
  type Context,
  type Effect,
  type MachineConfig,
  type Model,
} from "@xochi/client";
import type { WidgetSettings } from "./config.js";

const WALLET = "0x1111111111111111111111111111111111111111";
const OTHER = "0x000000000000000000000000000000000000dEaD";
const SOLVER = "0x8d7d8AcfC25E999273394F7Ab44C239806724e2B";
const PULL2 = "0xE9B020941015e428876f60C1979B3fc2A38a2f53";
const BASE_PULL = "0xaA8FDA73906293A0A3Cd8e057Db97670944A46F8";
const ETH_PULL = "0xC955fE2d64fe40e7208e9Daf33acEC3b0f577025";
const RETIRED = "0x97D447561fDe10E959E782a29411D8F89586d80b";
const WETH_ARB = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const AMOUNT = "1000000";
const TO_AMOUNT = "500000000000000";
const REFUSED_QUOTE = "This quote did not match the requested trade, so it cannot be signed.";

/** The origin token each chain and method below is served with. */
const ORIGIN: Record<number, { erc3009?: string; permit2?: string }> = {
  8453: {
    erc3009: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    permit2: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
  },
  5042: { erc3009: "0x3600000000000000000000000000000000000000" },
  100: { permit2: "0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430" },
};

type Kind = "erc3009" | "permit2";

function served(fromChainId: number, kind: Kind, recipient: string, now: number) {
  const fromToken = ORIGIN[fromChainId]![kind]!;
  const deadline = Math.floor(now / 1000) + 600;
  const pull =
    kind === "erc3009"
      ? {
          domain: {
            name: "USD Coin",
            version: "2",
            chainId: fromChainId,
            verifyingContract: fromToken,
          },
          types: ERC3009_TYPES,
          primaryType: "ReceiveWithAuthorization",
          message: {
            from: WALLET,
            to: recipient,
            value: AMOUNT,
            validAfter: 0,
            validBefore: deadline + 300,
          },
        }
      : {
          domain: { name: "Permit2", chainId: fromChainId, verifyingContract: PERMIT2_ADDRESS },
          types: PERMIT2_TYPES,
          primaryType: "PermitWitnessTransferFrom",
          message: {
            permitted: { token: fromToken, amount: AMOUNT },
            spender: recipient,
            nonce: "1",
            deadline: deadline + 300,
            witness: { orderId: `0x${"11".repeat(32)}` },
          },
        };
  const ctx: Context = {
    fromChainId: fromChainId as Context["fromChainId"],
    toChainId: 42161,
    fromToken,
    toToken: WETH_ARB,
    settlementPreference: "public",
    trustScore: 0,
    slippageBps: 50,
    recipientAddress: null,
    recipientTag: null,
    refundAddress: null,
    stealthMetaAddress: null,
    paused: false,
    wallet: { address: WALLET, chainId: fromChainId, stepwise: false },
  };
  const quote = {
    success: true,
    canSolve: true,
    intentId: "xi_1",
    quoteId: "xq_1",
    toAmount: TO_AMOUNT,
    minToAmount: "497500000000000",
    xochiFee: "0",
    xochiFeeRate: "0.0022",
    costBps: 22,
    estimatedGasCost: "",
    expiry: new Date(now + 60_000).toISOString(),
    gasless: true,
    paymentMethod: kind,
    eip712Data: {
      domain: { name: "Xochi", version: "3", chainId: fromChainId },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        wallet: WALLET,
        fromChainId,
        toChainId: 42161,
        fromToken,
        toToken: WETH_ARB,
        fromAmount: AMOUNT,
        toAmount: TO_AMOUNT,
        recipient: WALLET,
        settlementPreference: "public",
        deadline,
      },
    },
    pullAuthorization: pull,
    settlementOptions: [],
  };
  return { ctx, quote };
}

type WalletCall = { op: string; flow: string; purpose?: string };

/**
 * Quote, sign the intent, approve, and return the pull prompt, or where the
 * served pull was stopped.
 */
function drive(config: MachineConfig, fromChainId: number, kind: Kind, recipient: string) {
  let now = Date.now();
  const { ctx, quote } = served(fromChainId, kind, recipient, now);
  let model: Model = init(config, ctx);
  const send = (body: Record<string, unknown>, ms = 0): Effect[] => {
    now += ms;
    const [next, fx] = update(model, { ...body, now, hidden: false } as never);
    model = next;
    return fx;
  };
  const wallet = (fx: Effect[], op: string): WalletCall | undefined =>
    fx.flatMap((e) => (e.type === "Wallet" ? [e.call as WalletCall] : [])).find((c) => c.op === op);

  send({ type: "QuoteRequested", amount: AMOUNT });
  const call = send({ type: "TimerFired", timer: "debounce" }, 500).flatMap((e) =>
    e.type === "Api" && e.call.op === "quote" ? [e.call] : [],
  )[0]!;
  send({ type: "QuoteReplied", flight: call.flight, result: { ok: true, quote } });
  if (model.intent.status !== "quoted") return { stopped: "ingest", error: model.intent.error };
  const intent = wallet(send({ type: "SignRequested" }), "signTypedData")!;
  const approval = wallet(
    send({
      type: "SignReplied",
      flow: intent.flow,
      purpose: "intent",
      result: { ok: true, signature: "0xintent" },
    }),
    "ensureApproval",
  );
  if (!approval) return { stopped: "approval", error: model.intent.error };
  const pull = wallet(
    send({ type: "ApprovalReplied", flow: approval.flow, result: { ok: true, approved: true } }),
    "signTypedData",
  );
  return pull?.purpose === "pull" ? { prompted: true } : { stopped: "pull" };
}

async function configured(solverPin?: WidgetSettings["solverPin"]) {
  vi.resetModules();
  // Exercise the explicit configuration/module-loading boundary.
  const config = await import("./config.js");
  config.configureWidget({
    apiUrl: "https://api.example.test",
    ...(solverPin ? { solverPin } : {}),
    depositAttestationSigner: "",
  });
  const machine: MachineConfig = {
    solverPin: config.SOLVER_PIN,
    pullRecipients: config.PULL_RECIPIENTS,
    depositAttestationSigner: null,
  };
  return { config, machine };
}

const refusedAtIngest = { stopped: "ingest", error: REFUSED_QUOTE };

describe("PULL_RECIPIENTS", () => {
  it("is the pinned matrix when the host narrows nothing", async () => {
    const { config } = await configured();
    expect(config.PULL_RECIPIENTS).toEqual(TRUSTED_PULL_RECIPIENTS);
  });

  it("keeps the pinned ERC-3009 list for the legacy unpinned setting", async () => {
    const { config } = await configured({
      erc3009Allowlist: [],
      permit2Allowlist: [PULL2],
      requirePin: false,
    });
    expect(config.PULL_RECIPIENTS[8453]).toEqual({
      erc3009: [BASE_PULL, SOLVER],
      permit2: [PULL2],
    });
  });

  it("narrows to the host's lists and drops any address the pin does not hold", async () => {
    const { config } = await configured({
      erc3009Allowlist: [RETIRED, ETH_PULL.toLowerCase(), BASE_PULL.toLowerCase(), OTHER],
      permit2Allowlist: [PULL2.toLowerCase(), OTHER],
      requirePin: true,
    });
    expect(config.PULL_RECIPIENTS[8453]).toEqual({ erc3009: [BASE_PULL], permit2: [PULL2] });
    expect(config.PULL_RECIPIENTS[1]).toEqual({ erc3009: [ETH_PULL], permit2: [PULL2] });
    expect(config.PULL_RECIPIENTS[100]).toEqual({});
    expect(config.SOLVER_PIN.erc3009AllowlistByChain?.[8453]).toEqual([BASE_PULL.toLowerCase()]);
    expect(config.SOLVER_PIN.erc3009AllowlistByChain?.[100]).toEqual([]);
    expect(config.SOLVER_PIN.permit2Allowlist).toEqual([PULL2.toLowerCase()]);
    expect(config.SOLVER_PIN.requirePin).toBe(true);
  });

  it("replaces just Arc ERC-3009 while preserving the other chain's pin and amount check", async () => {
    const arcAllowlist = [SOLVER];
    const { config } = await configured({
      erc3009Allowlist: [BASE_PULL],
      erc3009AllowlistByChain: { 5042: arcAllowlist },
      permit2Allowlist: [],
      requirePin: true,
    });
    arcAllowlist[0] = OTHER;
    expect(config.PULL_RECIPIENTS[5042]).toEqual({ erc3009: [SOLVER] });
    expect(config.PULL_RECIPIENTS[8453]).toEqual({ erc3009: [BASE_PULL] });
    const { quote } = served(5042, "erc3009", SOLVER, Date.now());
    const wire: Record<string, any> = {
      eip712: quote.eip712Data,
      pull_authorization: quote.pullAuthorization,
    };
    expect(() =>
      assertPullMatchesIntent(wire, { expectedPullRecipients: config.PULL_RECIPIENTS }),
    ).not.toThrow();
    wire.pull_authorization.message = { ...wire.pull_authorization.message, value: "1000001" };
    expect(() =>
      assertPullMatchesIntent(wire, { expectedPullRecipients: config.PULL_RECIPIENTS }),
    ).toThrow();
  });

  it("rejects invalid Arc overrides at initialization", async () => {
    const pin = (arc: string[]) => ({
      erc3009Allowlist: [SOLVER],
      erc3009AllowlistByChain: { 5042: arc },
      permit2Allowlist: [],
      requirePin: true,
    });
    await expect(configured(pin([]))).rejects.toThrow(/Invalid chain-specific ERC-3009 pin/);
    await expect(configured(pin(["bad pin"]))).rejects.toThrow(
      /Invalid chain-specific ERC-3009 pin/,
    );
  });

  it("cannot replace signing authority through settings mutation or reconfiguration", async () => {
    const allowlist = [BASE_PULL];
    const { config } = await configured({
      erc3009Allowlist: allowlist,
      permit2Allowlist: [],
      requirePin: true,
    });
    allowlist[0] = SOLVER;
    expect(config.PULL_RECIPIENTS[8453]).toEqual({ erc3009: [BASE_PULL] });
    expect(() =>
      config.configureWidget({
        apiUrl: "https://api.example.test",
        solverPin: { erc3009Allowlist: [OTHER], permit2Allowlist: [OTHER], requirePin: true },
        depositAttestationSigner: "",
      }),
    ).toThrow(/immutable/);
    expect(config.PULL_RECIPIENTS[8453]).toEqual({ erc3009: [BASE_PULL] });
  });
});

describe("a served pull naming an address outside the pin", () => {
  const settings: [string, WidgetSettings["solverPin"]][] = [
    ["no solverPin", undefined],
    [
      "the legacy unpinned setting",
      { erc3009Allowlist: [], permit2Allowlist: [PULL2], requirePin: false },
    ],
    [
      "host lists naming unpinned addresses",
      {
        erc3009Allowlist: [RETIRED, ETH_PULL, BASE_PULL, OTHER],
        permit2Allowlist: [PULL2, OTHER],
        requirePin: true,
      },
    ],
  ];

  describe.each(settings)("with %s", (_name, solverPin) => {
    it.each([
      ["an unknown ERC-3009 to", 8453, "erc3009", OTHER],
      ["an unknown Permit2 spender", 8453, "permit2", OTHER],
      ["the retired solver wallet", 8453, "erc3009", RETIRED],
      ["another chain's ERC-3009 proxy", 8453, "erc3009", ETH_PULL],
      ["the Permit2 proxy where it is not deployed", 100, "permit2", PULL2],
      ["the Permit2 proxy on Arc", 5042, "erc3009", PULL2],
    ] as const)("refuses %s at ingest, before any prompt", async (_case, chainId, kind, to) => {
      const { machine } = await configured(solverPin);
      expect(drive(machine, chainId, kind, to)).toEqual(refusedAtIngest);
    });

    it.each([
      [8453, "erc3009", BASE_PULL],
      [8453, "permit2", PULL2],
    ] as const)("prompts the honest chain %i %s pull to %s", async (chainId, kind, to) => {
      const { machine } = await configured(solverPin);
      expect(drive(machine, chainId, kind, to)).toEqual({ prompted: true });
    });
  });

  it.each([
    [8453, "erc3009", SOLVER],
    [8453, "permit2", SOLVER],
    [5042, "erc3009", SOLVER],
    [100, "permit2", SOLVER],
  ] as const)(
    "prompts the pinned solver fallback on chain %i %s by default",
    async (chainId, kind, to) => {
      const { machine } = await configured();
      expect(drive(machine, chainId, kind, to)).toEqual({ prompted: true });
    },
  );

  it("refuses a method the host narrowed to nothing", async () => {
    const { machine } = await configured({
      erc3009Allowlist: [],
      permit2Allowlist: [],
      requirePin: true,
    });
    expect(drive(machine, 8453, "erc3009", BASE_PULL)).toEqual(refusedAtIngest);
    expect(drive(machine, 8453, "permit2", PULL2)).toEqual(refusedAtIngest);
  });
});
