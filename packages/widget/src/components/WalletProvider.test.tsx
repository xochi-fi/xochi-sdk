// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WalletProvider } from "./WalletProvider.js";

const account = vi.hoisted(() => vi.fn());
vi.mock("wagmi", async (original) => ({
  ...(await original<typeof import("wagmi")>()),
  useAccount: account,
}));
vi.mock("@rainbow-me/rainbowkit", async (original) => ({
  ...(await original<typeof import("@rainbow-me/rainbowkit")>()),
  RainbowKitProvider: () => null,
}));

const key = "WALLETCONNECT_DEEPLINK_CHOICE";
const bare = JSON.stringify({ href: `wc:${"a".repeat(64)}@2`, name: "WalletConnect" });
const provider = () => <WalletProvider theme="light">{null}</WalletProvider>;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem(key);
});

it("forgets a bare pairing redirect only after WalletConnect connects", () => {
  localStorage.setItem(key, bare);
  const connector = { type: "walletConnect", uid: "wc" };
  account.mockReturnValue({ status: "connecting", connector });
  const view = render(provider());
  expect(localStorage.getItem(key)).toBe(bare);
  account.mockReturnValue({ status: "connected", connector: { type: "injected", uid: "ext" } });
  view.rerender(provider());
  expect(localStorage.getItem(key)).toBe(bare);
  account.mockReturnValue({ status: "connected", connector });
  view.rerender(provider());
  expect(localStorage.getItem(key)).toBeNull();
});

it.each([
  JSON.stringify({ href: "rainbow://wc" }),
  JSON.stringify({ href: "https://metamask.app.link/wc" }),
  "invalid",
])("keeps other stored choices (%s)", (value) => {
  account.mockReturnValue({ status: "connected", connector: { type: "walletConnect" } });
  localStorage.setItem(key, value);
  render(provider());
  expect(localStorage.getItem(key)).toBe(value);
});

it("waits for a known WalletConnect wallet before removing a mismatched named choice", () => {
  const hint = JSON.stringify({ href: "#rainbow", name: "Rainbow" });
  localStorage.setItem(key, hint);
  localStorage.setItem("other", "unrelated");
  const ledger = {
    type: "walletConnect",
    uid: "ledger",
    rkDetails: { id: "ledger", name: "Ledger", isRainbowKitConnector: true },
  };
  account.mockReturnValue({ status: "connecting", connector: ledger });
  const view = render(provider());
  expect(localStorage.getItem(key)).toBe(hint);
  for (const connector of [
    { ...ledger, type: "injected", uid: "xochiHost" },
    { type: "walletConnect", uid: "unknown" },
    { ...ledger, rkDetails: { id: "unknown", isRainbowKitConnector: true } },
    {
      type: "walletConnect",
      uid: "generic",
      rkDetails: { id: "walletConnectQr", name: "WalletConnect", isRainbowKitConnector: true },
    },
  ]) {
    account.mockReturnValue({ status: "connected", connector });
    view.rerender(provider());
    expect(localStorage.getItem(key)).toBe(hint);
  }
  account.mockReturnValue({ status: "connected", connector: ledger });
  view.rerender(provider());
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem("other")).toBe("unrelated");
  localStorage.removeItem("other");
});
