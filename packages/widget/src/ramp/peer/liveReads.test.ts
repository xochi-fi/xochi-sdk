import recorded from "./fixtures/usd-best-by-platform.json";
import { createLivePeerOfframpProvider } from "./liveProvider.js";
import type { UnsignedMakerSDK } from "./sdkMaker.js";
import { describe, expect, it } from "vitest";
import { atomic, type RampIntent } from "@xochi/client";
import { currencyInfo, getContracts, resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
import {
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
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
/** Real in-memory implementation of the viem read interface, with no network or mocking library. */
class MemoryPublicChain {
  chainId = 8453;
  height = 100n;
  paused = false;
  stale = false;
  adapter = zero;
  rate = 1000000000000000000n;
  observedDepositIds: bigint[] = [];
  owner = wallet;
  remaining = 25000000n;
  outstanding = 0n;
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
  client: MakerPublicClient = {
    withSignal: () => this.client,
    getChainId: async () => this.chainId,
    getBlockNumber: async () => this.height,
    readContract: (async (args: {
      functionName: string;
      address: string;
      args?: readonly unknown[];
    }) => {
      this.reads.push(args.functionName);
      switch (args.functionName) {
        case "paused":
          return this.paused;
        case "balanceOf":
          return 25000000n;
        case "allowance":
          return 25000000n;
        case "getDeposit":
          if (args.address.toLowerCase() === contracts.addresses.protocolViewerV4?.toLowerCase())
            return {
              depositId: 123n,
              availableLiquidity: this.remaining,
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
        case "getDepositPaymentMethodActive":
        case "getDepositCurrencyListed":
          return true;
        case "getEffectiveRate":
          if (this.stale) throw new Error("[synthetic-stale-feed]");
          this.observedDepositIds.push(BigInt(String(args.args?.[0])));
          return this.rate;
        case "getDepositOracleRateConfig":
          return { adapter: this.adapter, adapterConfig: "0x", spreadBps: 0, maxStaleness: 3600 };
        case "getDepositCurrencyMinRate":
          return 1000000000000000000n;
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
function templateDeposit(
  depositId: string,
  escrowAddress = config.escrow.toLowerCase(),
  rail = "revolut",
  currency = "USD",
) {
  const id = `${escrowAddress}_${depositId}`;
  const relation = {
    depositId: id,
    depositIdOnContract: depositId,
    paymentMethodHash: config.rails[rail].paymentMethodHash,
  };
  return {
    id,
    depositId,
    escrowAddress,
    chainId: 8453,
    paymentMethods: [{ ...relation, active: true }],
    currencies: [{ ...relation, currencyCode: resolveFiatCurrencyBytes32(currency) }],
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
  templates = [templateDeposit("123")];
  templateResponse?: typeof this.templates;
  templateQuery?: { query: string; variables: Record<string, string> };
  activities: { activityType: string; amount: string; blockNumber: string }[] = [];
  fetch: typeof fetch = async (_url, init) => {
    this.calls++;
    if (this.status === 429)
      return new Response("", { status: 429, headers: { "Retry-After": "2" } });
    const body = JSON.parse(String(init?.body));
    if (body.query.includes("MakerTemplate")) {
      this.templateQuery = body;
      const { escrow, method, currency } = body.variables;
      const eligible = this.templates
        .filter((row) => row.chainId === 8453 && row.escrowAddress === escrow)
        .map((row) => ({
          ...row,
          paymentMethods: row.paymentMethods.filter(
            (p) => p.active && p.paymentMethodHash === method,
          ),
          currencies: row.currencies.filter(
            (c) => c.paymentMethodHash === method && c.currencyCode === currency,
          ),
        }))
        .filter((row) => row.paymentMethods.length && row.currencies.length);
      return Response.json({ data: { Deposit: this.templateResponse ?? eligible.slice(0, 32) } });
    }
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
  let now = Date.parse("2026-11-16T00:00:00Z");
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

  it("reads live balance, rail/range, protocol pause and effective oracle price", async () => {
    const { chain, defaults } = setup();
    const terms = await defaults.executionTerms(intent, "revolut");
    expect(terms).toMatchObject({
      minimum: "1000000",
      maximum: "25000000",
      conversionRate: "1000000000000000000",
    });
    expect((await defaults.makerEvidence(intent, "revolut")).credential).toBe("verified");
    expect(chain.reads).toContain("getDepositCurrencyListed");
    expect(chain.reads).toContain("getEffectiveRate");
    expect(await defaults.reads.allowance(wallet, "25000000")).toBe(true);
  });
  it("keeps third-party oracle settings out of maker execution terms", async () => {
    const { chain, defaults } = setup();
    chain.adapter = "0x0000000000000000000000000000000000000001";
    const terms = await defaults.executionTerms(intent, "revolut");
    expect(terms.conversionRate).toBe("1000000000000000000");
    expect(terms).not.toHaveProperty("oracle");
    expect(chain.reads).not.toContain("getDepositOracleRateConfig");
    expect(chain.reads).not.toContain("getDepositCurrencyMinRate");
  });
  it("uses the earliest numeric protocol deposit ID and binds rate changes to a new revision", async () => {
    const { chain, defaults, indexer } = setup();
    indexer.templates = ["123", "9", "100"].map((id) => templateDeposit(id));
    const observed = await defaults.executionTerms(intent, "revolut");
    indexer.templates.reverse();
    expect(await defaults.executionTerms(intent, "revolut")).toEqual(observed);
    chain.rate -= 1n;
    const changed = await defaults.executionTerms(intent, "revolut");
    expect(changed.capabilityRevision).not.toBe(observed.capabilityRevision);
    expect(chain.observedDepositIds).toEqual([9n, 9n, 9n]);
  });
  it("scopes Base escrow and joins active method and currency on each deposit before the cap", async () => {
    const { chain, defaults, indexer } = setup();
    const wrongEscrow = "0xc8cd114c6274ef1066840337e7678bc9731bea68";
    const currencyOnly = templateDeposit("40");
    currencyOnly.paymentMethods[0].active = false;
    const methodOnly = templateDeposit("41");
    methodOnly.currencies[0].paymentMethodHash = config.rails.wise.paymentMethodHash;
    const wrongCurrency = templateDeposit("42");
    wrongCurrency.currencies[0].currencyCode = `0x${"0".repeat(64)}`;
    const wrongChain = { ...templateDeposit("43"), chainId: 1 };
    indexer.templates = [
      ...Array.from({ length: 33 }, (_, i) => templateDeposit(String(i), wrongEscrow)),
      currencyOnly,
      methodOnly,
      wrongCurrency,
      wrongChain,
      templateDeposit("44"),
    ];

    await expect(defaults.executionTerms(intent, "revolut")).resolves.toMatchObject({
      conversionRate: "1000000000000000000",
    });
    expect(chain.observedDepositIds).toEqual([44n]);
    expect(indexer.templateQuery?.variables).toEqual({
      escrow: config.escrow.toLowerCase(),
      method: config.rails.revolut.paymentMethodHash,
      currency: resolveFiatCurrencyBytes32("USD"),
    });
    expect(indexer.templateQuery?.query.replace(/\s+/g, " ")).toContain(
      'Deposit(where: { chainId: {_eq: 8453} escrowAddress: {_ilike: $escrow} status: {_eq: "ACTIVE"} ' +
        "paymentMethods: {paymentMethodHash: {_ilike: $method}, active: {_eq: true}} " +
        "currencies: {paymentMethodHash: {_ilike: $method}, currencyCode: {_ilike: $currency}} " +
        "}, order_by: {depositId: asc}, limit: 32)",
    );
  });

  it.each([
    ["revolut", "EUR"],
    ["revolut", "GBP"],
    ["wise", "USD"],
    ["wise", "EUR"],
    ["wise", "GBP"],
  ])("prices %s %s from its own corridor, ready once registered", async (rail, currency) => {
    const { chain, defaults, indexer } = setup();
    chain.rate = 933131776869529515n;
    indexer.templates = [
      templateDeposit("7", undefined, rail, currency === "USD" ? "EUR" : "USD"),
      templateDeposit("9", undefined, rail, currency),
    ];
    const request = { ...intent, fiat: { ...intent.fiat, currency } };
    await expect(defaults.makerEvidence(request, rail)).resolves.toMatchObject({
      currency,
      rate: { numerator: "933131776869529515", denominator: "1000000000000000000" },
      credential: "verified",
    });
    expect(chain.observedDepositIds).toEqual([9n]);
  });

  it("refuses a currency the app does not pay before any read", async () => {
    const { chain, defaults, indexer } = setup();
    const request = { ...intent, fiat: { ...intent.fiat, currency: "EUR" } };
    await expect(defaults.makerEvidence(request, "venmo")).rejects.toThrow(
      "capability_unavailable",
    );
    expect([chain.reads.length, indexer.calls]).toEqual([0, 0]);
  });

  it("rejects template evidence with a foreign key or currency outside the request", async () => {
    const { chain, defaults, indexer } = setup();
    const wrongKey = templateDeposit("2");
    wrongKey.currencies[0].depositId = templateDeposit("3").id;
    const wrongCurrency = templateDeposit("3");
    wrongCurrency.currencies[0].currencyCode = `0x${"0".repeat(64)}`;
    const wrongEscrow = templateDeposit("4", "0xc8cd114c6274ef1066840337e7678bc9731bea68");
    const wrongId = templateDeposit("5");
    wrongId.id = `8453_${wrongId.id}`;
    indexer.templateResponse = [wrongKey, wrongCurrency, wrongEscrow, wrongId];

    await expect(defaults.reads.readiness(intent, "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
    expect(chain.observedDepositIds).toEqual([]);
  });

  it("fails closed for stale oracle, protocol pause, wrong chain and constrained region", async () => {
    const s = setup();
    s.chain.stale = true;
    await expect(s.defaults.executionTerms(intent, "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
    s.chain.stale = false;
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
  it("honors indexer Retry-After without retries, sleeps or stale cached authorization", async () => {
    const s = setup();
    s.indexer.status = 429;
    await expect(s.defaults.executionTerms(intent, "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
    expect(s.indexer.calls).toBe(1);
    s.indexer.status = 200;
    s.advance(1999);
    await expect(s.defaults.executionTerms(intent, "revolut")).rejects.toThrow(
      "capability_unavailable",
    );
    expect(s.indexer.calls).toBe(1);
    s.advance(1);
    expect((await s.defaults.executionTerms(intent, "revolut")).maximum).toBe("25000000");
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
      registerPayeeDetails: async () => ({
        depositDetails: [],
        hashedOnchainIds: [`0x${"3".repeat(64)}`],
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
  });
  it("reads Seller Autopilot from Peer's public status, never from registration alone", async () => {
    const hash = `0x${"cd".repeat(32)}`;
    const statuses: string[] = [];
    let status: "active" | "missing" | "fail" = "missing";
    const chain = new MemoryPublicChain(),
      indexer = new MemoryPublicIndexer();
    indexer.templates = [
      templateDeposit("123", undefined, "venmo"),
      templateDeposit("124", undefined, "revolut"),
    ];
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
    s.indexer.templates = [
      templateDeposit("123", undefined, "venmo"),
      templateDeposit("124", undefined, "paypal"),
    ];
    expect((await s.defaults.reads.readiness(intent, "venmo")).sellerSetup).not.toBe("ready");
    // An identity rail this transport cannot attest is unavailable, not a setup step.
    expect(await s.defaults.reads.readiness(intent, "paypal")).toMatchObject({
      requiresIdentityAttestation: true,
      identityAttested: false,
      identitySetupAvailable: false,
    });
  });
});
