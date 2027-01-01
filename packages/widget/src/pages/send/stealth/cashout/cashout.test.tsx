// @vitest-environment jsdom

/**
 * Cash out from a held address, through the real Peer reads and SDK with the network
 * stubbed: every request Peer gets is recorded, so the connected wallet's absence is
 * checked on what actually leaves the page.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getContracts } from "@zkp2p/sdk";
import {
  concat,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeEventTopics,
  type AbiEvent,
  type Address,
  type Hex,
} from "viem";
import { deriveStealthKeys } from "@xochi/signer";
import type { HeldMoveFlags } from "../../../../lib/heldMove/capabilities.js";
import type { HeldPayment } from "../../../../lib/restealth.js";
import { privateDestination } from "../../../../lib/restealth.js";
import { isDust } from "../../../../lib/stealthSent.js";
import { createPrivatePeer } from "../../../../ramp/offramp/privateSale.js";
import { peerConfiguration } from "../../../../ramp/peer/discovery.js";
import { peerPayeeHash } from "../../../../ramp/peer/payeeHash.js";
import { CASHOUT_MARKETS } from "../../../../ramp/peer/cashoutMarket.js";
import { heldMoveStub, type StubOptions } from "../../../../test/heldMoveStub.js";
import { StealthFundsSend, type StealthFundsSendProps } from "../../StealthFundsSend.js";
import { CONFIRM_GUARD_MS } from "../HoldToSend.js";
import { heldId } from "../rows.js";
import { useSendMarks } from "../sendMarks.js";
import { useHeldSends } from "../useHeldSends.js";
import { useStealthSales } from "./useStealthSales.js";

const WALLET: Address = "0x7be4c09f000000000000000000000000d35a21c8";
const chain = vi.hoisted(() => ({ client: {} as Record<string, unknown> }));
const CONFIG = vi.hoisted(() => ({
  chains: [{ id: 8453, nativeCurrency: { symbol: "ETH", decimals: 18 } }],
}));
vi.mock("wagmi", () => ({
  useAccount: () => ({ isConnected: true, address: WALLET }),
  useConfig: () => CONFIG,
}));
vi.mock("@wagmi/core", () => ({ getPublicClient: () => chain.client }));
vi.mock("../../useSendRecipient.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../useSendRecipient.js")>()),
  useRecipientDeps: () => undefined,
}));

const SOURCE = "0x2222222222222222222222222222222222222222";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const HASH: Hex = `0x${"33".repeat(32)}`;
const keys = deriveStealthKeys(`0x${"1b".repeat(65)}`);
const held: HeldPayment = {
  chainId: 8453,
  address: privateDestination(keys, SOURCE).toLowerCase(),
  source: SOURCE,
  token: USDC,
  amount: 20_000_000n,
};
const config = peerConfiguration();
const contracts = getContracts(8453, "production");
const zero = "0x0000000000000000000000000000000000000000";
const OTHERS = { depositor: SOURCE, remainingDeposits: 9n, outstandingIntentAmount: 0n };
const ON: HeldMoveFlags = {
  heldMove: true,
  heldMoveAnnouncement: true,
  claimAnnouncement: true,
  heldCashout: true,
  heldCashoutWithdraw: true,
  cashoutTerms: {
    apps: ["venmo", "revolut", "zelle"],
    minAmount: 1_000_000n,
    maxAmount: 500_000_000n,
    reserve: 100_000n,
    maxParts: 20,
    maxBelowReferenceBps: 200,
    maxAboveReferenceBps: 2000,
    usdFeedMaxStaleness: 90_000,
    maxFeeBps: 500,
    openMaxFee: 250_000n,
  },
  withdrawTerms: { maxFeeBps: 500, feeFloor: 50_000n, reserve: 100_000n, maxFee: 250_000n },
};

/** Our sale, in the second call that reads all deposits. */
const FIRST = CASHOUT_MARKETS[8453].firstDeposit;
const SALE = FIRST + 1_003n;
/** The newest block a node that lags has. */
const BEHIND = 99_000n;

/** Base and Peer, with at most one sale: the held address's. */
class World {
  balance = held.amount;
  sale: { remaining: bigint; outstanding: bigint; stopped?: boolean } | null = null;
  /** What a Withdraw returned, and the block it did. */
  returned: { amount: bigint; block: bigint } | null = null;
  height = 100_000n;
  /** A node that does not have the newest block yet. */
  nodeLags = false;
  /** Chainlink through Peer's adapter: what a USDC is worth, and how old that is. */
  usdFeed = 10n ** 18n;
  feedAge = 60;
  feedValid = true;
  /** What the adapter makes of a feed's config, when not the right thing. */
  feedConfig: Hex | null = null;
  refuseName = false;
  /** Peer answers with another account's payout hash. */
  wrongPayee = false;
  /** The node refuses the read of all deposits. */
  scanDown = false;
  /** It finds the sale but refuses its details. */
  factsDown = false;
  /** The first deposit ids of the calls that read all deposits. */
  scans: bigint[] = [];
  nonce = 0n;
  /** Finality trails the latest block. */
  finalTime = 0;
  /** The block our sale opened in. */
  openedAt = 100_010n;
  logQueries: { args: unknown; fromBlock: bigint; toBlock: bigint }[] = [];
  requests: { url: string; headers: string; body: string }[] = [];

  open(amount = 19_650_000n) {
    this.sale = { remaining: amount, outstanding: 0n };
    this.balance = 346_000n;
  }
  withdraw() {
    const { remaining, outstanding } = this.sale!;
    this.balance += remaining - 5_000n;
    this.sale = { remaining: 0n, outstanding, stopped: true };
    this.returned = { amount: remaining, block: ++this.height };
  }
  /** Balances before the last ones, each with the last block it held at. */
  past: { until: bigint; balance: bigint }[] = [];
  /** Money comes in, or a Send takes it away. */
  hold(balance: bigint) {
    this.past.push({ until: this.height++, balance: this.balance });
    this.balance = balance;
  }
  /** A buyer takes and pays for a part. */
  sell(amount: bigint) {
    this.sale = { ...this.sale!, remaining: this.sale!.remaining - amount };
    this.height++;
  }
  /** The escrow forgets a deposit once it is empty. */
  get deposit() {
    const { remaining, outstanding } = this.sale ?? { remaining: 0n, outstanding: 0n };
    return {
      depositor: remaining + outstanding > 0n ? held.address : zero,
      remainingDeposits: remaining,
      outstandingIntentAmount: outstanding,
      acceptingIntents: remaining + outstanding > 0n && !this.sale?.stopped,
    };
  }

  client = {
    request: async () => {
      throw new Error("unexpected rpc");
    },
    getChainId: async () => 8453,
    getBlockNumber: async () => this.height,
    getBlock: async ({ blockTag }: { blockTag?: string } = {}) =>
      blockTag === "finalized"
        ? { number: 100_400n, timestamp: BigInt(this.finalTime) }
        : { number: this.nodeLags ? BEHIND : 101_000n, timestamp: 2n ** 40n },
    multicall: async ({ contracts }: { contracts: { args: readonly [bigint] }[] }) => {
      this.scans.push(contracts[0]!.args[0]);
      if (this.scanDown) throw new Error("down");
      return contracts.map(({ args }) => (args[0] === SALE ? this.deposit : OTHERS));
    },
    getLogs: async ({
      event,
      ...query
    }: (typeof this.logQueries)[number] & { event: { name: string } }) => {
      if (event.name !== "DepositReceived") {
        const { amount, block } = this.returned ?? { amount: 0n, block: 0n };
        const has = query.fromBlock <= block && block <= query.toBlock;
        return event.name === "DepositWithdrawn" && has ? [{ args: { amount } }] : [];
      }
      this.logQueries.push(query);
      const inside = query.fromBlock <= this.openedAt && this.openedAt <= query.toBlock;
      return this.sale && inside ? [{ args: { depositId: SALE } }] : [];
    },
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      const event = contracts.abis.escrowV2!.find(
        (e) => e.type === "event" && e.name === "DepositReceived",
      ) as AbiEvent;
      return {
        status: "success",
        blockNumber: 90n,
        transactionHash: hash,
        logs: [
          {
            address: config.escrow,
            topics: encodeEventTopics({
              abi: [event],
              eventName: "DepositReceived",
              args: { depositId: SALE, depositor: held.address, token: USDC },
            }),
            data: encodeAbiParameters(
              event.inputs.filter((input) => !input.indexed),
              [19_650_000n, { min: 1n, max: 2n }, zero, zero],
            ),
          },
        ],
      };
    },
    readContract: async ({
      functionName,
      address,
      args,
      blockNumber,
    }: {
      functionName: string;
      address: string;
      args: readonly unknown[];
      blockNumber?: bigint;
    }) => {
      if (address === CASHOUT_MARKETS[8453].adapter) {
        const config = args[0] as Hex;
        if (functionName === "validateConfig") {
          const [feed, invert] = decodeAbiParameters(
            [{ type: "address" }, { type: "bool" }],
            config,
          );
          return this.feedConfig ?? concat([feed, "0x08", invert ? "0x01" : "0x00"]);
        }
        const updated = BigInt(Math.floor(Date.now() / 1000) - this.feedAge);
        return [this.feedValid, this.usdFeed, updated];
      }
      if (functionName === "getDeposit" && this.factsDown) throw new Error("refused");
      if (functionName === "balanceOf" && this.nodeLags && blockNumber !== BEHIND)
        throw new Error("unknown block");
      const then = this.past.find(({ until }) => blockNumber !== undefined && blockNumber <= until);
      const answers: Record<string, unknown> = {
        paused: false,
        balanceOf: then?.balance ?? this.balance,
        getNonce: this.nonce,
        depositCounter: SALE + 1n,
        getDeposit: this.deposit,
        getDepositIntentHashes: this.sale?.outstanding ? [HASH] : [],
        getExpiredIntents: [[], 0n],
      };
      if (!(functionName in answers)) throw new Error(`unexpected read ${functionName}`);
      return answers[functionName];
    },
  };

  fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = String(init?.body ?? "");
    this.requests.push({
      url,
      body,
      headers: JSON.stringify([...new Headers(init?.headers).entries()]),
    });
    if (url.endsWith("/v2/makers/create"))
      return this.refuseName
        ? Response.json({ success: false, message: "not found" }, { status: 400 })
        : Response.json({ success: true, responseObject: { hashedOnchainId: this.payee(body) } });
    throw new Error(`unexpected request ${url}`);
  };

  /** Peer hashes a Revolut tag as sent; its rule for the others is not public. */
  payee(body: string): Hex {
    const { offchainId } = JSON.parse(body) as { offchainId?: string };
    return this.wrongPayee || !offchainId ? HASH : (peerPayeeHash(offchainId) as Hex);
  }
}

let world: World;
const authority = {};
const getHeldKeys = () => keys;

function Page({
  claim,
  flags,
  readFlags,
  heldPost,
}: Pick<StealthFundsSendProps, "claim" | "flags" | "readFlags" | "heldPost">) {
  const marks = useSendMarks();
  const sales = useStealthSales({
    authority: claim.authority,
    moved: claim.moved,
    watching: true,
  });
  useHeldSends({ ...claim, sales, flags: flags!, marks, watching: false });
  return (
    <StealthFundsSend
      claim={claim}
      scan={() => undefined}
      scanning={false}
      flags={flags}
      {...(readFlags && { readFlags })}
      heldPost={heldPost}
      sales={sales}
      marks={marks}
    />
  );
}

function mount({
  stub = {},
  rows = { held: [held], moved: [] as HeldPayment[] },
  flags = ON,
  readFlags,
}: {
  stub?: Partial<StubOptions>;
  rows?: { held: HeldPayment[]; moved: HeldPayment[] };
  flags?: HeldMoveFlags;
  readFlags?: () => Promise<HeldMoveFlags>;
} = {}) {
  const riddler = heldMoveStub({
    balance: held.amount,
    remaining: 19_650_000n,
    validUntil: Math.floor(Date.now() / 1000) + 300,
    ...stub,
    serveSubmit: (attempt) => {
      const served = stub.serveSubmit?.(attempt);
      if (served) return served;
      if (riddler.requests.cashout.at(-1)?.action === "withdraw") world.withdraw();
      else world.open();
      return undefined;
    },
  });
  const claim = {
    ...rows,
    payments: [],
    settledPayments: new Set(),
    arriving: [],
    getHeldKeys,
    authority,
    keysReady: true,
    hasScanned: true,
    scanError: null,
    preparePayout: vi.fn(),
    confirmPayout: vi.fn(),
    discardPayout: vi.fn(),
  } as unknown as StealthFundsSendProps["claim"];
  const page = (scanned = rows) => (
    <Page
      claim={{ ...claim, ...scanned }}
      flags={flags}
      {...(readFlags && { readFlags })}
      heldPost={riddler.post}
    />
  );
  const view = render(page());
  return { riddler, view, rescan: (next: typeof rows) => view.rerender(page(next)) };
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** The screen-reader path of Hold: a tap, then the confirm button past its guard. */
const confirm = async (hold: string, label: string) => {
  vi.spyOn(performance, "now").mockReturnValue(1_000);
  press(hold);
  vi.spyOn(performance, "now").mockReturnValue(1_001 + CONFIRM_GUARD_MS);
  await act(async () => press(label));
};
async function review(name = "@Alice") {
  press("Cash out 20 USDC, Base");
  press("Revolut");
  fireEvent.change(screen.getByRole("textbox", { name: "Revolut tag" }), {
    target: { value: name },
  });
  press("Continue");
  await screen.findByRole("button", { name: "Hold to cash out" });
}
const stored = () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
const holds = (text: string, address: string) =>
  text.toLowerCase().includes(address.slice(2).toLowerCase());

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  world = new World();
  chain.client = world.client;
  vi.stubGlobal("fetch", world.fetch);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("cash out", () => {
  it("sells from the private address, and Peer never sees the connected wallet", async () => {
    const { riddler } = mount();
    await review();
    expect(screen.getByText("0.01 USDC")).toBeTruthy();
    expect(screen.getByText("0.34 USDC")).toBeTruthy();
    expect(screen.getByText("≈ 19.65 USD")).toBeTruthy();
    expect(screen.getByText("Buyer sees your name, tied to this payment.")).toBeTruthy();
    expect(screen.getByText("All sales to this account are publicly linked.")).toBeTruthy();
    expect(screen.getByText("Tip: use a payout account only for private sales.")).toBeTruthy();
    expect(riddler.requests.submit).toEqual([]);
    await confirm("Hold to cash out", "Cash out");
    expect(await screen.findByText("Finding a buyer")).toBeTruthy();

    const names = world.requests.filter((r) => r.url.endsWith("/v2/makers/create"));
    expect(names).toHaveLength(1);
    expect(names[0]!.body).toContain('"alice"');
    // Peer's server, this device's storage and Riddler's request.
    for (const { url, headers, body } of world.requests)
      expect(holds(url + headers + body, WALLET), url).toBe(false);
    expect(holds(stored(), WALLET)).toBe(false);
    expect(holds(stored(), held.address)).toBe(false);
    expect(holds(JSON.stringify(riddler.requests), WALLET)).toBe(false);
    // Riddler gets the payout hash, never the name.
    expect(JSON.stringify(riddler.requests).toLowerCase()).not.toContain("alice");
    // Peer's index is not asked at all.
    expect(world.requests).toEqual(names);

    press("Back");
    expect(screen.getByRole("button", { name: "View 19.65 USDC, Base" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
  });

  it.each([
    ["elsewhere", true],
    ["not_seen", false],
    ["unknown", false],
    ["another_value", false],
    [7, false],
    [undefined, false],
  ])("marks the linked line only for payeeSeen %s, and never holds the sale", async (seen, lit) => {
    const { riddler, view } = mount({ stub: { serve: (body) => ({ ...body, payeeSeen: seen }) } });
    await review();
    const lines = [...view.container.querySelectorAll(".stealth-send__warnings > p")];
    expect(lines.map((line) => [line.textContent, line.className])).toEqual([
      ["Buyer sees your name, tied to this payment.", ""],
      ["All sales to this account are publicly linked.", lit ? "stealth-send__linked" : ""],
      ["Tip: use a payout account only for private sales.", ""],
    ]);
    await confirm("Hold to cash out", "Cash out");
    expect(await screen.findByText("Finding a buyer")).toBeTruthy();
    expect(riddler.requests.submit).toHaveLength(1);
  });

  it("shows no Venmo tile while the server lists it", () => {
    expect(ON.cashoutTerms!.apps).toContain("venmo");
    mount();
    press("Cash out 20 USDC, Base");
    expect(screen.getByRole("button", { name: "Revolut" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /venmo/i })).toBeNull();
  });

  it("finds an open sale with nothing stored, and Withdraw brings Send back", async () => {
    world.open();
    const row = { ...held, amount: world.balance };
    const { riddler } = mount({ rows: { held: [row], moved: [row] }, stub: { feeCap: 5_000n } });
    fireEvent.click(await screen.findByRole("button", { name: "View 19.65 USDC, Base" }));
    // What opening left behind is not a payment of its own.
    press("Withdraw");
    expect(await screen.findByText("19.645 USDC")).toBeTruthy();
    expect(riddler.requests.cashout).toMatchObject([
      { action: "withdraw", depositId: String(SALE) },
    ]);
    await act(async () => press("Withdraw"));
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent",
      expect.stringContaining("Withdrawn"),
    );
    press("Done");
    expect(screen.getByRole("button", { name: "Send 19.991 USDC, Base" })).toBeTruthy();
    expect(screen.queryByText(/Selling/)).toBeNull();
  });

  it("finds a sale whose address is empty", async () => {
    world.open();
    world.balance = 0n;
    mount({ rows: { held: [], moved: [{ ...held, amount: 0n }] } });
    expect(await screen.findByRole("button", { name: "View 19.65 USDC, Base" })).toBeTruthy();
  });

  it("only closes the sale to new buyers while one holds all of it", async () => {
    world.open();
    world.sale = { remaining: 0n, outstanding: 19_650_000n };
    mount({ rows: { held: [], moved: [{ ...held, amount: 0n }] } });
    fireEvent.click(await screen.findByRole("button", { name: "View 19.65 USDC, Base" }));
    expect(screen.getByText("Buyer is paying you")).toBeTruthy();
    press("Stop selling");
    expect(await screen.findByText("0.01 USDC")).toBeTruthy();
    expect(screen.queryByText("Returns")).toBeNull();
    await act(async () => press("Stop selling"));
    expect(await screen.findByText("Buyer is paying you")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop selling" })).toBeNull();
  });

  it("shows a sale but takes no Withdraw while the server has it off", async () => {
    world.open();
    mount({
      rows: { held: [], moved: [{ ...held, amount: 0n }] },
      flags: { ...ON, heldCashoutWithdraw: false, withdrawTerms: null },
    });
    fireEvent.click(await screen.findByRole("button", { name: "View 19.65 USDC, Base" }));
    expect(screen.getByText("Try later.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });

  const empty = { held: [], moved: [{ ...held, amount: 0n }] };
  const openSale = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "View 19.65 USDC, Base" }));
  };

  it("finds a sale with no request to Peer, by reading every deposit since the pinned one", async () => {
    world.open();
    mount({ rows: empty });
    await openSale();
    expect(world.scans).toEqual([FIRST, FIRST + 1_000n]);
    expect(world.requests).toEqual([]);
  });

  it("asks Peer nothing and says nothing for someone who never sold", async () => {
    const { view } = mount({ rows: { held: [held], moved: [{ ...held, amount: 0n }] } });
    await waitFor(() => expect(world.scans).toHaveLength(2));
    await act(async () => undefined);
    expect(view.container.textContent).not.toMatch(/Sales not checked|Selling/);
    cleanup();
    // Nothing ever left a private address: the escrow is not read either.
    world.scanDown = true;
    const { view: fresh } = mount();
    await act(async () => undefined);
    expect(fresh.container.textContent).not.toContain("Sales not checked.");
    expect(world.scans).toHaveLength(2);
    expect(world.requests).toEqual([]);
  });

  it("shows only what is left of a partly sold sale after a reload", async () => {
    world.open();
    world.sale = { remaining: 5_000_000n, outstanding: 0n };
    mount({ rows: empty });
    fireEvent.click(await screen.findByRole("button", { name: "View 5 USDC, Base" }));
    expect(screen.getByText("Finding a buyer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
  });

  it("says when sales could not be read, and reads them again", async () => {
    world.open();
    world.scanDown = true;
    mount({ rows: empty });
    await screen.findByText("Sales not checked.");
    world.scanDown = false;
    press("Try again");
    expect(await screen.findByRole("button", { name: "View 19.65 USDC, Base" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Sales not checked.")).toBeNull());
  });

  it("brings back the money of a sale withdrawn elsewhere once the node has it", async () => {
    world.open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount({ rows: empty });
    await screen.findByRole("button", { name: "View 19.65 USDC, Base" });
    world.withdraw();
    world.nodeLags = true;
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
    world.nodeLags = false;
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByRole("button", { name: "Send 19.991 USDC, Base" })).toBeTruthy();
    expect(screen.queryByText(/Selling/)).toBeNull();
  });

  const leftBehind = () => {
    const row = { ...held, amount: 346_000n };
    return { held: [row], moved: [row] };
  };

  it.each([
    ["sold in part", false],
    ["sold in part, after a new scan", true],
  ])("shows what a Withdraw this page did not see brought back: %s", async (_name, again) => {
    world.open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { view, rescan } = mount({ rows: leftBehind() });
    await screen.findByRole("button", { name: "View 19.65 USDC, Base" });
    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
    if (again) rescan(leftBehind());
    world.sell(5_000_000n);
    world.withdraw();
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(screen.getByRole("button", { name: "Send 14.991 USDC, Base" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "View 5 USDC, Base" })).toBeTruthy();
    expect(view.container.textContent).toContain("Sold");
    expect(view.container.textContent).not.toContain("0.346");
  });

  it("shows what came back while a buyer still holds the rest of the sale", async () => {
    world.open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount({ rows: leftBehind() });
    await screen.findByRole("button", { name: "View 19.65 USDC, Base" });
    world.sale = { remaining: 14_650_000n, outstanding: 5_000_000n };
    world.withdraw();
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(screen.getByRole("button", { name: "View 5 USDC, Base" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send 14.991 USDC, Base" })).toBeTruthy();
  });

  it.each([
    ["sent away since", 0n, 0n],
    ["sent away since, with a buyer still holding 5", 5_000_000n, 0n],
    ["joined by more since", null, 25_000_000n],
  ])("keeps the balance a new scan found, when what came back was %s", async (_n, left, now) => {
    world.open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rescan } = mount({ rows: leftBehind() });
    await screen.findByRole("button", { name: "View 19.65 USDC, Base" });
    if (left === null) world.sell(19_650_000n);
    else {
      if (left === 0n) world.sell(5_000_000n);
      else world.sale = { remaining: 14_650_000n, outstanding: left };
      world.withdraw();
    }
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    const before = left === null ? "0.346" : "14.991";
    expect(screen.getByRole("button", { name: `Send ${before} USDC, Base` })).toBeTruthy();
    world.hold(now);
    const row = { ...held, amount: now };
    rescan({ held: now > 0n ? [row] : [], moved: [row] });
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? "");
    expect(names.filter((name) => name.startsWith("Send"))).toEqual(
      now > 0n ? ["Send 25 USDC, Base"] : [],
    );
  });

  it("heads Cash out with the balance it sells from, not the one scanned", async () => {
    world.balance = 14_991_000n;
    const { riddler } = mount({ rows: leftBehind(), stub: { balance: world.balance } });
    fireEvent.click(await screen.findByRole("button", { name: "Cash out 0.346 USDC, Base" }));
    press("Revolut");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "alice" } });
    press("Continue");
    await screen.findByRole("button", { name: "Hold to cash out" });
    expect(riddler.requests.cashout).toMatchObject([{ sale: { amount: "14641000" } }]);
    expect(screen.getByRole("heading").textContent).toMatch(/Cash out.*14\.991 USDC/);
  });

  it.each([
    ["with", ON],
    ["without", { ...ON, heldCashout: false, cashoutTerms: null }],
  ])("keeps what Stop selling needs out of the list %s limits served", async (_name, flags) => {
    world.open();
    const { view } = mount({ rows: leftBehind(), flags });
    await screen.findByRole("button", { name: "View 19.65 USDC, Base" });
    expect(view.container.textContent).not.toContain("0.346");
    expect(screen.queryByRole("button", { name: /^(Send|Cash out)/ })).toBeNull();
  });

  const noCashOut = { heldCashout: false, cashoutTerms: null };
  const noWithdraw = { ...noCashOut, heldCashoutWithdraw: false, withdrawTerms: null };
  const beside = (amount = 5_340_000n) => {
    world.balance = amount;
    const row = { ...held, amount };
    return { held: [row], moved: [row] };
  };

  it.each([
    ["on", ON],
    ["off", { ...ON, ...noCashOut, ...noWithdraw }],
    ["off, with Withdraw on", { ...ON, ...noCashOut }],
  ])("offers Send while the search runs and once it is refused, Cash out %s", async (on, flags) => {
    world.scanDown = true;
    const { riddler, view } = mount({
      rows: beside(),
      flags,
      stub: { balance: 5_340_000n },
    });
    const send = { name: "Send 5.34 USDC, Base" };
    expect(screen.getByRole("button", send)).toBeTruthy();
    expect(cashOutButton()).toBeNull();
    await screen.findByText("Sales not checked.");
    expect(screen.getByRole("button", send)).toBeTruthy();
    expect(cashOutButton()).toBeNull();
    press(send.name);
    press("My wallet");
    await screen.findByRole("button", { name: "Hold to send" });
    await confirm("Hold to send", "Send");
    await waitFor(() => expect(riddler.requests.submit).toHaveLength(1));
    if (on !== "on") return;
    // Cash out waits for a search that finds no sale.
    view.unmount();
    localStorage.clear();
    mount({ rows: beside(), flags });
    await screen.findByText("Sales not checked.");
    world.sale = null;
    world.scanDown = false;
    press("Try again");
    expect(await screen.findByRole("button", { name: "Cash out 5.34 USDC, Base" })).toBeTruthy();
  });

  it.each([5_340_000n, 346_000n])(
    "offers Send of %i beside an open sale while no Withdraw is offered",
    async (amount) => {
      world.open();
      const { view } = mount({ rows: beside(amount), flags: { ...ON, ...noWithdraw } });
      await screen.findByRole("button", { name: "View 19.65 USDC, Base" });
      expect(screen.getByRole("button", { name: /^Send (5\.34|0\.346) USDC, Base$/ })).toBeTruthy();
      expect(view.container.textContent).not.toContain("first");
    },
  );

  it("says Try later, not Stop selling first, while the server takes no Send at all", async () => {
    world.open();
    const { view } = mount({ rows: beside(), flags: { ...ON, heldMove: false } });
    await screen.findByRole("button", { name: "View 19.65 USDC, Base" });
    expect(view.container.textContent).toMatch(/5\.34 USDCBaseTry later\.$/);
  });

  it("does not sign a Send reviewed before the address was seen to have a sale", async () => {
    const row = { ...held, amount: 5_340_000n };
    world.balance = row.amount;
    const { riddler, rescan } = mount({
      rows: { held: [row], moved: [] },
      stub: { balance: row.amount },
    });
    press("Send 5.34 USDC, Base");
    press("My wallet");
    await screen.findByRole("button", { name: "Hold to send" });
    world.sale = { remaining: 14_641_000n, outstanding: 0n };
    rescan({ held: [row], moved: [row] });
    await waitFor(() => expect(world.scans).toHaveLength(2));
    // Its details too: only a sale known to be open stops a Send.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    await confirm("Hold to send", "Send");
    expect(await screen.findByRole("button", { name: "View 14.641 USDC, Base" })).toBeTruthy();
    expect(riddler.requests.submit).toEqual([]);
  });

  it("lists returned USDC beside a second, larger sale, to send once that one stops", async () => {
    world.open(14_641_000n);
    world.balance = 5_340_000n;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const row = { ...held, amount: world.balance };
    mount({ rows: { held: [row], moved: [row] } });
    expect(await screen.findByRole("button", { name: "View 14.641 USDC, Base" })).toBeTruthy();
    // A Send moves all of it, with what stopping the second sale would cost.
    expect(screen.getByText("5.34 USDC")).toBeTruthy();
    expect(screen.getByText("Base · Stop selling first.")).toBeTruthy();
    expect(screen.queryByText("Try later.")).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Send|Cash out)/ })).toBeNull();
    world.sale = { remaining: 0n, outstanding: 5_000_000n, stopped: true };
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(screen.getByRole("button", { name: "Send 5.34 USDC, Base" })).toBeTruthy();
  });

  it("says a sale is not checked while its details can't be read, and names no amount", async () => {
    world.sale = { remaining: 0n, outstanding: 15_000_000n, stopped: true };
    world.factsDown = true;
    const row = { ...held, amount: 4_990_000n };
    world.balance = row.amount;
    const { view } = mount({ rows: { held: [row], moved: [row] } });
    await screen.findByText("Sales not checked.");
    // Listed, as its own screen has it. Not known to be open, so it holds no Send, only Cash out.
    expect(view.container.textContent).toMatch(/Base · SellingView.*4\.99 USDCBaseSend/);
    expect(cashOutButton()).toBeNull();
    world.factsDown = false;
    press("Try again");
    expect(await screen.findByRole("button", { name: "View 15 USDC, Base" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send 4.99 USDC, Base" })).toBeTruthy();
    expect(screen.queryByText("Sales not checked.")).toBeNull();
  });

  it("heads a sale just opened with no amount until its details are read", async () => {
    world.factsDown = true;
    mount();
    await review();
    await confirm("Hold to cash out", "Cash out");
    const title = await screen.findByRole("heading", { name: /^Selling/ });
    expect(title.textContent).not.toMatch(/\d/);
    // Nor in the list, where what it left behind is not offered.
    press("Back");
    expect(screen.getByRole("button", { name: "View USDC, Base" })).toBeTruthy();
    expect(screen.getByRole("list").textContent).toBe("Base · SellingView");
  });

  it("signs nothing when Peer answers another account's payout hash for a Revolut tag", async () => {
    world.wrongPayee = true;
    const { riddler } = mount();
    press("Cash out 20 USDC, Base");
    press("Revolut");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "alice" } });
    press("Continue");
    expect(await screen.findByText("Name not found.")).toBeTruthy();
    expect(riddler.requests.cashout).toEqual([]);
    // No rule is known for Zelle's, as in the public Cash out.
    const peer = createPrivatePeer({ publicClient: world.client as never });
    const terms = (app: string, name: string) =>
      peer.terms(held.address as Address, app, name, 19_650_000n, ON.cashoutTerms!);
    expect(await terms("zelle", "a@b.co")).toMatchObject({ payeeDetails: HASH });
    await expect(terms("revolut", "alice")).rejects.toThrow();
    world.wrongPayee = false;
    expect(await terms("revolut", "@Alice")).toMatchObject({
      payeeDetails: "0x9c0257114eb9399a2985f8e75dad7600c5d89fe3824ffa99ec1c3eb8bf3b0501",
    });
  });

  it("signs nothing when Peer refuses the name or USDC is far from a dollar", async () => {
    world.refuseName = true;
    const { riddler } = mount();
    press("Cash out 20 USDC, Base");
    press("Revolut");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "nobody" } });
    press("Continue");
    expect(await screen.findByText("Name not found.")).toBeTruthy();
    world.refuseName = false;
    world.usdFeed = 5n * 10n ** 17n;
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "alice" } });
    press("Continue");
    expect(await screen.findByText("Try later.")).toBeTruthy();
    expect(riddler.requests.cashout).toEqual([]);
  });

  it("keeps the payment when the sale could not open", async () => {
    mount({
      stub: { serveSubmit: () => ({ status: 422, body: { error_category: "rate_limited" } }) },
    });
    await review();
    await confirm("Hold to cash out", "Cash out");
    expect(await screen.findByText("Your payment is still here.")).toBeTruthy();
    press("Try again");
    expect(screen.getByRole("textbox", { name: "Revolut tag" })).toHaveProperty("value", "@Alice");
  });

  const gone = { status: 410, body: { error_category: "prepare_expired" } };
  const signedThenGone = async () => {
    const until = Math.floor(Date.now() / 1000) + 300;
    world.finalTime = until - 300;
    const { riddler } = mount({ stub: { validUntil: until, serveSubmit: () => gone } });
    await review();
    await confirm("Hold to cash out", "Cash out");
    expect(await screen.findByText("Don't cash out again.")).toBeTruthy();
    return { riddler, until };
  };
  const cashOutButton = () => screen.queryByRole("button", { name: /^Cash out/ });

  const ranges = () => world.logQueries.map(({ fromBlock, toBlock }) => [fromBlock, toBlock]);

  it("offers no second cash-out after a 410 on a moved nonce or balance", async () => {
    const { riddler } = await signedThenGone();
    world.nonce = 1n;
    world.balance += 5n;
    press("Back");
    // Looked for the sale, found none, and still waits.
    await waitFor(() => expect(ranges()).toEqual([[100_000n, 101_000n]]));
    await act(async () => undefined);
    expect(screen.getByText("Sending")).toBeTruthy();
    expect(cashOutButton()).toBeNull();
    expect(riddler.requests.cashout).toHaveLength(1);
  });

  it("offers it again at once after a 410 that says it was not sent, with no search", async () => {
    const unsent = {
      status: 410,
      body: { error_category: "prepare_expired", details: { sent: false } },
    };
    const { riddler } = mount({
      stub: { serveSubmit: (attempt) => (attempt === 0 ? unsent : undefined) },
    });
    await review();
    await confirm("Hold to cash out", "Cash out");
    expect(await screen.findByText("Your payment is still here.")).toBeTruthy();
    expect(screen.queryByText("Don't cash out again.")).toBeNull();
    press("Back");
    await waitFor(() => expect(cashOutButton()).toBeTruthy());
    expect(ranges()).toEqual([]);
    expect(riddler.requests.cashout).toHaveLength(1);
  });

  it("offers it again once a final block is past its end and no sale opened by then", async () => {
    const { until } = await signedThenGone();
    world.finalTime = until + 1;
    press("Back");
    await waitFor(() => expect(cashOutButton()).toBeTruthy());
    expect(ranges()).toEqual([[100_000n, 100_400n]]);
  });

  it.each(["early", "final"])("finds the sale a 410 hid (%s)", async (when) => {
    const { until } = await signedThenGone();
    world.open();
    if (when === "early") world.nonce = 1n;
    else world.finalTime = until + 1;
    press("Back");
    expect(await screen.findByRole("button", { name: "View 19.65 USDC, Base" })).toBeTruthy();
    expect(cashOutButton()).toBeNull();
    for (const { args } of world.logQueries) expect(args).toEqual({ depositor: held.address });
    // Once final, what the open left behind is marked as that, and no more than that.
    const dust = (amount: bigint) => isDust(heldId(held), undefined, amount);
    expect([dust(world.balance), dust(held.amount)]).toEqual([when === "final", false]);
  });

  it.each(["early", "final"])(
    "shows the money of a sale withdrawn before this page ever read it (%s)",
    async (when) => {
      const { until } = await signedThenGone();
      world.open();
      world.withdraw();
      world.nonce = 1n;
      if (when === "final") world.finalTime = until + 1;
      cleanup();
      const row = { ...held, amount: world.balance };
      const { view } = mount({ rows: { held: [row], moved: [row] } });
      await waitFor(() => expect(ranges()).toHaveLength(1));
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(view.container.textContent).toContain("19.991");
      expect(view.container.textContent).not.toMatch(/Selling|Sold/);
      // The mark still waits for its own proof.
      expect(screen.queryByText("Sending") !== null).toBe(when === "early");
      expect(screen.queryByRole("button", { name: "Send 19.991 USDC, Base" }) !== null).toBe(
        when === "final",
      );
    },
  );

  const withdrawing = async (stub: Partial<StubOptions>) => {
    world.open();
    const { riddler, view } = mount({
      rows: { held: [], moved: [{ ...held, amount: 0n }] },
      stub,
    });
    fireEvent.click(await screen.findByRole("button", { name: "View 19.65 USDC, Base" }));
    press("Withdraw");
    await screen.findByText("19.64 USDC");
    await act(async () => press("Withdraw"));
    return { riddler, view };
  };

  it("prepares and signs a Withdraw again on a 410, sent before or not", async () => {
    const answers = [
      gone,
      { status: 503, body: { error_category: "claim_service_unavailable", retryAfter: 0 } },
      gone,
    ];
    const { riddler } = await withdrawing({ serveSubmit: (attempt) => answers[attempt] });
    expect(await screen.findByText("Withdrawn", { exact: false })).toBeTruthy();
    expect(riddler.requests.cashout).toHaveLength(3);
    expect(riddler.requests.submit).toHaveLength(4);
    expect(screen.queryByText("Not withdrawn")).toBeNull();
  });

  it("goes back to the sale, not to a failure, when a Withdraw keeps getting a 410", async () => {
    const { riddler, view } = await withdrawing({ serveSubmit: () => gone });
    expect(await screen.findByRole("button", { name: "Withdraw" })).toBeTruthy();
    expect(riddler.requests.cashout).toHaveLength(3);
    expect(riddler.requests.submit).toHaveLength(3);
    expect(view.container.textContent).not.toContain("Not withdrawn");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["Amount too high.", { maxAmount: 19_000_000n }],
    ["Too small", { minAmount: 19_650_001n }],
  ])("offers only the server's apps, and says %s before Peer", async (words, limit) => {
    mount({ flags: { ...ON, cashoutTerms: { ...ON.cashoutTerms!, ...limit } } });
    press("Cash out 20 USDC, Base");
    expect(screen.queryByRole("button", { name: "Chime" })).toBeNull();
    press("Zelle");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "a@b.co" } });
    press("Continue");
    expect(await screen.findByText(words)).toBeTruthy();
    expect(world.requests.filter(({ url }) => url.endsWith("/v2/makers/create"))).toEqual([]);
  });

  it.each([
    [9_700n, { maxBelowReferenceBps: 300 }],
    [12_500n, { maxAboveReferenceBps: 2500 }],
  ])(
    "sells at a dollar, %i bps of what a USDC is worth, only in the server's band",
    async (bps, wider) => {
      world.usdFeed = 10n ** 22n / bps;
      const { view } = mount();
      press("Cash out 20 USDC, Base");
      press("Revolut");
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "alice" } });
      press("Continue");
      expect(await screen.findByText("Try later.")).toBeTruthy();
      view.unmount();
      mount({ flags: { ...ON, cashoutTerms: { ...ON.cashoutTerms!, ...wider } } });
      await review();
    },
  );

  it.each([
    ["too old", { feedAge: 90_100 }],
    ["from the future", { feedAge: -60 }],
    ["invalid", { feedValid: false }],
    ["another feed's", { feedConfig: concat([SOURCE, "0x08", "0x00"]) }],
  ])("sells nothing on a USDC rate that is %s", async (_name, change) => {
    Object.assign(world, change);
    const { riddler } = mount();
    press("Cash out 20 USDC, Base");
    press("Revolut");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "alice" } });
    press("Continue");
    expect(await screen.findByText("Try later.")).toBeTruthy();
    expect(riddler.requests.cashout).toEqual([]);
  });

  it("offers no EUR on screen, whatever the server sells", async () => {
    const { riddler, view } = mount();
    await review();
    expect(view.container.textContent).not.toMatch(/EUR|€/);
    expect(riddler.requests.cashout).toHaveLength(1);
    cleanup();
    mount({ flags: { ...ON, cashoutTerms: { ...ON.cashoutTerms!, apps: [] } } });
    expect(screen.queryByRole("button", { name: /^Cash out/ })).toBeNull();
  });

  it("sells a little less when the fee limit rose since it was read", async () => {
    const at = (openMaxFee: bigint) => ({
      ...ON,
      cashoutTerms: { ...ON.cashoutTerms!, openMaxFee },
    });
    const reads = [at(250_000n), at(250_100n)];
    const readFlags = vi.fn(async () => reads.shift() ?? at(250_100n));
    const { riddler } = mount({ readFlags, stub: { feeCap: 250_050n } });
    await review();
    expect(riddler.requests.cashout).toMatchObject([
      { sale: { amount: "19650000" } },
      { sale: { amount: "19649900" } },
    ]);
    expect(readFlags).toHaveBeenCalledTimes(2);
  });

  it("quotes a sale by the limits of now, not those the page loaded with", async () => {
    const now = { ...ON.cashoutTerms!, openMaxFee: 750_000n, maxFeeBps: 1_000 };
    let served: HeldMoveFlags | null = { ...ON, cashoutTerms: now };
    const readFlags = async () => served ?? Promise.reject(new Error("down"));
    const { riddler } = mount({ readFlags });
    await review();
    expect(riddler.requests.cashout).toMatchObject([{ sale: { amount: "19150000" } }]);
    for (const next of [{ ...ON, heldCashout: false, cashoutTerms: null }, null]) {
      served = next;
      fireEvent.change(screen.getByRole("textbox"), { target: { value: `bob${next === null}` } });
      press(/Continue|Try again/);
      expect(await screen.findByText("Try later.")).toBeTruthy();
    }
    expect(riddler.requests.cashout).toHaveLength(1);
  });

  it("bounds a Withdraw's fee by the limits of now", async () => {
    world.open();
    const withdrawTerms = { ...ON.withdrawTerms!, maxFee: 100_000n };
    let served: HeldMoveFlags = { ...ON, withdrawTerms };
    const { riddler } = mount({
      rows: { held: [], moved: [{ ...held, amount: 0n }] },
      stub: { feeCap: 200_000n },
      readFlags: async () => served,
    });
    fireEvent.click(await screen.findByRole("button", { name: "View 19.65 USDC, Base" }));
    press("Withdraw");
    expect(await screen.findByText("Fees are high. Try later.")).toBeTruthy();
    served = { ...ON, heldCashoutWithdraw: false, withdrawTerms: null };
    press("Try again");
    expect(await screen.findByText("Try later.")).toBeTruthy();
    expect(riddler.requests.cashout).toHaveLength(1);
    served = ON;
    press("Try again");
    expect(await screen.findByText("0.2 USDC")).toBeTruthy();
  });

  it("lists what a partial Withdraw brought back while the sale is still open", async () => {
    world.open();
    world.sale = { remaining: 0n, outstanding: 15_000_000n, stopped: true };
    world.balance = 4_990_000n;
    const row = { ...held, amount: world.balance };
    mount({ rows: { held: [row], moved: [row] } });
    expect(await screen.findByRole("button", { name: "View 15 USDC, Base" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Send 4.99 USDC, Base" })).toBeTruthy();
  });

  it("shows money on sale while the server has both switches off, with no button", async () => {
    const off = { ...ON, heldCashout: false, heldCashoutWithdraw: false };
    const flags = { ...off, cashoutTerms: null, withdrawTerms: null };
    mount({ rows: { held: [held], moved: [] }, flags });
    expect(screen.queryByRole("button", { name: /^Cash out/ })).toBeNull();
    expect(world.requests).toEqual([]);
    cleanup();
    world.open();
    mount({ rows: empty, flags });
    await openSale();
    expect(await screen.findByText("Try later.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });
});
