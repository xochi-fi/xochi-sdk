/** Held cash-outs on Base Sepolia, in a staging build only (item 719). */
import { encodeAbiParameters, encodeEventTopics, zeroAddress, type Address, type Hex } from "viem";
import { HELD_MOVE_7702_DELEGATES, TRUSTED_ERC20_PAYMASTERS } from "@xochi/client";
import { deriveStealthKeys } from "@xochi/signer";
import { getContracts, getGatingServiceAddress, getSpreadOracleConfig } from "@zkp2p/sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WidgetSettings } from "../../config.js";
import type { CashoutTerms } from "../../lib/heldMove/capabilities.js";
import { createHeldMoveClient } from "../../lib/heldMove/client.js";
import { privateDestination } from "../../lib/restealth.js";
import { heldMoveStub } from "../../test/heldMoveStub.js";

const HELD: Address = "0xa1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const OTHER: Address = "0x2222222222222222222222222222222222222222";
const ESCROW: Address = "0x1867ca7B74d3143b80fA74b93f0Ae51Ebacf19Bc";
const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const HASH: Hex = `0x${"33".repeat(32)}`;
const LIMITS: CashoutTerms = {
  apps: ["revolut"],
  minAmount: 1_000_000n,
  maxAmount: 500_000_000n,
  reserve: 100_000n,
  maxParts: 20,
  maxBelowReferenceBps: 200,
  maxAboveReferenceBps: 2000,
  usdFeedMaxStaleness: 90_000,
  maxFeeBps: 500,
  openMaxFee: 250_000n,
};

/** A fresh build with these settings. */
async function build(settings: Partial<WidgetSettings>) {
  vi.resetModules();
  const market = await import("../peer/cashoutMarket.js");
  const { configureWidget } = await import("../../config.js");
  configureWidget({
    apiUrl: "https://api.example.test",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
    depositAttestationSigner: "",
    ...settings,
  });
  return market;
}
const staging = async () => {
  await build({ deployment: "staging" });
  return import("./testnetPeer.js");
};

beforeEach(() => void vi.stubGlobal("fetch", vi.fn()));
afterEach(() => void vi.unstubAllGlobals());

it.each([{}, { deployment: "production" }, { peerEnvironment: "production" }] as const)(
  "sells only on Base, at Peer's own addresses, in a build with %o",
  async (settings) => {
    const { cashoutMarket, isCashoutUsdc } = await build(settings);
    const peer = getContracts(8453, "production").addresses;
    const market = cashoutMarket();
    expect(market.chainId).toBe(8453);
    expect(market.escrow.toLowerCase()).toBe(peer.escrowV2?.toLowerCase());
    expect(market.usdc.toLowerCase()).toBe(peer.usdc?.toLowerCase());
    expect(market.gatingService.toLowerCase()).toBe(
      getGatingServiceAddress(8453, "production").toLowerCase(),
    );
    expect(market.adapter.toLowerCase()).toBe(getSpreadOracleConfig("EUR")?.adapter.toLowerCase());
    expect(isCashoutUsdc({ chainId: 8453, token: BASE_USDC })).toBe(true);
    expect(isCashoutUsdc({ chainId: 84532, token: USDC })).toBe(false);
    const { createTestnetPeer } = await import("./testnetPeer.js");
    expect(() => createTestnetPeer({ publicClient: {} as never })).toThrow();
  },
);

it("sells only on Base Sepolia in a staging build", async () => {
  const { isCashoutUsdc } = await build({ deployment: "staging" });
  expect(isCashoutUsdc({ chainId: 84532, token: USDC })).toBe(true);
  expect(isCashoutUsdc({ chainId: 8453, token: BASE_USDC })).toBe(false);
  const { createPrivatePeer } = await import("./privateSale.js");
  expect(() => createPrivatePeer({ publicClient: {} as never })).toThrow();
});

/** What riddler-testnet serves of cash-outs (Riddler f62b2f1), and what production Riddler will. */
const SERVED = {
  84532: {
    escrow: "0x1867ca7b74d3143b80fa74b93f0ae51ebacf19bc",
    token: USDC,
    gatingService: zeroAddress,
    oracleAdapter: "0x43608d2ac2b25d58f16f7c113cc64e4de8567fb9",
    oracleFeeds: {
      USD: { address: "0xd30e2101a97dcbaebcbc04f14c3f624e67a35165", invert: false },
    },
  },
  8453: {
    escrow: "0x777777779d229cdf3110e9de47943791c26300ef",
    token: BASE_USDC,
    gatingService: "0x396d31055db28c0c6f36e8b36f18fe7227248a97",
    oracleAdapter: "0xfc81d1b5841e697973af3072fc8e03af76cb39ef",
    oracleFeeds: {
      USD: { address: "0x7e860098f58bbfc8648a4311b374b1d669a2bc6b", invert: false },
      EUR: { address: "0xc91d87e81fab8f93699ecf7ee9b44d11e1d53f0f", invert: true },
    },
  },
};
const caps = (heldCashoutMarkets?: unknown) => ({
  heldCashout: true,
  heldCashoutWithdraw: true,
  heldCashoutTerms: {
    apps: { venmo: ["USD"], revolut: ["USD"] },
    minAmount: "1000000",
    maxAmount: "1000000000",
    reserve: "100000",
    maxParts: 20,
    maxBelowReferenceBps: 200,
    maxAboveReferenceBps: 2000,
    usdFeedMaxStaleness: 90_000,
    rateModes: { USD: ["fixed"] },
    market: null,
    openMaxFeeUsd: "0.25",
    openMaxFee: null,
    maxFeeBps: 500,
  },
  heldCashoutWithdrawTerms: {
    maxFeeUsd: "0.25",
    maxFee: null,
    feeFloorUsd: "0.05",
    feeFloor: null,
    maxFeeBps: 500,
    reserve: "100000",
  },
  heldCashoutMarkets,
});

it.each([
  [84532, { deployment: "staging" }],
  [8453, {}],
] as const)("sells on %i only by the addresses pinned for it", async (chainId, settings) => {
  await build(settings);
  const { heldMoveFlags } = await import("../../lib/heldMove/capabilities.js");
  const flags = (markets?: unknown) => {
    const { heldCashout, heldCashoutWithdraw } = heldMoveFlags(caps(markets));
    return [heldCashout, heldCashoutWithdraw];
  };
  const served = SERVED[chainId];
  const but = (change: object) => ({ ...SERVED, [chainId]: { ...served, ...change } });
  expect(flags()).toEqual([true, true]);
  expect(flags(SERVED)).toEqual([true, true]);
  // Another escrow or token: neither. Another price source: an open sale can still come back.
  expect(flags(but({ escrow: OTHER }))).toEqual([false, false]);
  expect(flags(but({ token: OTHER }))).toEqual([false, false]);
  expect(flags(but({ oracleAdapter: OTHER }))).toEqual([false, true]);
  expect(flags(but({ gatingService: OTHER }))).toEqual([false, true]);
  for (const USD of [
    undefined,
    { address: OTHER, invert: false },
    { ...served.oracleFeeds.USD, invert: true },
  ])
    expect(flags(but({ oracleFeeds: { USD } }))).toEqual([false, true]);
  // This chain missing, or nothing readable.
  for (const markets of [{}, { 1: served }, "x", { [chainId]: null }])
    expect(flags(markets)).toEqual([false, false]);
});

it("never offers Venmo, whatever the server lists", async () => {
  await build({ deployment: "staging" });
  const { heldMoveFlags } = await import("../../lib/heldMove/capabilities.js");
  const { saleApps } = await import("../../pages/send/stealth/cashout/saleRows.js");
  const { createTestnetPeer } = await import("./testnetPeer.js");
  const { cashoutTerms } = heldMoveFlags(caps(SERVED));
  expect(cashoutTerms?.apps).toEqual(["venmo", "revolut"]);
  expect(saleApps(cashoutTerms)).toEqual(["revolut"]);
  expect(saleApps({ ...cashoutTerms!, apps: ["venmo"] })).toEqual([]);
  expect(saleApps({ ...cashoutTerms!, apps: ["venmo", "chime", "zelle", "revolut"] })).toEqual([
    "revolut",
    "zelle",
    "chime",
  ]);
  const peer = createTestnetPeer({ publicClient: chain().client });
  await expect(peer.terms(HELD, "venmo", "alice", 5_000_000n, cashoutTerms!)).rejects.toThrow(
    "capability_unavailable",
  );
});

it("prepares, checks and proves a sale on 84532 in a staging build", async () => {
  const { createTestnetPeer } = await staging();
  const { quoteCashout } = await import("../../lib/heldMove/cashout.js");
  const keys = deriveStealthKeys(`0x${"1b".repeat(65)}`);
  const row = {
    chainId: 84532,
    address: privateDestination(keys, OTHER).toLowerCase(),
    source: OTHER,
    token: USDC,
    amount: 20_000_000n,
  };
  const terms = await createTestnetPeer({ publicClient: chain().client }).terms(
    row.address as Address,
    "revolut",
    "alice",
    5_000_000n,
    LIMITS,
  );
  const stub = heldMoveStub({ balance: row.amount });
  const quote = (from: typeof row) =>
    quoteCashout(from, { kind: "open", terms, reserve: 100_000n }, keys, {
      client: createHeldMoveClient(stub.post),
      balance: async () => row.amount,
      blockNumber: async () => 50n,
      trustedDelegates: (chainId) => HELD_MOVE_7702_DELEGATES[chainId] ?? [],
      paymasters: (chainId) => TRUSTED_ERC20_PAYMASTERS[chainId] ?? [],
      now: () => 1_766_000_000_000,
      sleep: async () => undefined,
    });
  expect(await quote(row)).toMatchObject({ ok: true });
  expect(stub.requests.cashout).toMatchObject([{ chainId: 84532, token: USDC }]);
  expect(await quote({ ...row, chainId: 8453, token: BASE_USDC })).toMatchObject({ ok: false });
  expect(stub.requests.cashout).toHaveLength(1);
});

/** The test escrow with deposits 0 (another's) and 1 (ours), and the USDC/USD feed. */
function chain() {
  const state = {
    block: 100n,
    /** `depositCounter`. */
    opened: 2n,
    sale: { depositor: HELD as Address, left: 5_000_000n, held: 0n },
    events: {} as Record<string, { block: bigint; args: Record<string, bigint> }[]>,
  };
  const read = ({ functionName, args = [] }: { functionName: string; args?: unknown[] }) => {
    const ours = args[0] === 1n;
    const { depositor, left, held } = state.sale;
    switch (functionName) {
      case "validateConfig":
        return "0xd30e2101a97dcbaebcbc04f14c3f624e67a351650800";
      case "getRate":
        return [true, 999n * 10n ** 15n, BigInt(Math.floor(Date.now() / 1000) - 60)];
      case "depositCounter":
        return state.opened;
      case "getDeposit":
        return {
          depositor: ours ? depositor : OTHER,
          remainingDeposits: ours ? left : 9n,
          outstandingIntentAmount: ours ? held : 0n,
          acceptingIntents: left + held > 0n,
        };
      case "getDepositIntentHashes":
        return held > 0n ? [HASH] : [];
      case "getExpiredIntents":
        return [[], 0n];
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };
  const client = {
    readContract: async (call: Parameters<typeof read>[0]) => read(call),
    multicall: async ({ contracts }: { contracts: Parameters<typeof read>[0][] }) =>
      contracts.map(read),
    getBlockNumber: async () => state.block,
    getLogs: async (query: {
      address: string;
      event: { name: string };
      fromBlock: bigint;
      toBlock: bigint;
    }) => {
      expect(query.address).toBe(ESCROW);
      return (state.events[query.event.name] ?? []).filter(
        ({ block }) => query.fromBlock <= block && block <= query.toBlock,
      );
    },
    getTransactionReceipt: async () => {
      const abi = getContracts(8453, "production").abis.escrowV2!;
      const event = abi.find((e) => e.type === "event" && e.name === "DepositReceived") as never;
      const log = (address: Address, depositId: bigint, depositor: Address) => ({
        address,
        topics: encodeEventTopics({
          abi: [event],
          eventName: "DepositReceived",
          args: { depositId, depositor, token: USDC },
        } as never),
        data: encodeAbiParameters(
          [
            { type: "uint256" },
            { type: "tuple", components: [{ type: "uint256" }, { type: "uint256" }] },
            { type: "address" },
            { type: "address" },
          ],
          [5_000_000n, [1n, 2n], zeroAddress, zeroAddress],
        ),
      });
      return {
        status: "success",
        logs: [log(OTHER, 7n, HELD), log(ESCROW, 0n, OTHER), log(ESCROW, 1n, HELD)],
      };
    },
  };
  return { state, client: client as never };
}

it("prices a sale by the feed in USD, on the test escrow, and asks Peer nothing", async () => {
  const { createTestnetPeer } = await staging();
  const peer = createTestnetPeer({ publicClient: chain().client });
  const terms = await peer.terms(HELD, "revolut", "@Alice", 5_000_000n, LIMITS);
  expect(terms).toMatchObject({
    escrow: ESCROW,
    paymentMethod: "0x617f88ab82b5c1b014c539f7e75121427f0bb50a4c58b187a238531e7d58605d",
    gatingService: zeroAddress,
    currency: "0xc4ae21aac0c6549d71dd96035b7e0bdb6c79ebdba8891b666115bc976d16a29e",
    minConversionRate: 999n * 10n ** 15n,
    intentMin: 1_000_000n,
    intentMax: 5_000_000n,
    intentGuardian: zeroAddress,
  });
  // The name is on a public chain in no form that could be guessed.
  const again = await peer.terms(HELD, "revolut", "@Alice", 5_000_000n, LIMITS);
  expect(terms.payeeDetails).toMatch(/^0x[0-9a-f]{64}$/);
  expect(again.payeeDetails).not.toBe(terms.payeeDetails);
  await expect(peer.terms(HELD, "revolut", "a", 999_999n, LIMITS)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("finds our sale and follows it from the escrow until it closes", async () => {
  const { createTestnetPeer } = await staging();
  const { state, client } = chain();
  const peer = createTestnetPeer({ publicClient: client });
  const sale = { address: HELD.toLowerCase(), depositId: "1" };
  expect(await peer.opened(HELD, HASH)).toBe("1");
  expect(await peer.openSales([HELD])).toEqual([sale]);

  state.sale = { depositor: HELD, left: 3_000_000n, held: 2_000_000n };
  expect(await peer.facts(sale)).toEqual({
    remaining: "5000000",
    unmatched: "3000000",
    filled: "0",
    withdrawn: "0",
    swept: "0",
    activeIntents: 1,
    stopped: false,
    block: 100n,
  });

  // The buyer is paid out and the rest withdrawn; the escrow then forgets the deposit.
  state.block = 5_000n;
  state.sale = { depositor: zeroAddress, left: 0n, held: 0n };
  state.events = {
    DepositWithdrawn: [{ block: 4_000n, args: { amount: 2_999_999n } }],
    DustCollected: [{ block: 4_001n, args: { dustAmount: 1n } }],
  };
  const over = {
    remaining: "0",
    unmatched: "0",
    filled: "2000000",
    withdrawn: "2999999",
    swept: "1",
    activeIntents: 0,
    stopped: true,
    block: 5_000n,
  };
  expect(await peer.facts(sale)).toEqual(over);
  state.block = 5_010n;
  expect(await peer.facts(sale)).toEqual({ ...over, block: 5_010n });
  // A node behind has nothing new to say.
  state.block = 5_009n;
  await expect(peer.facts(sale)).rejects.toThrow("peer_in_doubt");
  expect(await peer.openSales([HELD])).toEqual([]);
  // A page that never saw the sale open knows only that it is over, and nothing from a node
  // that has not seen it open either.
  const fresh = () => createTestnetPeer({ publicClient: client }).facts(sale);
  const { salePhase } = await import("./escrowSales.js");
  expect(salePhase(await fresh())).toBe("returned");
  state.opened = 1n;
  await expect(fresh()).rejects.toThrow("peer_in_doubt");
  expect(fetch).not.toHaveBeenCalled();
});

it("misses no new sale to a node that is behind: it reads all at one block, or fails", async () => {
  const { createTestnetPeer } = await staging();
  const { client } = chain();
  const stub = client as Record<string, (call: never) => Promise<unknown>>;
  let height = 100n;
  /** A node asked for no block answers from before the sale opened. */
  const at = (name: string, before: unknown) => async (call: { blockNumber?: bigint }) => {
    if (call.blockNumber === undefined) return before;
    if (call.blockNumber > height) throw new Error("unknown block");
    return stub[name]!(call as never);
  };
  const behind = {
    ...stub,
    readContract: at("readContract", 1n),
    multicall: at("multicall", []),
  };
  const peer = createTestnetPeer({ publicClient: behind as never });
  expect(await peer.openSales([HELD])).toEqual([{ address: HELD.toLowerCase(), depositId: "1" }]);
  height = 99n;
  await expect(peer.openSales([HELD])).rejects.toThrow("unknown block");
});
