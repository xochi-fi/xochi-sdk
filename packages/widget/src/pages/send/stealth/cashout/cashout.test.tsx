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
    euro: { apps: ["revolut"], floorBelowBps: 500, maxStaleness: 10_800 },
    maxFeeBps: 500,
    openMaxFee: 250_000n,
  },
  withdrawTerms: { maxFeeBps: 500, feeFloor: 50_000n, reserve: 100_000n, maxFee: 250_000n },
};

/** Base and Peer, with at most one sale: 123, the held address's. */
class World {
  balance = held.amount;
  sale: { remaining: bigint; outstanding: bigint; withdrawn: bigint } | null = null;
  rate = 10n ** 18n;
  /** Chainlink through Peer's adapter: what a USDC and a dollar are worth, and how old. */
  feeds = { USD: 10n ** 18n, EUR: 934_230_000_000_000_001n };
  feedAge = 60;
  feedValid = true;
  /** The open sale's currency, and the escrow's rate for it (0 while the feed is stale). */
  soldIn = config.currencyHash;
  /** What the adapter makes of a feed's config, when not the right thing. */
  feedConfig: Hex | null = null;
  refuseName = false;
  indexDown = false;
  /** Peer's list of open sales does not have ours yet. */
  indexLags = false;
  nonce = 0n;
  /** Finality trails the latest block. */
  finalTime = 0;
  /** The block our sale opened in. */
  openedAt = 100_010n;
  logQueries: { args: unknown; fromBlock: bigint; toBlock: bigint }[] = [];
  requests: { url: string; headers: string; body: string }[] = [];

  open(amount = 19_650_000n) {
    this.sale = { remaining: amount, outstanding: 0n, withdrawn: 0n };
    this.balance = 346_000n;
  }
  withdraw() {
    const { remaining, outstanding } = this.sale!;
    this.balance += remaining - 5_000n;
    this.sale = { remaining: 0n, outstanding, withdrawn: remaining };
  }

  client = {
    request: async () => {
      throw new Error("unexpected rpc");
    },
    getChainId: async () => 8453,
    getBlockNumber: async () => 100_000n,
    getBlock: async ({ blockTag }: { blockTag?: string } = {}) =>
      blockTag === "finalized"
        ? { number: 100_400n, timestamp: BigInt(this.finalTime) }
        : { number: 101_000n, timestamp: 2n ** 40n },
    getLogs: async (query: (typeof this.logQueries)[number]) => {
      this.logQueries.push(query);
      const inside = query.fromBlock <= this.openedAt && this.openedAt <= query.toBlock;
      return this.sale && inside ? [{ args: { depositId: 123n } }] : [];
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
              args: { depositId: 123n, depositor: held.address, token: USDC },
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
    }: {
      functionName: string;
      address: string;
      args: readonly unknown[];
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
        const euro = config === concat([CASHOUT_MARKETS[8453].feeds.EUR.feed, "0x08", "0x01"]);
        const updated = BigInt(Math.floor(Date.now() / 1000) - this.feedAge);
        return [this.feedValid, this.feeds[euro ? "EUR" : "USD"], updated];
      }
      const tuple = {
        depositor: held.address,
        token: USDC,
        remainingDeposits: this.sale?.remaining ?? 0n,
        outstandingIntentAmount: this.sale?.outstanding ?? 0n,
        intentAmountRange: { min: 1_000_000n, max: 100_000_000n },
      };
      const viewer = address.toLowerCase() === contracts.addresses.protocolViewerV4?.toLowerCase();
      const answers: Record<string, unknown> = {
        paused: false,
        balanceOf: this.balance,
        getNonce: this.nonce,
        getDeposit: viewer
          ? { depositId: 123n, availableLiquidity: tuple.remainingDeposits, deposit: tuple }
          : tuple,
        getDepositPaymentMethods: [config.rails.revolut!.paymentMethodHash],
        getDepositCurrencies: [this.soldIn],
        getDepositPaymentMethodActive: true,
        getDepositCurrencyListed: true,
        getEffectiveRate: this.rate,
        getDepositIntentHashes: this.sale?.outstanding ? [HASH] : [],
        getIntent: {
          escrow: config.escrow,
          depositId: 123n,
          amount: this.sale?.outstanding ?? 0n,
        },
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
        : Response.json({ success: true, responseObject: { hashedOnchainId: HASH } });
    if (!url.includes("indexer")) throw new Error(`unexpected request ${url}`);
    if (this.indexDown) return new Response("", { status: 500 });
    const { query, variables } = JSON.parse(body) as {
      query: string;
      variables: Record<string, string>;
    };
    const escrow = config.escrow.toLowerCase();
    if (query.includes("OpenSales"))
      return Response.json({
        data: {
          Deposit: [
            { depositId: "122", depositor: SOURCE },
            ...(this.sale && !this.indexLags && this.sale.remaining + this.sale.outstanding > 0n
              ? [{ depositId: "123", depositor: held.address }]
              : []),
          ],
        },
      });
    if (query.includes("MakerTemplate")) {
      const relation = {
        depositId: `${escrow}_7`,
        depositIdOnContract: "7",
        paymentMethodHash: variables.method,
      };
      return Response.json({
        data: {
          Deposit: [
            {
              id: `${escrow}_7`,
              depositId: "7",
              escrowAddress: escrow,
              chainId: 8453,
              paymentMethods: [{ ...relation, active: true }],
              currencies: [{ ...relation, currencyCode: variables.currency }],
            },
          ],
        },
      });
    }
    const { remaining, outstanding, withdrawn } = this.sale!;
    return Response.json({
      data: {
        Deposit_by_pk: {
          depositId: "123",
          chainId: 8453,
          escrowAddress: config.escrow,
          depositor: held.address,
          token: USDC,
          remainingDeposits: String(remaining),
          outstandingIntentAmount: String(outstanding),
          totalAmountTaken: "0",
          totalWithdrawn: String(withdrawn),
          blockNumber: "90",
          status: remaining + outstanding > 0n ? "ACTIVE" : "CLOSED",
        },
        Intent: outstanding
          ? [
              {
                intentHash: HASH,
                amount: String(outstanding),
                status: "SIGNALED",
                releasedAmount: null,
                orchestratorAddress: config.orchestrator,
              },
            ]
          : [],
        DepositFundActivity: withdrawn
          ? [{ activityType: "WITHDRAWN", amount: String(withdrawn), blockNumber: "95" }]
          : [],
      },
    });
  };
}

let world: World;
const authority = {};
const getHeldKeys = () => keys;

function Page({
  claim,
  flags,
  readFlags,
  heldPost,
  saleCurrency,
}: Pick<StealthFundsSendProps, "claim" | "flags" | "readFlags" | "heldPost" | "saleCurrency">) {
  const marks = useSendMarks();
  const sales = useStealthSales({
    authority: claim.authority,
    moved: claim.moved,
    enabled: flags!.heldCashout || flags!.heldCashoutWithdraw,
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
      {...(saleCurrency && { saleCurrency })}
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
  saleCurrency,
}: {
  stub?: Partial<StubOptions>;
  rows?: { held: HeldPayment[]; moved: HeldPayment[] };
  flags?: HeldMoveFlags;
  readFlags?: () => Promise<HeldMoveFlags>;
  saleCurrency?: "EUR";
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
  const view = render(
    <Page
      claim={claim}
      flags={flags}
      {...(readFlags && { readFlags })}
      {...(saleCurrency && { saleCurrency })}
      heldPost={riddler.post}
    />,
  );
  return { riddler, view };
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
    // Peer's server, its index, this device's storage and Riddler's request.
    for (const { url, headers, body } of world.requests)
      expect(holds(url + headers + body, WALLET), url).toBe(false);
    expect(holds(stored(), WALLET)).toBe(false);
    expect(holds(stored(), held.address)).toBe(false);
    expect(holds(JSON.stringify(riddler.requests), WALLET)).toBe(false);
    // Riddler gets the payout hash, never the name.
    expect(JSON.stringify(riddler.requests).toLowerCase()).not.toContain("alice");
    // Nor is Peer told which held addresses are ours when it lists open sales.
    for (const { body } of world.requests.filter((r) => r.body.includes("OpenSales")))
      expect(holds(body, held.address)).toBe(false);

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
    expect(riddler.requests.cashout).toMatchObject([{ action: "withdraw", depositId: "123" }]);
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
    world.sale = { remaining: 0n, outstanding: 19_650_000n, withdrawn: 0n };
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

  it("says when Peer's sales could not be read, and reads them again", async () => {
    world.open();
    world.indexDown = true;
    mount({ rows: { held: [], moved: [{ ...held, amount: 0n }] } });
    await screen.findByText("Sales not checked.");
    world.indexDown = false;
    press("Try again");
    expect(await screen.findByRole("button", { name: "View 19.65 USDC, Base" })).toBeTruthy();
    expect(screen.queryByText("Sales not checked.")).toBeNull();
  });

  it("signs nothing when Peer refuses the name or the rate is far from the dollar", async () => {
    world.refuseName = true;
    const { riddler } = mount();
    press("Cash out 20 USDC, Base");
    press("Revolut");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "nobody" } });
    press("Continue");
    expect(await screen.findByText("Name not found.")).toBeTruthy();
    world.refuseName = false;
    world.rate = 5n * 10n ** 17n;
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

  it.each(["early", "final"])("finds the sale a 410 hid, index lagging (%s)", async (when) => {
    const { until } = await signedThenGone();
    world.indexLags = true;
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
  ])("takes a rate of %i bps only in the server's band", async (bps, wider) => {
    world.rate = bps * 10n ** 14n;
    const { view } = mount();
    press("Cash out 20 USDC, Base");
    press("Revolut");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "alice" } });
    press("Continue");
    expect(await screen.findByText("Try later.")).toBeTruthy();
    view.unmount();
    mount({ flags: { ...ON, cashoutTerms: { ...ON.cashoutTerms!, ...wider } } });
    await review();
  });

  it("centres the band on what a USDC is worth, not on a dollar", async () => {
    world.rate = 978n * 10n ** 15n;
    world.feeds.USD = 995n * 10n ** 15n;
    mount();
    await review();
  });

  it.each([
    ["too old", { feedAge: 90_100 }],
    ["from the future", { feedAge: -60 }],
    ["invalid", { feedValid: false }],
    [
      "another feed's",
      { feedConfig: concat([CASHOUT_MARKETS[8453].feeds.EUR.feed, "0x08", "0x00"]) },
    ],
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

  it("prices a sale in EUR at the live rate on the pinned feed, with a floor under it", async () => {
    const peer = createPrivatePeer({ publicClient: world.client as never });
    const at = (limits = ON.cashoutTerms!, app = "revolut") =>
      peer.terms(held.address as Address, app, "alice", 19_650_000n, limits, "EUR");
    expect(await at()).toMatchObject({
      currency: "0xfff16d60be267153303bbfa66e593fb8d06e24ea5ef24b6acca5224c2ca6b907",
      minConversionRate: 887_518_500_000_000_000n,
      intentMin: 1_000_000n,
      intentMax: 19_650_000n,
      market: {
        adapter: CASHOUT_MARKETS[8453].adapter,
        ...CASHOUT_MARKETS[8453].feeds.EUR,
        spreadBps: 0,
        maxStaleness: 10_800,
      },
    });
    await expect(at({ ...ON.cashoutTerms!, euro: null })).rejects.toThrow();
    await expect(at(ON.cashoutTerms!, "zelle")).rejects.toThrow();
    world.feedAge = 10_900;
    await expect(at()).rejects.toThrow();
  });

  it("offers no EUR on screen, whatever the server sells", async () => {
    const { riddler, view } = mount();
    await review();
    expect(view.container.textContent).not.toMatch(/EUR|€|Market|Min|Rate/);
    expect(riddler.requests.cashout).toHaveLength(1);
    expect(riddler.requests.cashout[0]).not.toHaveProperty("sale.rateMode");
    cleanup();
    mount({ flags: { ...ON, cashoutTerms: { ...ON.cashoutTerms!, apps: [] } } });
    expect(screen.queryByRole("button", { name: /^Cash out/ })).toBeNull();
  });

  it("reviews a sale in EUR with the rate now, the floor and when the rate is set", async () => {
    const { riddler, view } = mount({ saleCurrency: "EUR" });
    press("Cash out 20 USDC, Base");
    expect(screen.queryByRole("button", { name: "Zelle" })).toBeNull();
    press("Back");
    await review();
    const facts = [...view.container.querySelectorAll("dl > div")].map((fact) =>
      [...fact.children].map((part) => part.textContent),
    );
    expect(facts).toEqual([
      ["Market", "0.9342 EUR"],
      ["Fee", "0.01 USDC"],
      ["Stays here", "0.34 USDC"],
      ["You get", "≈ 18.35 EUR"],
      ["Min", "17.43 EUR"],
    ]);
    expect(screen.getByText("Rate set at sale.")).toBeTruthy();
    expect(riddler.requests.cashout).toMatchObject([
      { sale: { rateMode: "market", minConversionRate: "887518500000000000" } },
    ]);
  });

  const NO_PRICE = {
    status: 503,
    body: { error_category: "temporarily_unavailable", retryAfter: 300 },
  };
  it("says the rate is paused when the server has no euro price, at review or on send", async () => {
    const stub: Partial<StubOptions> = {
      refuse: { code: "temporarily_unavailable" },
      serveSubmit: () => NO_PRICE,
    };
    const { riddler } = mount({ saleCurrency: "EUR", stub });
    press("Cash out 20 USDC, Base");
    press("Revolut");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "alice" } });
    press("Continue");
    expect(await screen.findByText("Rate paused.")).toBeTruthy();
    cleanup();

    const sending = mount({ saleCurrency: "EUR", stub: { serveSubmit: () => NO_PRICE } });
    await review();
    await confirm("Hold to cash out", "Cash out");
    expect(await screen.findByText("Rate paused.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("Not cashed out")).toBeNull();
    expect(sending.riddler.requests.submit).toHaveLength(1);
    expect(riddler.requests.submit).toEqual([]);
    // Nothing was sent, so the payment can be used at once.
    press("Back");
    expect(await screen.findByRole("button", { name: "Cash out 20 USDC, Base" })).toBeTruthy();
  });

  it("says the rate is paused when the app reads the euro feed too old", async () => {
    world.feedAge = 10_900;
    mount({ saleCurrency: "EUR" });
    press("Cash out 20 USDC, Base");
    press("Revolut");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "alice" } });
    press("Continue");
    expect(await screen.findByText("Rate paused.")).toBeTruthy();
  });

  it.each([
    ["a stale feed", 0n, true, true],
    ["a live feed", 934n * 10n ** 15n, true, false],
    ["a sale in USD", 0n, false, false],
  ])("shows an open sale with %s", async (_name, rate, euro, paused) => {
    world.open();
    world.rate = rate;
    if (euro) world.soldIn = `0x${"e0".repeat(32)}`;
    mount({ rows: { held: [], moved: [{ ...held, amount: 0n }] } });
    fireEvent.click(await screen.findByRole("button", { name: "View 19.65 USDC, Base" }));
    expect(screen.queryByText("Rate paused.") !== null).toBe(paused);
    // Withdrawing never needs the rate.
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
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
    world.sale = { remaining: 0n, outstanding: 15_000_000n, withdrawn: 4_650_000n };
    world.balance = 4_990_000n;
    const row = { ...held, amount: world.balance };
    mount({ rows: { held: [row], moved: [row] } });
    expect(await screen.findByRole("button", { name: "View 15 USDC, Base" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Send 4.99 USDC, Base" })).toBeTruthy();
  });

  it("asks Peer nothing and shows no button until the server takes cash-outs", async () => {
    mount({
      rows: { held: [held], moved: [held] },
      flags: { ...ON, heldCashout: false, heldCashoutWithdraw: false, cashoutTerms: null },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: /^Send/ })).toBeTruthy());
    expect(screen.queryByRole("button", { name: /^Cash out/ })).toBeNull();
    expect(world.requests).toEqual([]);
  });
});
