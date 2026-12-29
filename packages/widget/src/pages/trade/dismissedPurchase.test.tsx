// @vitest-environment jsdom
/** A dismissed, submitted Peer purchase reopens from Activity and settles (xochi item 700). */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRampOperationStore } from "@xochi/client";
import { resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
import {
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import type { PeerOnrampRuntime } from "../../ramp/peer/onramp.js";
import { buyerHarness, MemoryExtension, SIGNAL_TX } from "../../test/buyerPort.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

const peer = vi.hoisted(() => ({
  runtime: undefined as (() => unknown) | undefined,
  store: undefined as unknown,
}));
vi.mock("../../ramp/peer/runtime.js", async (original) => {
  const { useState } = await import("react");
  return {
    ...(await original<typeof import("../../ramp/peer/runtime.js")>()),
    browserRampStore: () => peer.store,
    usePeerOnrampRuntime: () => {
      const [runtime] = useState(() => peer.runtime!() as PeerOnrampRuntime);
      return { runtime, pin: () => {}, bridged: false };
    },
  };
});

const { apiStub, renderTrade, TEST_ACCOUNT } = await import("./harness.js");
const { Trade } = await import("../Trade.js");
const { FULL_LOOK } = await import("./embedParams.js");
const { BuyOnramp } = await import("../../ramp/peer/BuyOnramp.js");
const { createPeerBuyerDriver } = await import("../../ramp/peer/buyerDriver.js");
const { createPeerOnrampProvider } = await import("../../ramp/peer/onramp.js");
const { peerConfiguration } = await import("../../ramp/peer/discovery.js");
const { getRampSummary, listRampSummaries, summaryBlocksNewPurchase, upsertRampSummary } =
  await import("../../ramp/recovery/summaries.js");

vi.setConfig({ testTimeout: testBudget({ renders: 2, waits: 6 }) });

const OTHER = "0x3333333333333333333333333333333333333333" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const ENTRY_POINT = "0x0000000071727De22E5E9d8BAf0edAc6f37da032" as Address;
const FULFILL_TX = `0x${"6b".repeat(32)}` as Hex;
const INTENT = `0x${"1".repeat(64)}` as Hex;
const word = `0x${"2".repeat(64)}` as Hex;
const events = parseAbi([
  "event IntentSignaled(bytes32 indexed intentHash, address indexed escrow, uint256 indexed depositId, bytes32 paymentMethod, address owner, address to, uint256 amount, bytes32 fiatCurrency, uint256 conversionRate, uint256 timestamp, bytes32 groupId, address arbitrator)",
  "event IntentFulfilled(bytes32 indexed intentHash, address indexed fundsTransferredTo, uint256 amount, address releasedBy)",
]);

/** The live buyer driver over a purchase a bundler sent through the EntryPoint. */
function userOpDriver(amount: bigint, chain: { readable: boolean }) {
  const config = peerConfiguration();
  const owner = TEST_ACCOUNT as Address;
  const method = config.rails.wise.paymentMethodHash as Hex;
  const currency = resolveFiatCurrencyBytes32("USD") as Hex;
  const at = BigInt(Math.floor(Date.now() / 1000));
  const signaled = {
    address: config.orchestrator,
    topics: encodeEventTopics({
      abi: events,
      eventName: "IntentSignaled",
      args: { intentHash: INTENT, escrow: config.escrow as Address, depositId: 1n },
    }),
    data: encodeAbiParameters(
      events[0].inputs.filter((input) => !("indexed" in input)),
      [method, owner, owner, amount, currency, 10n ** 18n, at, word, OTHER],
    ),
  };
  const fulfilled = {
    address: config.orchestrator,
    topics: encodeEventTopics({
      abi: events,
      eventName: "IntentFulfilled",
      args: { intentHash: INTENT, fundsTransferredTo: owner },
    }),
    data: encodeAbiParameters(
      events[1].inputs.filter((input) => !("indexed" in input)),
      [amount, OTHER],
    ),
  };
  const paid = {
    address: config.settlement.asset_id,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: "Transfer",
      args: { from: config.orchestrator as Address, to: owner },
    }),
    data: encodeAbiParameters([{ type: "uint256" }], [amount]),
  };
  return createPeerBuyerDriver({
    wallet: {
      account: { address: owner },
      getChainId: async () => 8453,
      getAddresses: async () => [owner],
    } as unknown as WalletClient,
    publicClient: {
      chain: { id: 8453 },
      getCode: async () => undefined,
      readContract: async () => 3600n,
      async waitForTransactionReceipt({ hash }: { hash: Hex }) {
        if (!chain.readable) throw new Error("receipt_unknown");
        return {
          status: "success",
          from: OTHER,
          to: ENTRY_POINT,
          blockNumber: 123n,
          logs: hash === FULFILL_TX ? [fulfilled, paid] : [signaled],
        };
      },
    } as unknown as PublicClient,
    resumeReads: {
      intent: async () => ({
        owner: ZERO,
        to: ZERO,
        escrow: ZERO,
        depositId: 0n,
        amount: 0n,
        conversionRate: 0n,
        paymentMethod: word,
        fiatCurrency: word,
        timestamp: 0n,
        payeeId: word,
        referralFees: [],
        payerCommitment: "0x",
        takerWhitelisted: false,
        arbitrator: ZERO,
      }),
      ownerIntents: async () => [
        {
          id: INTENT,
          owner,
          toAddress: owner,
          orchestratorAddress: config.orchestrator,
          verifier: OTHER,
          paymentMethodHash: method,
          fiatCurrency: currency,
          signalTimestamp: at.toString(),
          amount: amount.toString(),
          conversionRate: (10n ** 18n).toString(),
          depositId: "1",
          intentHash: INTENT,
          isExpired: false,
          status: "FULFILLED",
          signalTxHash: SIGNAL_TX,
          fulfillTxHash: FULFILL_TX,
        },
      ],
    },
  });
}

const tab = (name: string): HTMLElement =>
  within(screen.getByRole("tablist", { name: "Widget sections" })).getByRole("tab", {
    name: new RegExp(`^${name}`),
  });

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

it("reopens a dismissed smart-account purchase from Activity and settles it as paid", async () => {
  const h = await buyerHarness(Date.now(), TEST_ACCOUNT);
  const store = createMemoryRampOperationStore();
  peer.store = store;
  peer.runtime = () => h.runtime;
  h.setSignalError(new Error("receipt_unknown"));
  h.chain.findable = false;
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} store={store} />);
  fireEvent.click(await screen.findByRole("button", { name: "Hold to buy" }, WAIT));
  await screen.findByText("Payment unconfirmed", {}, WAIT);
  cleanup();

  const id = listRampSummaries()[0].operation_id;
  upsertRampSummary({ ...getRampSummary(id)!, signal_tx: SIGNAL_TX });
  const chain = { readable: false };
  const driver = userOpDriver(BigInt(getRampSummary(id)!.receive.atomic), chain);
  const status = vi.spyOn(driver, "status");
  peer.runtime = () =>
    createPeerOnrampProvider({
      user: TEST_ACCOUNT,
      extension: new MemoryExtension(),
      driver,
      desktop: true,
    });
  await renderTrade(
    <Trade look={FULL_LOOK} embed={{ initialTab: "trade", initialMode: "onramp" }} />,
    { connected: true },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }, WAIT));
  expect(getRampSummary(id)).toMatchObject({ abandoned: true, state: "in_doubt", terminal: false });

  chain.readable = true;
  fireEvent.click(tab("Activity"));
  if (!screen.queryByText("Dismissed. Don’t pay again."))
    for (const line of document.querySelectorAll<HTMLElement>("button.activity-line"))
      fireEvent.click(line);
  expect(screen.getByText("Dismissed. Don’t pay again.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open purchase" }));
  expect(summaryBlocksNewPurchase(getRampSummary(id)!)).toBe(true);
  expect(screen.getByText("Finish the purchase above first")).toBeTruthy();

  await waitFor(
    () => expect(getRampSummary(id)).toMatchObject({ state: "completed", terminal: true }),
    WAIT,
  );
  expect(getRampSummary(id)?.abandoned).toBeUndefined();
  expect(status).toHaveBeenCalledWith(INTENT);
  await expect(status.mock.results[0].value).resolves.toBe("paid");
  expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
});
