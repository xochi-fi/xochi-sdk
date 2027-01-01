// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { connectToHost } from "@xochi/widget-lib";
import { afterEach, expect, it, vi } from "vitest";
import { disconnect, getAccount, reconnect } from "wagmi/actions";
import { TEST_WALLET, testWrapper } from "../../test/intentHarness.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { createWagmiConfig, HOST_WALLET_ID, WALLETCONNECT_QR_WALLET_ID } from "../../wagmi.js";
import { CandidateDWalletPicker, pickerWallets } from "./CandidateDWalletPicker.js";

const shortcuts = [
  ["Trust Wallet", "trust://wc", "trust://wc"],
  ["OKX Wallet", "okex://main/wc", null],
  ["Bitget Wallet", "bitkeep://wc", null],
  ["Binance Wallet", "bnc://app.binance.com/cedefi/wc", null],
  ["Uniswap Wallet", "uniswap://wc", "uniswap://wc"],
  ["Zerion", "zerion://wc", null],
  ["SafePal Wallet", "safepalwallet://wc", "safepalwallet://wc"],
  ["TokenPocket", "tpoutside://wc", "tpoutside://wc"],
] as const;
const uri = "wc:offline@2?relay-protocol=irn&mock=only";

function announceWallet(name: string, rdns: string, provider: object) {
  window.dispatchEvent(
    new CustomEvent("eip6963:announceProvider", {
      detail: { info: { name, rdns, uuid: rdns }, provider },
    }),
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["iPhone", "Android"])("uses the bundled %s links in More", (platform) => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(platform);
  const { recommended, more } = pickerWallets(createWagmiConfig().connectors);
  expect(recommended.map((row) => row.name)).toEqual([
    "Coinbase Wallet",
    "MetaMask",
    "WalletConnect",
  ]);
  const generic = recommended[2].connector.rkDetails;
  expect(generic?.id).toBe(WALLETCONNECT_QR_WALLET_ID);
  expect(generic?.mobile?.getUri?.(uri)).toBe(uri);
  for (const [name, ios, android] of shortcuts) {
    const matches = more.filter((row) => row.name === name);
    expect(matches).toHaveLength(1);
    const { connector } = matches[0];
    expect(connector.id).toBe("walletConnect");
    expect(connector.type).toBe("walletConnect");
    expect(connector.rkDetails?.groupName).toBe("More");
    expect(connector.rkDetails?.showQrModal).toBeFalsy();
    const scheme = platform === "Android" ? android : ios;
    expect(connector.rkDetails?.mobile?.getUri?.(uri)).toBe(
      scheme ? `${scheme}?uri=${encodeURIComponent(uri)}` : uri,
    );
  }
});

it.each(["Desktop", "Mobile"])(
  "keeps mobile shortcuts out of RainbowKit's desktop picker (%s)",
  (ua) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    const { recommended, more } = pickerWallets(createWagmiConfig().connectors);
    expect(recommended[2].connector.rkDetails?.qrCode?.getUri(uri)).toBe(uri);
    for (const [name] of shortcuts) expect(more.map((row) => row.name)).not.toContain(name);
  },
);

it("keeps in-app injection and gives installed wallets one row, including those without rdns", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
  const provider = { isRainbow: true, on: vi.fn(), removeListener: vi.fn(), request: vi.fn() };
  vi.stubGlobal("ethereum", provider);
  const announce = () => {
    for (const [name, rdns] of [
      ["Local Trust", "com.trustwallet.app"],
      ["SafePal", "example.safepal"],
      ["Uniswap Wallet", "example.uniswap"],
    ]) {
      announceWallet(name, rdns, { on: vi.fn(), request: vi.fn() });
    }
  };
  window.addEventListener("eip6963:requestProvider", announce);
  try {
    const { recommended, more } = pickerWallets(createWagmiConfig().connectors);
    expect(recommended.filter((row) => !row.connector.rkDetails).map((row) => row.name)).toEqual([
      "Local Trust",
      "SafePal",
      "Uniswap Wallet",
    ]);
    for (const name of ["Trust Wallet", "SafePal Wallet", "Uniswap Wallet"])
      expect(more.map((row) => row.name)).not.toContain(name);
    const rainbow = more.find((row) => row.name === "Rainbow");
    expect(rainbow?.pairs).toBe(false);
    expect(await rainbow?.connector.getProvider()).toBe(provider);
    expect(provider.request).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("eip6963:requestProvider", announce);
  }
});

it("ignores SafePal events in both the eager standalone config and the host frame", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android");
  const provider = {
    on: vi.fn<(event: string, listener: (info: { chainId: string }) => Promise<void>) => void>(),
    removeListener: vi.fn(),
    request: vi.fn(async () => [TEST_WALLET]),
  };
  vi.stubGlobal("safepalProvider", provider);
  // wagmi.ts also creates the standalone config when loaded in an iframe.
  const standalone = createWagmiConfig();
  const frame = document.body.appendChild(document.createElement("iframe"));
  const bridge = connectToHost({ window: frame.contentWindow! });
  if (!bridge) throw new Error("expected frame bridge");
  try {
    const config = createWagmiConfig(bridge);
    const { more } = pickerWallets(config.connectors);
    expect(more.some(({ connector }) => connector.id === HOST_WALLET_ID)).toBe(true);
    expect(more.some(({ name }) => name === "SafePal Wallet")).toBe(false);
    expect(more.find(({ name }) => name === "Trust Wallet")?.pairs).toBe(true);
    expect(config.storage).toBeNull();
    await Promise.resolve();
    for (const [event, listener] of provider.on.mock.calls)
      if (event === "connect") await listener({ chainId: "0x1" });
    expect(provider.on).not.toHaveBeenCalled();
    expect(provider.request).not.toHaveBeenCalled();
    expect(standalone.state.status).toBe("disconnected");
    expect(localStorage.getItem("wagmi.store") ?? "").not.toContain(TEST_WALLET);
  } finally {
    bridge.destroy();
    frame.remove();
  }
});

it("does not bind a Binance extension marker to an unrelated injected provider", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
  const other = { on: vi.fn(), request: vi.fn() };
  vi.stubGlobal("ethereum", { providers: [other, { on: vi.fn(), request: vi.fn() }] });
  vi.stubGlobal("binancew3w", { isExtension: true });
  const { connectors } = createWagmiConfig();
  expect(connectors.some((c) => c.id === "binance")).toBe(false);
  expect(pickerWallets(connectors).more.some((row) => row.name === "Binance Wallet")).toBe(false);
  expect(other.request).not.toHaveBeenCalled();
});

it(
  "honors disconnect after late OKX discovery without merging a different same-name provider",
  async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
    const okx = {
      on: vi.fn(),
      removeListener: vi.fn(),
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_chainId") return "0x1";
        if (method === "eth_accounts" || method === "eth_requestAccounts") return [TEST_WALLET];
        // Revocation is unsupported, so the provider will still return the account on reload.
        throw Object.assign(new Error("Unsupported method"), { code: 4200 });
      }),
    };
    const other = { on: vi.fn(), removeListener: vi.fn(), request: vi.fn(async () => []) };
    vi.stubGlobal("okxwallet", okx);
    const announce = () => {
      announceWallet("OKX Wallet", "com.okex.wallet", okx);
      announceWallet("OKX Wallet", "example.other", other);
    };
    const config = createWagmiConfig();
    const view = render(<CandidateDWalletPicker open onClose={() => {}} />, {
      wrapper: testWrapper(config),
    });
    // Let wagmi finish hydrating before the late discovery events.
    await act(async () => void fireEvent.click(screen.getByText("More wallets")));
    act(announce);
    const rows = screen.getAllByRole("button", { name: "OKX Wallet" });
    expect(rows).toHaveLength(2);
    fireEvent.click(rows[0]);
    await waitFor(() => expect(config.state.status).toBe("connected"), WAIT);
    expect(getAccount(config).connector?.id).toBe("com.okex.wallet");
    expect(other.request).not.toHaveBeenCalled();
    view.unmount();
    await disconnect(config);
    expect(okx.request).toHaveBeenCalledWith(
      expect.objectContaining({ method: "wallet_revokePermissions" }),
    );
    okx.request.mockClear();

    window.addEventListener("eip6963:requestProvider", announce, { once: true });
    const reloaded = createWagmiConfig();
    const injected = reloaded.connectors.filter((c) => c.type === "injected");
    expect(injected.map((c) => c.id)).toEqual(
      expect.arrayContaining(["com.okex.wallet", "example.other"]),
    );
    expect(injected.some((c) => c.id === "okx")).toBe(false);
    await reconnect(reloaded, { connectors: injected });
    expect(reloaded.state.status).toBe("disconnected");
    expect(okx.request).not.toHaveBeenCalled();
    expect(other.request).toHaveBeenCalledWith({ method: "eth_accounts" });
    expect(localStorage.getItem("wagmi.store") ?? "").not.toContain(TEST_WALLET);
  },
  testBudget({ renders: 1, waits: 1 }),
);

it(
  "returns to the wallet list when a shortcut fails to pair",
  async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
    const config = createWagmiConfig();
    const { more } = pickerWallets(config.connectors);
    const trust = more.find((row) => row.name === "Trust Wallet")!.connector;
    const connect = vi.spyOn(trust, "connect").mockRejectedValue(new Error("User rejected"));
    render(<CandidateDWalletPicker open onClose={() => {}} />, { wrapper: testWrapper(config) });
    fireEvent.click(screen.getByText("More wallets"));
    fireEvent.click(screen.getByRole("button", { name: "Trust Wallet" }));
    await screen.findByRole("alert", {}, WAIT);
    expect(connect).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "WalletConnect" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open Trust Wallet" })).toBeNull();
  },
  testBudget({ renders: 1, waits: 1 }),
);
