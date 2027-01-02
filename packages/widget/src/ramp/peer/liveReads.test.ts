import recorded from "./fixtures/usd-best-by-platform.json";
import { createLivePeerOfframpProvider } from "./liveProvider.js";
import type { UnsignedMakerSDK } from "./sdkMaker.js";
import { peerPayeeHash } from "./payeeHash.js";
import { createLiveMakerSDK } from "../offramp/port.js";
import { canWithdraw } from "../offramp/model.js";
import { describe, expect, it, vi } from "vitest";
import { atomic, type RampIntent } from "@xochi/client";
import { currencyInfo, getContracts, resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
import {
  encodeAbiParameters,
  encodeEventTopics,
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  parseAbi,
  type AbiEvent,
  type Hex,
} from "viem";
import { peerConfiguration } from "./discovery.js";
import {
  createDefaultMakerReads,
  createMakerIndexer,
  type MakerPublicClient,
  type MakerChainTransaction,
  type MakerChainReceipt,
} from "./liveReads.js";
import type { ProtectedMakerMapping } from "./protectedMapping.js";
const config = peerConfiguration();
const contracts = getContracts(8453, "production");
const escrowAbi = contracts.abis.escrowV2!;
const wallet = "0x000000000000000000000000000000000000dEaD";
const zero = "0x0000000000000000000000000000000000000000";
const intentHash = `0x${"4".repeat(64)}` as Hex;
const txHash = `0x${"5".repeat(64)}` as Hex;
const intent: RampIntent = {
  contract_version: "ramp/1",
  kind: "intent",
  direction: "offramp",
  fiat: { kind: "fiat", currency: "USD", decimals: 6 },
  crypto: config.settlement,
  exact: { side: "crypto", money: { asset: config.settlement, atomic: atomic("25000000") } },
  recipient: wallet,
};
const range = { min: 1000000n, max: 100000000n };
function creation(
  currencies: { code: string; minConversionRate: bigint; oracleRateConfig: object }[][] = [],
) {
  const data = encodeFunctionData({
    abi: escrowAbi,
    functionName: "createDeposit",
    args: [
      {
        token: config.settlement.asset_id,
        amount: 25000000n,
        intentAmountRange: range,
        paymentMethods: [],
        paymentMethodData: [],
        currencies,
        delegate: zero,
        intentGuardian: zero,
        retainOnEmpty: false,
      },
    ],
  });
  const event = escrowAbi.find(
    (e) => e.type === "event" && e.name === "DepositReceived",
  ) as AbiEvent;
  const log = {
    address: config.escrow,
    topics: encodeEventTopics({
      abi: [event],
      eventName: "DepositReceived",
      args: { depositId: 123n, depositor: wallet, token: config.settlement.asset_id },
    }).map(String) as Hex[],
    data: encodeAbiParameters(
      event.inputs.filter((i) => !i.indexed),
      [25000000n, range, zero, zero],
    ),
  };
  return { data, log };
}
const NOW = Date.parse("2026-11-16T00:00:00Z");
const LATEST_ROUND = (7n << 64n) + 500n;
const feedAbi = parseAbi([
  "function getRoundData(uint80) view returns (uint80, int256, uint256, uint256, uint80)",
]);
/** Real in-memory implementation of the viem read interface, with no network or mocking library. */
class MemoryPublicChain {
  chainId = 8453;
  height = 100n;
  paused = false;
  clockFails = false;
  /** Feed answers, newest first: USD per unit of fiat (8 decimals) and hours old at `NOW`. */
  rounds: [answer: bigint, hoursAgo: number][] = [
    [107168500n, 1],
    [107000000n, 20],
    [106900000n, 26],
  ];
  balance = 25000000n;
  owner = wallet;
  remaining = 25000000n;
  outstanding = 0n;
  expired = 0n;
  active: string[] = [];
  reads: string[] = [];
  tx: MakerChainTransaction = {
    chainId: 8453,
    from: wallet,
    to: config.escrow,
    input: creation().data,
    value: 0n,
  };
  receipt: MakerChainReceipt = {
    status: "success",
    blockNumber: 90n,
    transactionHash: txHash,
    logs: [creation().log],
  };
  private round(back: number): readonly [bigint, bigint, bigint, bigint, bigint] {
    const [answer, hours] = this.rounds[back];
    const at = BigInt(NOW / 1000 - hours * 3600);
    return [LATEST_ROUND - BigInt(back), answer, at, at, LATEST_ROUND - BigInt(back)];
  }
  client: MakerPublicClient = {
    withSignal: () => this.client,
    getChainId: async () => this.chainId,
    getBlockNumber: async () => this.height,
    readContract: (async (args: {
      functionName: string;
      address: string;
      args?: readonly unknown[];
      blockNumber?: bigint;
    }) => {
      this.reads.push(args.functionName);
      const feedRead = ["getCurrentBlockTimestamp", "latestRoundData", "aggregate3"];
      if (feedRead.includes(args.functionName) && args.blockNumber !== this.height)
        throw new Error("[synthetic-wrong-block]");
      switch (args.functionName) {
        case "paused":
          return this.paused;
        case "balanceOf":
          return this.balance;
        case "allowance":
          return 25000000n;
        case "getDeposit":
          if (args.address.toLowerCase() === contracts.addresses.protocolViewerV4?.toLowerCase())
            return {
              depositId: 123n,
              availableLiquidity: this.remaining + this.expired,
              deposit: {
                depositor: this.owner,
                token: config.settlement.asset_id,
                remainingDeposits: this.remaining,
                outstandingIntentAmount: this.outstanding,
                intentAmountRange: range,
              },
            };
          return {
            depositor: this.owner,
            token: config.settlement.asset_id,
            remainingDeposits: this.remaining,
            outstandingIntentAmount: this.outstanding,
            intentAmountRange: range,
          };
        case "getCurrentBlockTimestamp":
          if (this.clockFails) throw new Error("[synthetic-clock-read]");
          return BigInt(NOW / 1000);
        case "latestRoundData":
          return this.round(0);
        case "aggregate3":
          return (args.args?.[0] as { callData: Hex }[]).map(({ callData }) => {
            const { args: call } = decodeFunctionData({ abi: feedAbi, data: callData });
            const back = Number(LATEST_ROUND - BigInt(String(call?.[0])));
            return back < this.rounds.length
              ? {
                  success: true,
                  returnData: encodeFunctionResult({
                    abi: feedAbi,
                    functionName: "getRoundData",
                    result: this.round(back),
                  }),
                }
              : { success: false, returnData: "0x" };
          });
        case "getDepositIntentHashes":
          return this.active;
        case "getIntent":
          return { escrow: config.escrow, depositId: 123n, amount: this.outstanding };
        default:
          throw new Error("[synthetic-unsupported-read]");
      }
    }) as MakerPublicClient["readContract"],
    getTransaction: async () => this.tx,
    getTransactionReceipt: async () => this.receipt,
    call: (async () => ({ data: "0x" })) as MakerPublicClient["call"],
  };
}
class MemoryPublicIndexer {
  calls = 0;
  status = 200;
  remaining = "25000000";
  outstanding = "0";
  filled = "0";
  withdrawn = "0";
  closed = false;
  intents: {
    intentHash: string;
    amount: string;
    status: string;
    releasedAmount: string | null;
    paymentAmount?: string;
    paymentCurrency?: string;
    orchestratorAddress: string;
  }[] = [];
  activities: { activityType: string; amount: string; blockNumber: string }[] = [];
  fetch: typeof fetch = async (_url, init) => {
    this.calls++;
    if (this.status === 429)
      return new Response("", { status: 429, headers: { "Retry-After": "2" } });
    const body = JSON.parse(String(init?.body));
    const data =
      body.variables.id === `${config.escrow.toLowerCase()}_123`
        ? {
            Deposit_by_pk: {
              depositId: "123",
              chainId: 8453,
              escrowAddress: config.escrow,
              depositor: wallet,
              token: config.settlement.asset_id,
              remainingDeposits: this.remaining,
              outstandingIntentAmount: this.outstanding,
              totalAmountTaken: this.filled,
              totalWithdrawn: this.withdrawn,
              blockNumber: "90",
              status: this.closed ? "CLOSED" : "ACTIVE",
            },
            Intent: this.intents,
            DepositFundActivity: this.activities,
          }
        : { Deposit_by_pk: null, Intent: [], DepositFundActivity: [] };
    return Response.json({ data });
  };
}
function setup() {
  const chain = new MemoryPublicChain(),
    indexer = new MemoryPublicIndexer();
  let now = NOW;
  const defaults = createDefaultMakerReads({
    publicClient: chain.client,
    wallet,
    fetch: indexer.fetch,
    now: () => now,
    registered: () => `0x${"ab".repeat(32)}`,
  });
  return {
    chain,
    indexer,
    defaults,
    advance: (value: number) => {
      now += value;
    },
  };
}
describe("default public maker reads", () => {
  it("counts a buyer's expired reservation as withdrawable, as Peer does", async () => {
    const { chain, indexer, defaults } = setup();
    chain.remaining = 0n;
    chain.outstanding = 25000000n;
    chain.active = [intentHash];
    indexer.remaining = "0";
    indexer.outstanding = "25000000";
    indexer.intents = [
      {
        intentHash,
        amount: "25000000",
        status: "SIGNALED",
        releasedAmount: null,
        orchestratorAddress: config.orchestrator,
      },
    ];
    expect(await defaults.reads.deposit("123", wallet)).toMatchObject({ unmatched: "0" });
    chain.expired = 25000000n;
    expect(await defaults.reads.deposit("123", wallet)).toMatchObject({
      remaining: "25000000",
      unmatched: "25000000",
    });
    chain.expired = 25000001n;
    await expect(defaults.reads.deposit("123", wallet)).rejects.toThrow("peer_in_doubt");
  });
  it("aborts in-flight indexer requests and never returns their data", async () => {
    const controller = new AbortController();
    let started!: () => void;
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    let requestSignal: AbortSignal | null | undefined;
    const query = createMakerIndexer({
      fetch: async (_url, init) => {
        requestSignal = init?.signal;
        started();
        return new Promise<Response>((_resolve, reject) => {
          requestSignal?.addEventListener(
            "abort",
            () => reject(new Error("synthetic_transport_abort")),
            { once: true },
          );
        });
      },
    });
    const pending = query("query PublicRead { value }", {}, controller.signal);
    await reading;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(requestSignal?.aborted).toBe(true);
  });
  it("binds cancellation to in-flight chain reads", async () => {
    const s = setup();
    const controller = new AbortController();
    let started!: () => void;
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    let rpcSignal: AbortSignal | undefined;
    s.chain.client.withSignal = (signal) => ({
      ...s.chain.client,
      getChainId: async () => {
        rpcSignal = signal;
        started();
        return new Promise<number>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("synthetic_transport_abort")), {
            once: true,
          }),
        );
      },
    });
    const pending = s.defaults.executionTerms(intent, "revolut", controller.signal);
    await reading;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(rpcSignal?.aborted).toBe(true);
  });

  const inCurrency = (currency: string, atomicUsdc = "25000000"): RampIntent => ({
    ...intent,
    fiat: { ...intent.fiat, currency },
    exact: { side: "crypto", money: { asset: config.settlement, atomic: atomic(atomicUsdc) } },
  });

  it.each([
    ["revolut", "USD", "1000000000000000000"],
    ["wise", "USD", "1000000000000000000"],
    ["revolut", "EUR", "933110009004511587"],
    ["revolut", "GBP", "933110009004511587"],
    ["wise", "EUR", "933110009004511587"],
    ["wise", "GBP", "933110009004511587"],
  ])(
    "prices %s %s at the market rate, with no other deposit read",
    async (rail, currency, rate) => {
      const { chain, defaults, indexer } = setup();
      await expect(defaults.executionTerms(inCurrency(currency), rail)).resolves.toMatchObject({
        minimum: "1000000",
        maximum: "25000000",
        conversionRate: rate,
      });
      expect(indexer.calls).toBe(0);
      expect(chain.reads).not.toContain("getDeposit");
      expect(chain.reads.includes("latestRoundData")).toBe(currency !== "USD");
    },
  );

  it("takes its limits from the amount entered, up to the balance", async () => {
    const { chain, defaults } = setup();
    await expect(
      defaults.executionTerms(inCurrency("USD", "400000"), "revolut"),
    ).resolves.toMatchObject({ minimum: "400000", maximum: "400000" });
    const euros: RampIntent = {
      ...inCurrency("EUR"),
      exact: {
        side: "fiat",
        money: { asset: { ...intent.fiat, currency: "EUR" }, atomic: atomic("10000000") },
      },
    };
    await expect(defaults.executionTerms(euros, "wise")).resolves.toMatchObject({
      minimum: "1000000",
      maximum: "10716850",
    });
    chain.balance = 24999999n;
    await expect(defaults.executionTerms(intent, "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
  });

  it.each<[string, [bigint, number][], boolean]>([
    [
      "24 hours old",
      [
        [107168500n, 24],
        [106900000n, 48],
      ],
      true,
    ],
    [
      "over 24 hours old",
      [
        [107168500n, 24.01],
        [106900000n, 49],
      ],
      false,
    ],
    [
      "up 3% in a day",
      [
        [103000000n, 1],
        [100000000n, 25],
      ],
      true,
    ],
    [
      "up more than 3% in a day",
      [
        [103000001n, 1],
        [100000000n, 25],
      ],
      false,
    ],
    [
      "down more than 3% in a day",
      [
        [96999999n, 1],
        [100000000n, 25],
      ],
      false,
    ],
    [
      "without a day-old reading",
      [
        [107168500n, 1],
        [107168500n, 24],
      ],
      false,
    ],
    [
      "with no answer",
      [
        [0n, 1],
        [107168500n, 25],
      ],
      false,
    ],
  ])("a feed %s", async (_, rounds, accepted) => {
    const { chain, defaults } = setup();
    chain.rounds = rounds;
    const terms = defaults.executionTerms(inCurrency("EUR"), "revolut");
    if (accepted) await expect(terms).resolves.toHaveProperty("conversionRate");
    else await expect(terms).rejects.toThrow("capability_unavailable");
    // USD is fixed: no feed can stop it.
    await expect(defaults.executionTerms(intent, "revolut")).resolves.toHaveProperty(
      "conversionRate",
    );
  });

  it("ages the feed by the block's clock, not the device's", async () => {
    const { chain, defaults, advance } = setup();
    chain.rounds = [
      [107168500n, 25],
      [106900000n, 49],
    ];
    advance(-2 * 86_400_000);
    await expect(defaults.executionTerms(inCurrency("EUR"), "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
  });

  it("refuses the rate when the block's clock cannot be read", async () => {
    const { chain, defaults } = setup();
    chain.clockFails = true;
    await expect(defaults.executionTerms(inCurrency("EUR"), "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
  });

  it("asks for another review when the rate moves", async () => {
    const { chain, defaults } = setup();
    const shown = await defaults.executionTerms(inCurrency("EUR"), "revolut");
    expect(await defaults.executionTerms(inCurrency("EUR"), "revolut")).toEqual(shown);
    chain.rounds[0] = [107168501n, 1];
    const moved = await defaults.executionTerms(inCurrency("EUR"), "revolut");
    expect(moved.capabilityRevision).not.toBe(shown.capabilityRevision);
  });

  it.each([
    ["venmo", "EUR"],
    // In the SDK's catalog for USD, but not named in PAYOUTS.
    ["paypal", "USD"],
  ])("refuses %s in %s before any read", async (rail, currency) => {
    const { chain, defaults, indexer } = setup();
    await expect(defaults.makerEvidence(inCurrency(currency), rail)).rejects.toThrow(
      "capability_unavailable",
    );
    expect([chain.reads.length, indexer.calls]).toEqual([0, 0]);
  });

  it("fails closed for protocol pause, wrong chain and constrained region", async () => {
    const s = setup();
    s.chain.paused = true;
    await expect(s.defaults.executionTerms(intent, "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
    s.chain.paused = false;
    s.chain.chainId = 1;
    await expect(s.defaults.executionTerms(intent, "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
    s.chain.chainId = 8453;
    await expect(s.defaults.executionTerms({ ...intent, region: "US" }, "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
  });

  it("rebuilds active intents, verified fills and withdrawals from agreeing chain/indexer data", async () => {
    const { defaults, chain, indexer } = setup();
    expect(await defaults.reads.deposit("123", wallet)).toMatchObject({
      remaining: "25000000",
      filled: "0",
      activeIntents: 0,
    });
    chain.remaining = 10000000n;
    chain.outstanding = 5000000n;
    chain.active = [intentHash];
    indexer.remaining = "10000000";
    indexer.outstanding = "5000000";
    indexer.filled = "10000000";
    indexer.intents = [
      {
        intentHash,
        amount: "5000000",
        status: "SIGNALED",
        releasedAmount: null,
        orchestratorAddress: config.orchestrator,
      },
      {
        intentHash: `0x${"6".repeat(64)}`,
        amount: "10000000",
        status: "FULFILLED",
        releasedAmount: "10000000",
        paymentAmount: "992",
        paymentCurrency: currencyInfo.USD.currencyCodeHash,
        orchestratorAddress: config.orchestrator,
      },
    ];
    expect(await defaults.reads.deposit("123", wallet)).toEqual({
      remaining: "15000000",
      unmatched: "10000000",
      filled: "10000000",
      deliveredFiat: { asset: { kind: "fiat", currency: "USD", decimals: 2 }, atomic: "992" },
      withdrawn: "0",
      activeIntents: 1,
      closed: false,
    });
    chain.remaining = 0n;
    chain.outstanding = 0n;
    chain.active = [];
    indexer.remaining = "0";
    indexer.outstanding = "0";
    indexer.withdrawn = "15000000";
    indexer.closed = true;
    indexer.intents = indexer.intents.filter((i) => i.status === "FULFILLED");
    indexer.activities = [{ activityType: "WITHDRAWN", amount: "15000000", blockNumber: "99" }];
    expect(await defaults.reads.deposit("123", wallet)).toMatchObject({
      closed: true,
      filled: "10000000",
      withdrawn: "15000000",
    });
    // The same total with its last part kept by Peer: closed with an amount.
    indexer.activities = [
      { activityType: "WITHDRAWN", amount: "14900000", blockNumber: "98" },
      { activityType: "CLOSED", amount: "100000", blockNumber: "99" },
    ];
    expect(await defaults.reads.deposit("123", wallet)).toMatchObject({
      withdrawn: "14900000",
      swept: "100000",
    });
  });
  it("counts what the seller released by hand in Peer's app, with no fiat amount for it", async () => {
    const { defaults, chain, indexer } = setup();
    const byHand = {
      intentHash,
      amount: "10000000",
      status: "MANUALLY_RELEASED",
      releasedAmount: "10000000",
      orchestratorAddress: config.orchestrator,
    };
    const proven = {
      ...byHand,
      intentHash: `0x${"6".repeat(64)}`,
      amount: "15000000",
      status: "FULFILLED",
      releasedAmount: "15000000",
      paymentAmount: "1488",
      paymentCurrency: currencyInfo.USD.currencyCodeHash,
    };
    chain.remaining = 15000000n;
    indexer.remaining = "15000000";
    indexer.filled = "10000000";
    indexer.intents = [byHand];
    const open = await defaults.reads.deposit("123", wallet);
    expect(open).toMatchObject({
      remaining: "15000000",
      unmatched: "15000000",
      filled: "10000000",
    });
    expect(open).not.toHaveProperty("deliveredFiat");
    // The rest proven as usual: the sums agree, and part of the fiat is not shown as all of it.
    chain.remaining = 0n;
    indexer.remaining = "0";
    indexer.filled = "25000000";
    indexer.closed = true;
    for (const intents of [
      [byHand, proven],
      [proven, byHand],
    ]) {
      indexer.intents = intents;
      const settled = await defaults.reads.deposit("123", wallet);
      expect(settled).toMatchObject({ remaining: "0", filled: "25000000", closed: true });
      expect(settled).not.toHaveProperty("deliveredFiat");
    }
  });
  it("keeps a recovered deposit in doubt after the creation block is replaced", async () => {
    const s = setup();
    const creation = { number: 90n, hash: intentHash };
    s.chain.client.getBlock = async () => ({ ...creation, timestamp: 1n });
    const read = () => s.defaults.reads.deposit("123", wallet, undefined, creation);
    expect((await read()).unmatched).toBe("25000000");
    s.chain.client.getBlock = async () => ({ ...creation, hash: txHash, timestamp: 1n });
    await expect(read()).rejects.toThrow("peer_in_doubt");
  });
  it("refuses incoherent or unverified indexer facts", async () => {
    const s = setup();
    s.indexer.remaining = "1";
    await expect(s.defaults.reads.deposit("123", wallet)).rejects.toThrow("peer_in_doubt");
    s.indexer.remaining = "25000000";
    s.indexer.filled = "10000000";
    await expect(s.defaults.reads.deposit("123", wallet)).rejects.toThrow("peer_in_doubt");
    s.indexer.filled = "0";
    s.chain.owner = zero;
    await expect(s.defaults.reads.deposit("123", wallet)).rejects.toThrow("peer_in_doubt");
  });
  it("matches exact transaction data and rebuilds a creation from its own confirmed receipt", async () => {
    const { defaults, chain } = setup();
    const expected = { chainId: 8453, to: config.escrow as Hex, data: chain.tx.input, value: 0n };
    expect(
      await defaults.reads.reconcile(txHash, "create_deposit", wallet, expected),
    ).toMatchObject({ state: "confirmed", depositId: "123" });
    expect(
      await defaults.reads.reconcile(txHash, "create_deposit", wallet, {
        ...expected,
        data: "0x1234",
      }),
    ).toEqual({ state: "pending" });
    const mapping: ProtectedMakerMapping = {
      operationRef: "widget_recovered",
      escrowAddress: config.escrow,
      depositId: "123",
      creationTxHash: txHash,
      legRevision: "2",
    };
    expect(await defaults.rebuild(mapping)).toEqual({
      state: "confirmed",
      depositId: "123",
      amount: "25000000",
    });
    const listing = {
      minConversionRate: 1n,
      oracleRateConfig: { adapter: zero, adapterConfig: "0x", spreadBps: 0, maxStaleness: 0 },
    };
    chain.tx.input = creation([[{ ...listing, code: resolveFiatCurrencyBytes32("EUR") }]]).data;
    expect(await defaults.rebuild(mapping)).toMatchObject({ depositId: "123", currency: "EUR" });
    expect(await defaults.rebuild({ ...mapping, depositId: "456" })).toEqual({ state: "pending" });
    expect(await defaults.rebuild({ ...mapping, legRevision: "3" })).toEqual({ state: "pending" });
  });
  it("honors indexer Retry-After without retries, sleeps or stale cached facts", async () => {
    const s = setup();
    s.indexer.status = 429;
    await expect(s.defaults.reads.deposit("123", wallet)).rejects.toThrow("peer_in_doubt");
    expect(s.indexer.calls).toBe(1);
    s.indexer.status = 200;
    s.advance(1999);
    await expect(s.defaults.reads.deposit("123", wallet)).rejects.toThrow("peer_in_doubt");
    expect(s.indexer.calls).toBe(1);
    s.advance(1);
    expect((await s.defaults.reads.deposit("123", wallet)).remaining).toBe("25000000");
    expect(s.indexer.calls).toBe(2);
  });
  it("does not expose a raw indexer response/error", async () => {
    const query = createMakerIndexer({
      fetch: async () => Response.json({ errors: [{ message: "[synthetic-private-error]" }] }),
    });
    await expect(query("query {}", {})).rejects.toThrow("capability_unavailable");
  });
  it("wires default reads, private registration, unsigned SDK preparation and durable recovery", async () => {
    const s = setup();
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
    let plans = 0;
    const sdk: UnsignedMakerSDK = {
      registerPayeeDetails: async ({ payeeData }) => ({
        hashedOnchainIds: [peerPayeeHash(payeeData[0].offchainId)],
      }),
      prepareCreateDeposit: async () => {
        plans++;
        return {
          depositDetails: [],
          prepared: { chainId: 8453, to: config.escrow as Hex, data: creation().data, value: 0n },
        };
      },
      removeFunds: {
        prepare: async () => ({
          chainId: 8453,
          to: config.escrow as Hex,
          data: "0x1234",
          value: 0n,
        }),
      },
      withdrawDeposit: {
        prepare: async () => ({
          chainId: 8453,
          to: config.escrow as Hex,
          data: "0x1234",
          value: 0n,
        }),
      },
    };
    const now = () => Date.parse(recorded.responseObject.quoteExpiresAt) - 10000;
    const discoveryReads = {
      bestByPlatform: async () => structuredClone(recorded),
      quote: async () => structuredClone(recorded),
    };
    const opts = {
      publicClient: s.chain.client,
      sdk,
      wallet,
      storage,
      fetch: s.indexer.fetch,
      now,
      discoveryReads,
    };
    const provider = createLivePeerOfframpProvider(opts);
    await provider.setupOwnAccount("revolut", "[synthetic-own-account]", "own_account");
    const offers = provider.normalizeCapabilities(await provider.capabilities(intent), intent);
    const offer = offers.find((o) => o.rail.id === "revolut")!;
    expect(offer.availability.state).toBe("available");
    const preview = await provider.preview(intent, offer);
    let snapshot = await provider.approve(preview, {
      expected_revision: "0",
      idempotency_key: "live_approve",
    });
    snapshot = await provider.interact(preview.operation_id, {
      expected_revision: snapshot.revision,
      idempotency_key: "live_prepare",
    });
    expect(snapshot.peer.state).toBe("action_required");
    expect((await provider.takeUnsignedPlan(preview.operation_id)).action).toBe("create_deposit");
    await provider.recordSubmission(preview.operation_id, "create_deposit", txHash);
    expect((await provider.orderStatus(preview.operation_id)).phase).toBe("awaiting_buyer");
    const resumed = createLivePeerOfframpProvider(opts);
    expect((await resumed.orderStatus(preview.operation_id)).phase).toBe("awaiting_buyer");
    expect(plans).toBe(1);
    expect([...values.values()].join("")).not.toContain("synthetic-own-account");

    // The seller releases a buyer's part by hand in Peer's app: the rest can be withdrawn.
    const releasedByHand = (amount: string, remaining: string) => {
      s.chain.remaining = BigInt(remaining);
      Object.assign(s.indexer, { remaining, filled: amount });
      s.indexer.intents = [
        {
          intentHash,
          amount,
          status: "MANUALLY_RELEASED",
          releasedAmount: amount,
          orchestratorAddress: config.orchestrator,
        },
      ];
    };
    releasedByHand("10000000", "15000000");
    const partly = await resumed.orderStatus(preview.operation_id);
    expect(partly.amounts).toMatchObject({ filled: "10000000", withdrawable: "15000000" });
    expect(canWithdraw(partly.snapshot, partly.phase)).toBe(true);
    // All of it: the order ends as paid.
    releasedByHand("25000000", "0");
    const all = await resumed.orderStatus(preview.operation_id);
    expect(all.phase).toBe("delivered");
    expect(all.snapshot).toMatchObject({ terminal: true, peer: { state: "completed" } });
  });
  it("asks again when a rate feed posts between the last read and the deposit", async () => {
    const s = setup();
    const values = new Map<string, string>();
    const euros = async () => {
      const raw = structuredClone(recorded);
      raw.responseObject.fiat.currencyCode = "EUR";
      return raw;
    };
    let deposits = 0;
    const sdk = createLiveMakerSDK(wallet, { request: vi.fn() }, "production");
    const provider = createLivePeerOfframpProvider({
      publicClient: s.chain.client,
      sdk: {
        ...sdk,
        registerPayeeDetails: async ({ payeeData }) => ({
          hashedOnchainIds: [peerPayeeHash(payeeData[0].offchainId)],
        }),
        prepareCreateDeposit: async () => {
          deposits++;
          return {
            prepared: { chainId: 8453, to: config.escrow as Hex, data: creation().data, value: 0n },
          };
        },
      },
      wallet,
      fetch: s.indexer.fetch,
      now: () => Date.parse(recorded.responseObject.quoteExpiresAt) - 10000,
      storage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => void values.set(key, value),
        removeItem: (key) => void values.delete(key),
      },
      discoveryReads: { bestByPlatform: euros, quote: euros },
    });
    await provider.setupOwnAccount("revolut", "alice", "own_account");
    const eur = { ...intent, fiat: { ...intent.fiat, currency: "EUR" } };
    const offer = provider
      .normalizeCapabilities(await provider.capabilities(eur), eur)
      .find((o) => o.rail.id === "revolut")!;
    const preview = await provider.preview(eur, offer);
    const id = preview.operation_id;
    let { revision } = await provider.approve(preview, {
      expected_revision: "0",
      idempotency_key: "feed_approve",
    });
    // One ordinary post, 0.01% away, right after the order's last read of the rate.
    const read = s.chain.client.readContract;
    let posted = false;
    s.chain.client.readContract = (async (args: { functionName: string }) => {
      const answer = await read(args as Parameters<typeof read>[0]);
      if (args.functionName === "allowance" && !posted) {
        posted = true;
        s.chain.rounds.unshift([107179200n, 0]);
      }
      return answer;
    }) as typeof read;
    const parked = await provider.interact(id, {
      expected_revision: revision,
      idempotency_key: "feed_moved",
    });
    expect(posted).toBe(true);
    expect(parked.peer.state).toBe("action_required");
    expect(deposits).toBe(0);
    const { estimate } = await provider.orderStatus(id);
    expect(estimate?.receive.atomic).not.toBe(preview.receive.atomic);

    // Confirmed, the same order goes on to its deposit.
    await provider.acceptEstimate(id, estimate!.capability_revision);
    ({ revision } = (await provider.orderStatus(id)).snapshot);
    await provider.interact(id, { expected_revision: revision, idempotency_key: "feed_deposit" });
    expect((await provider.takeUnsignedPlan(id)).action).toBe("create_deposit");
    expect(deposits).toBe(1);
  });
  it("reads Seller Autopilot from Peer's public status, never from registration alone", async () => {
    const hash = `0x${"cd".repeat(32)}`;
    const statuses: string[] = [];
    let status: "active" | "missing" | "fail" = "missing";
    const chain = new MemoryPublicChain(),
      indexer = new MemoryPublicIndexer();
    const reads = createDefaultMakerReads({
      publicClient: chain.client,
      wallet,
      now: () => Date.parse("2026-11-16T00:00:00Z"),
      registered: (rail) => (rail === "venmo" || rail === "revolut" ? hash : undefined),
      fetch: async (url, init) => {
        const target = String(url);
        if (!target.includes("/seller-credential/status")) return indexer.fetch(url, init);
        statuses.push(target);
        if (status === "fail") return new Response("{}", { status: 503 });
        return Response.json({
          success: true,
          responseObject: { platform: "venmo", payeeIdHash: hash, status, credentialType: null },
        });
      },
    }).reads;
    expect((await reads.readiness(intent, "venmo")).sellerSetup).toBe("required");
    expect(statuses).toEqual([
      `https://api.zkp2p.xyz/v2/makers/venmo/${hash}/seller-credential/status`,
    ]);
    status = "active";
    expect((await reads.readiness(intent, "venmo")).sellerSetup).toBe("ready");
    // Unreadable is unknown (temporarily unavailable), never a setup step to redo.
    status = "fail";
    expect((await reads.readiness(intent, "venmo")).sellerSetup).toBe("unknown");
    // Revolut needs no Autopilot: registration readies it without a status read.
    expect((await reads.readiness(intent, "revolut")).sellerSetup).toBe("ready");
    expect(statuses).toHaveLength(3);
  });
  it("does not infer Autopilot or identity eligibility from successful payee registration", async () => {
    const s = setup();
    expect((await s.defaults.reads.readiness(intent, "venmo")).sellerSetup).not.toBe("ready");
    // PayPal needs an attestation this transport cannot make, and is not a named payout app.
    await expect(s.defaults.reads.readiness(intent, "paypal")).rejects.toThrow(
      "capability_unavailable",
    );
  });
});
