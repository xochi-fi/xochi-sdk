// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getAccount } from "@wagmi/core";
import { CANTON_COIN_MAINNET, CANTON_MAINNET_CHAIN_ID, TOKENS } from "@xochi/client";
import { configureWidget } from "../../config.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { quoteWire } from "../../test/intentHarness.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { apiStub, renderTrade, TEST_ACCOUNT } from "./harness.js";
import { startHostBridge } from "../../lib/hostBridge.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { SwapPanel } from "./SwapPanel.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 6 }) });

const BASE = 8453;
const CANTON = CANTON_MAINNET_CHAIN_ID;
const MAIN = "canton:mainnet";
const TEST = "canton:testnet";
const PARTY = `Wallet_Payee::1220${"a".repeat(64)}`;
const MANUAL = `Pasted_Payee::1220${"b".repeat(64)}`;
const quote = vi.fn((body: unknown) =>
  quoteWire({
    to_amount: "10000000000",
    min_to_amount: "9900000000",
    recipient_address: (body as { recipient_address?: string }).recipient_address,
  }),
);
const originRpc = vi.fn();
const capabilities = {
  chains: [
    { chain_id: BASE, chain_name: "Base", vm_type: "evm" },
    { chain_id: CANTON, chain_name: "Canton", vm_type: "cvm", address_format: "canton_party" },
  ],
  tokens: [
    {
      symbol: "USDC",
      decimals: 6,
      roles: ["origin"],
      addresses: { [BASE]: TOKENS[BASE].find((token) => token.symbol === "USDC")?.address },
    },
    {
      symbol: "CC",
      decimals: 10,
      roles: ["destination"],
      addresses: { [CANTON]: CANTON_COIN_MAINNET },
    },
  ],
  routes: [
    {
      origin: { chain_id: BASE, token: "USDC" },
      destination: { kind: "chain", chain_id: CANTON, token: "CC" },
      privacy_modes: ["public"],
    },
  ],
};

beforeAll(() =>
  configureWidget({
    apiUrl: "https://api.example.test",
    cantonLive: true,
    metatarz: { network: MAIN },
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
    depositAttestationSigner: "",
  }),
);

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState({}, "", `/embed?fromChain=${BASE}&toChain=${CANTON}&buy=CC`);
  quote.mockClear();
  originRpc.mockClear();
  vi.stubGlobal(
    "fetch",
    apiStub(
      {
        "/api/capabilities": { body: { source: "live", capabilities } },
        "/api/intent/quote": { answer: quote },
      },
      { onWalletRpc: originRpc },
    ),
  );
});

afterEach(() => {
  cleanup();
  intentAPI.clearQuoteCache();
  vi.unstubAllGlobals();
});

function installWallet(networkId = MAIN) {
  const listeners = new Map<string, (payload: unknown) => void>();
  const wallet = {
    isMetatarzWallet: true,
    approved: false,
    reject: false,
    primary: { partyId: PARTY, networkId, primary: true, status: "allocated" },
    beforeConnect: async () => {},
    beforeList: async () => {},
    emit: (event: string, payload?: unknown) => listeners.get(event)?.(payload),
    on: (event: string, listener: (payload: unknown) => void) => listeners.set(event, listener),
    removeListener: (event: string) => listeners.delete(event),
    request: vi.fn(async ({ method }: { method: string }) => {
      switch (method) {
        case "status":
          return {
            provider: { id: "metatarz-wallet", providerType: "browser" },
            connection: { isConnected: wallet.approved, isNetworkConnected: true },
            ...(wallet.approved ? { network: { networkId } } : {}),
          };
        case "connect":
          await wallet.beforeConnect();
          if (wallet.reject) throw { code: 4001 };
          wallet.approved = true;
          wallet.emit("statusChanged");
          return { isConnected: true, isNetworkConnected: true };
        case "getActiveNetwork":
          return { networkId };
        case "listAccounts": {
          const account = { ...wallet.primary };
          await wallet.beforeList();
          return [account];
        }
        case "getPrimaryAccount":
          return wallet.primary;
        default:
          throw new Error(`Unexpected wallet method ${method}`);
      }
    }),
  };
  vi.stubGlobal("canton", wallet);
  return wallet;
}

async function openTrade() {
  const { config } = await renderTrade(<SwapPanel />, {
    connected: true,
    walletChainId: BASE,
    tokenBalance: 1_000_000_000n,
  });
  const recipient = await screen.findByLabelText<HTMLInputElement>(
    "Canton recipient party",
    {},
    WAIT,
  );
  const pay = document.querySelector<HTMLInputElement>("#swap-pay-amount");
  if (!pay) throw new Error("Missing pay amount");
  fireEvent.change(pay, { target: { value: "100" } });
  return { config, recipient };
}

const fill = () => fireEvent.click(screen.getByRole("button", { name: "Use Canton wallet" }));
const paste = (recipient: HTMLInputElement) =>
  fireEvent.change(recipient, { target: { value: MANUAL } });

async function expectQuote(party: string) {
  await waitFor(
    () =>
      expect(quote).toHaveBeenLastCalledWith(
        expect.objectContaining({
          from_chain_id: BASE,
          to_chain_id: CANTON,
          recipient_address: party,
        }),
      ),
    WAIT,
  );
}

it("fills the receive form from an allowlisted host after the exact route is selected", async () => {
  const host = "https://xochi.example.test";
  const parent = { postMessage: vi.fn() };
  vi.stubGlobal("parent", parent);
  const lease = startHostBridge(undefined, [host]);
  const send = (data: Record<string, unknown>) =>
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", { source: parent as unknown as Window, origin: host, data }),
      ),
    );
  try {
    send({
      type: "xochi:provider",
      protocolVersion: 1,
      handshakeId: 1,
      cantonRecipients: true,
      walletUi: "host",
      available: false,
    });
    send({ type: "xochi:canton-party", party: PARTY, generation: 1, handshakeId: 1 });
    await renderTrade(<Trade look={FULL_LOOK} hostConnection={lease.bridge} />, {
      connected: true,
      walletChainId: BASE,
      tokenBalance: 1_000_000_000n,
    });
    const recipient = await screen.findByLabelText<HTMLInputElement>(
      "Canton recipient party",
      {},
      WAIT,
    );
    expect(recipient.value).toBe(PARTY);
    const amount = document.querySelector<HTMLInputElement>("#swap-pay-amount");
    if (!amount) throw new Error("Missing pay amount");
    fireEvent.change(amount, { target: { value: "100" } });
    await expectQuote(PARTY);

    fireEvent.change(recipient, { target: { value: "" } });
    fireEvent.change(recipient, { target: { value: PARTY } });
    send({ type: "xochi:canton-party", party: MANUAL, generation: 2, handshakeId: 1 });
    expect(recipient.value).toBe(PARTY);
    send({ type: "xochi:canton-party", party: null, generation: 3, handshakeId: 1 });
    expect(recipient.value).toBe(PARTY);
  } finally {
    lease.stop();
  }
});

it("connects through the host, never the frame's own wallet, and retries after a failure", async () => {
  const host = "https://xochi.example.test";
  const parent = { postMessage: vi.fn() };
  vi.stubGlobal("parent", parent);
  const wallet = installWallet();
  const lease = startHostBridge(undefined, [host]);
  const send = (data: Record<string, unknown>) =>
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", { source: parent as unknown as Window, origin: host, data }),
      ),
    );
  const asks = () =>
    parent.postMessage.mock.calls
      .map(([message]) => message as { type: string; id: number })
      .filter((message) => message.type === "xochi:canton-connect");
  try {
    send({
      type: "xochi:provider",
      protocolVersion: 1,
      handshakeId: 1,
      cantonRecipients: true,
      cantonConnect: true,
      walletUi: "host",
      available: false,
    });
    await renderTrade(<Trade look={FULL_LOOK} hostConnection={lease.bridge} />, {
      connected: true,
      walletChainId: BASE,
      tokenBalance: 1_000_000_000n,
    });
    const recipient = await screen.findByLabelText<HTMLInputElement>(
      "Canton recipient party",
      {},
      WAIT,
    );
    const amount = document.querySelector<HTMLInputElement>("#swap-pay-amount");
    if (!amount) throw new Error("Missing pay amount");
    fireEvent.change(amount, { target: { value: "100" } });

    fill();
    await screen.findByRole("button", { name: "Checking wallet…" }, WAIT);
    expect(asks()).toEqual([
      { type: "xochi:canton-connect", id: expect.any(Number), handshakeId: 1 },
    ]);
    send({ type: "xochi:rpc:result", id: asks()[0]?.id, result: "locked" });
    await screen.findByText("Unlock your wallet and try again.", {}, WAIT);
    expect(recipient.value).toBe("");

    fill();
    await waitFor(() => expect(asks()).toHaveLength(2), WAIT);
    send({ type: "xochi:canton-party", party: PARTY, generation: 1, handshakeId: 1 });
    send({ type: "xochi:rpc:result", id: asks()[1]?.id, result: "connected" });
    await waitFor(() => expect(recipient.value).toBe(PARTY), WAIT);
    await expectQuote(PARTY);
    expect(screen.queryByText("Unlock your wallet and try again.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use Canton wallet" })).toBeNull();
    expect(wallet.request).not.toHaveBeenCalled();
  } finally {
    lease.stop();
  }
});

it("offers Canton in Receive and excludes it from Pay with live forward capabilities", async () => {
  await openTrade();
  const [pay, receive] = screen.getAllByRole("button", { name: /Change network/ });
  fireEvent.click(pay);
  const payPicker = await screen.findByRole("dialog", { name: "Select network for Pay" }, WAIT);
  expect(payPicker.textContent).not.toContain("Canton");
  fireEvent.keyDown(payPicker, { key: "Escape" });
  fireEvent.click(receive);
  const receivePicker = await screen.findByRole(
    "dialog",
    { name: "Select network for Receive" },
    WAIT,
  );
  expect(receivePicker.textContent).toContain("Canton");
});

it("keeps Canton chain metadata out of the Receive picker without a CC token or route", async () => {
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/capabilities": {
        body: {
          source: "live",
          capabilities: {
            chains: [
              ...capabilities.chains,
              { chain_id: 42161, chain_name: "Arbitrum", vm_type: "evm" },
            ],
            tokens: [
              {
                ...capabilities.tokens[0],
                roles: ["origin", "destination"],
                addresses: {
                  [BASE]: TOKENS[BASE].find((token) => token.symbol === "USDC")?.address,
                  42161: TOKENS[42161].find((token) => token.symbol === "USDC")?.address,
                },
              },
            ],
            routes: [
              {
                origin: { chain_id: BASE, token: "USDC" },
                destination: { kind: "chain", chain_id: 42161, token: "USDC" },
                privacy_modes: ["public"],
              },
            ],
          },
        },
      },
      "/api/intent/quote": { answer: quote },
    }),
  );
  window.history.replaceState({}, "", "/embed?fromChain=8453&toChain=42161&buy=USDC");
  await renderTrade(
    <SwapPanel hostCantonRecipient={{ party: PARTY, verify: () => Promise.resolve(true) }} />,
    {
      connected: true,
      walletChainId: BASE,
    },
  );
  const receive = await screen.findByRole("button", { name: "On Arbitrum - Change network" }, WAIT);
  fireEvent.click(receive);
  const picker = await screen.findByRole("dialog", { name: "Select network for Receive" }, WAIT);
  expect(picker.textContent).not.toContain("Canton");
  expect(screen.queryByLabelText("Canton recipient party")).toBeNull();
  expect(quote).not.toHaveBeenCalled();
});

it.each(["standalone", "embed"])(
  "fills and quotes the exact MainNet party in %s Trade without changing the origin",
  async (mode) => {
    if (mode === "embed") vi.stubGlobal("parent", {});
    const wallet = installWallet();
    wallet.beforeList = async () => {
      wallet.emit("statusChanged", {
        provider: { id: "metatarz-wallet", providerType: "browser" },
        connection: { isConnected: true, isNetworkConnected: true },
        network: { networkId: MAIN },
      });
    };
    const { config, recipient } = await openTrade();
    expect(wallet.request).not.toHaveBeenCalled();
    fill();
    await expectQuote(PARTY);
    expect(recipient.value).toBe(PARTY);
    await waitFor(() => expect(document.querySelector(".quote-details")).not.toBeNull(), WAIT);
    expect(wallet.request.mock.calls.map(([request]) => request.method)).toEqual([
      "status",
      "connect",
      "getActiveNetwork",
      "listAccounts",
      "status",
      "getPrimaryAccount",
    ]);
    expect(getAccount(config)).toMatchObject({ address: TEST_ACCOUNT, chainId: BASE });
    expect(originRpc.mock.calls.flat()).not.toContain("eth_signTypedData_v4");
    expect(originRpc.mock.calls.flat()).not.toContain("eth_sendTransaction");

    const requests = wallet.request.mock.calls.length;
    wallet.primary.partyId = MANUAL;
    act(() => wallet.emit("accountsChanged"));
    act(() => wallet.emit("statusChanged"));
    expect(recipient.value).toBe(PARTY);
    expect(wallet.request).toHaveBeenCalledTimes(requests);
    expect(quote).toHaveBeenCalledTimes(1);
  },
);

it("refuses a TestNet wallet and still quotes a case-sensitive manual paste", async () => {
  vi.stubGlobal("parent", {});
  const wallet = installWallet(TEST);
  const { recipient } = await openTrade();
  fill();
  await screen.findByText("Select Canton MainNet in Metatarz.", {}, WAIT);
  expect(screen.queryByRole("link", { name: "Open Trade in a new tab" })).toBeNull();
  expect(recipient.value).toBe("");
  expect(quote).not.toHaveBeenCalled();
  expect(wallet.request).not.toHaveBeenCalledWith({ method: "listAccounts" });
  paste(recipient);
  await expectQuote(MANUAL);
});

it("ignores an in-flight wallet reply after a manual edit", async () => {
  const wallet = installWallet();
  const reply = Promise.withResolvers<void>();
  wallet.beforeList = () => reply.promise;
  const { recipient } = await openTrade();
  fill();
  await waitFor(
    () => expect(wallet.request).toHaveBeenCalledWith({ method: "listAccounts" }),
    WAIT,
  );
  paste(recipient);
  await act(async () => reply.resolve());
  expect(recipient.value).toBe(MANUAL);
  await expectQuote(MANUAL);
  expect(quote).toHaveBeenCalledTimes(1);
});

it("releases a cancelled read while a newer read owns the control", async () => {
  const wallet = installWallet();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const beforeList = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  wallet.beforeList = beforeList;
  const { recipient } = await openTrade();
  fill();
  await waitFor(() => expect(beforeList).toHaveBeenCalledTimes(1), WAIT);
  paste(recipient);
  expect(recipient.value).toBe(MANUAL);
  fill();
  await waitFor(() => expect(beforeList).toHaveBeenCalledTimes(2), WAIT);
  await act(async () => first.resolve());
  expect(recipient.value).toBe(MANUAL);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Checking wallet…" }).disabled).toBe(
    true,
  );
  await act(async () => second.resolve());
  expect(recipient.value).toBe(PARTY);
  await expectQuote(PARTY);
});

it("shares the open wallet approval after cancellation and retry", async () => {
  const wallet = installWallet();
  const approval = Promise.withResolvers<void>();
  const beforeConnect = vi.fn(() => approval.promise);
  wallet.beforeConnect = beforeConnect;
  const { recipient } = await openTrade();
  fill();
  await waitFor(() => expect(beforeConnect).toHaveBeenCalledTimes(1), WAIT);
  paste(recipient);
  await act(async () => fill());
  expect(wallet.request.mock.calls.map(([request]) => request.method)).toEqual([
    "status",
    "connect",
    "status",
  ]);
  expect(beforeConnect).toHaveBeenCalledTimes(1);
  expect(recipient.value).toBe(MANUAL);
  await act(async () => approval.resolve());
  expect(beforeConnect).toHaveBeenCalledTimes(1);
  expect(recipient.value).toBe(PARTY);
  await expectQuote(PARTY);
});

it.each(["accountsChanged", "statusChanged"] as const)(
  "discards a party read interrupted by %s",
  async (event) => {
    vi.stubGlobal("parent", {});
    const wallet = installWallet();
    const reply = Promise.withResolvers<void>();
    wallet.beforeList = () => reply.promise;
    const { recipient } = await openTrade();
    fill();
    await waitFor(
      () => expect(wallet.request).toHaveBeenCalledWith({ method: "listAccounts" }),
      WAIT,
    );
    wallet.emit(event);
    await act(async () => reply.resolve());
    await screen.findByText("Wallet changed. Try again.", {}, WAIT);
    expect(screen.queryByRole("link", { name: "Open Trade in a new tab" })).toBeNull();
    expect(recipient.value).toBe("");
    expect(quote).not.toHaveBeenCalled();
  },
);

it("preserves the manual recipient when the wallet declines", async () => {
  const wallet = installWallet();
  wallet.reject = true;
  const { recipient } = await openTrade();
  paste(recipient);
  fill();
  await screen.findByText("Connection declined.", {}, WAIT);
  expect(recipient.value).toBe(MANUAL);
  await expectQuote(MANUAL);
});

it.each(["party changed", "disconnected"] as const)(
  "refuses a stale party when the wallet %s",
  async (change) => {
    const wallet = installWallet();
    wallet.beforeList = async () => {
      if (change === "party changed") wallet.primary.partyId = MANUAL;
      else wallet.approved = false;
    };
    const { recipient } = await openTrade();
    fill();
    await screen.findByText(
      change === "party changed"
        ? "Wallet changed. Try again."
        : "Check your Metatarz connection and retry.",
      {},
      WAIT,
    );
    expect(recipient.value).toBe("");
    expect(quote).not.toHaveBeenCalled();
  },
);

it("supports manual paste without an injected wallet", async () => {
  const { recipient } = await openTrade();
  fill();
  await screen.findByText(
    "If Metatarz is installed, open it and paste your Canton party ID.",
    {},
    WAIT,
  );
  expect(screen.getByRole("link", { name: "Install Metatarz" }).getAttribute("href")).toBe(
    "https://chromewebstore.google.com/detail/metatarz-wallet/cdpompnhkhhadajaihlfbmcafdpcholm",
  );
  paste(recipient);
  await expectQuote(MANUAL);
});

it("offers manual recovery from an opaque embed", async () => {
  const wallet = installWallet();
  vi.stubGlobal("parent", {});
  vi.stubGlobal("origin", "null");
  const { recipient } = await openTrade();
  await screen.findByText(
    "Xochi can’t access Metatarz here. Open Metatarz and paste your Canton party ID.",
    {},
    WAIT,
  );
  expect(screen.queryByRole("link", { name: "Open Trade in a new tab" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Install Metatarz" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Use Canton wallet" })).toBeNull();
  expect(wallet.request).not.toHaveBeenCalled();
  paste(recipient);
  await expectQuote(MANUAL);
});

it.each([
  {
    code: 4100,
    message: "Unauthorized: unknown origin",
    note: "Xochi can’t access Metatarz here. Open Metatarz and paste your Canton party ID.",
  },
  { code: 4001, message: "Declined", note: "Connection declined." },
  {
    code: 4100,
    message: "The wallet is locked",
    note: "Unlock your wallet and try again.",
  },
])("shows the relevant recovery in an embed for $message", async ({ code, message, note }) => {
  vi.stubGlobal("parent", {});
  const wallet = installWallet();
  wallet.beforeConnect = async () => {
    throw { code, message };
  };
  const { recipient } = await openTrade();
  paste(recipient);
  fill();
  await screen.findByText(note, {}, WAIT);
  expect(screen.queryByRole("link", { name: "Open Trade in a new tab" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Install Metatarz" })).toBeNull();
  expect(recipient.value).toBe(MANUAL);
});

it("offers the official install link when no provider is detected in a regular embed", async () => {
  vi.stubGlobal("parent", {});
  await openTrade();
  fill();
  expect(screen.getByRole("link", { name: "Install Metatarz" }).getAttribute("href")).toBe(
    "https://chromewebstore.google.com/detail/metatarz-wallet/cdpompnhkhhadajaihlfbmcafdpcholm",
  );
  expect(screen.queryByRole("link", { name: "Open Trade in a new tab" })).toBeNull();
});

it("offers manual recovery for a detectable but unusable provider", async () => {
  vi.stubGlobal("canton", { isMetatarzWallet: true });
  await openTrade();
  fill();
  await screen.findByText(
    "Xochi can’t access Metatarz here. Open Metatarz and paste your Canton party ID.",
    {},
    WAIT,
  );
  expect(screen.queryByRole("link", { name: "Install Metatarz" })).toBeNull();
});
