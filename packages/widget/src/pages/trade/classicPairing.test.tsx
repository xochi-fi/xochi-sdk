// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { configureWidget } from "../../config.js";
import { testBudget } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderTrade } from "./harness.js";
import { pairingConfig } from "../../test/pairingHarness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 1 }) });
beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.invalid",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});
beforeEach(() => {
  vi.stubGlobal("fetch", apiStub({}));
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("iPhone");
  window.history.replaceState({}, "", "/embed?toChain=42161");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/");
});

const open = () => fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
const click = (name: string) =>
  act(
    async () =>
      void fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name })),
  );
const choice = "WALLETCONNECT_DEEPLINK_CHOICE";

it.each(["Rainbow", "WalletConnect"])(
  "opens only %s on classic retry after a rejection before display_uri",
  async (name) => {
    const { config, connect, requests, display, mobile, provider } = pairingConfig();
    const original = config.connectors;
    await renderTrade(<Trade look={FULL_LOOK} />, { config });
    open();
    await click("WalletConnect");
    expect(connect).toHaveBeenCalledOnce();
    await act(async () => requests[0].reject(new Error("declined")));
    expect(provider.listenerCount("display_uri")).toBe(1); // wagmi's shared forwarder only
    expect(window.localStorage.getItem(choice)).toBeNull();
    await click(name);
    expect(connect).toHaveBeenCalledTimes(2);
    await act(async () => display("#second"));
    const rainbow = name === "Rainbow";
    expect(mobile[0].mock.calls.length).toBe(rainbow ? 0 : 1);
    expect(mobile[1].mock.calls.length).toBe(rainbow ? 1 : 0);
    const href = rainbow ? "#rainbow" : "#second";
    expect(window.location.hash).toBe(href);
    expect(window.localStorage.getItem(choice)).toBe(JSON.stringify({ href, name }));
    await act(async () => requests[1].resolve());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(provider.listenerCount("display_uri")).toBe(0);
    expect(config.connectors).toBe(original);
    const { uid } = original[rainbow ? 1 : 0];
    expect(config.state.current).toBe(uid);
    expect(await config.state.connections.get(uid)?.connector.getProvider()).toBe(provider);
  },
);

it("discards the pending mobile link on close and allows a fresh selection after reopening", async () => {
  const { config, connect, display, mobile, provider } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  open();
  await click("WalletConnect");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => display("#stale"));
  expect(mobile[0]).not.toHaveBeenCalled();
  expect(window.localStorage.getItem(choice)).toBeNull();
  expect(provider.listenerCount("display_uri")).toBe(1);
  open();
  await click("Rainbow");
  await act(async () => display("#second"));
  expect(mobile[1].mock.calls.length).toBe(1);
  expect(window.location.hash).toBe("#rainbow");
  expect(connect).toHaveBeenCalledTimes(2);
});

it("does not start two mobile prompts before an untagged event", async () => {
  const { config, connect, display, mobile } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  open();
  await click("WalletConnect");
  await click("Rainbow");
  expect(connect).toHaveBeenCalledOnce();
  await act(async () => display("#first"));
  expect(mobile[0]).not.toHaveBeenCalled();
  expect(mobile[1]).not.toHaveBeenCalled();
  await click("Rainbow");
  await act(async () => display("#second"));
  expect(mobile[1].mock.calls.length).toBe(1);
  expect(connect).toHaveBeenCalledTimes(2);
});

it.each(["Coinbase", "MetaMask"])(
  "drops the old link as soon as %s is selected, before its chain lookup returns",
  async (name) => {
    const { config, connect, display, mobile, requests, coinbase, metamask } = pairingConfig();
    const selected = name === "MetaMask" ? metamask : coinbase;
    const chain = Promise.withResolvers<number>();
    selected.getChainId.mockReturnValueOnce(chain.promise);
    await renderTrade(<Trade look={FULL_LOOK} />, { config });
    open();
    await click("Rainbow");
    await click(name);
    await act(async () => display("#late"));
    expect(mobile[1]).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("");
    expect(window.localStorage.getItem(choice)).toBeNull();
    expect(selected.connect).not.toHaveBeenCalled();
    await act(async () => chain.resolve(1));
    expect(selected.connect).toHaveBeenCalledOnce();
    await act(async () => requests[0].reject(new Error("declined")));
    expect(connect).toHaveBeenCalledOnce();
    if (name === "MetaMask") {
      await act(async () => void metamask.events.emit("display_uri", "#current"));
      expect(window.location.hash).toBe("#current");
      expect(window.localStorage.getItem(choice)).toBe(JSON.stringify({ href: "#current", name }));
    }
  },
);

it.each(["close", "switch"])("forgets MetaMask's pending link on %s", async (action) => {
  const { config, metamask, coinbase } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  open();
  await click("MetaMask");
  expect(metamask.connect).toHaveBeenCalledOnce();
  if (action === "close") fireEvent.keyDown(document, { key: "Escape" });
  else await click("Coinbase");
  await act(async () => void metamask.events.emit("display_uri", "#late"));
  expect(metamask.events.listenerCount("display_uri")).toBe(0);
  expect(window.location.hash).toBe("");
  expect(window.localStorage.getItem(choice)).toBeNull();
  expect(coinbase.connect).toHaveBeenCalledTimes(action === "close" ? 0 : 1);
});

it("does not start a pending direct connection after closing and reopening", async () => {
  const { config, coinbase, connect } = pairingConfig();
  const chain = Promise.withResolvers<number>();
  coinbase.getChainId.mockReturnValueOnce(chain.promise);
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  open();
  await click("Coinbase");
  fireEvent.keyDown(document, { key: "Escape" });
  open();
  await click("Rainbow");
  await act(async () => chain.resolve(1));
  expect(coinbase.connect).not.toHaveBeenCalled();
  expect(connect).toHaveBeenCalledOnce();
  expect(config.state.status).toBe("connecting");
});

it("bypasses classic wallet selection when the host owns connect", async () => {
  const { config, connect } = pairingConfig();
  const requestConnect = vi.fn();
  await renderTrade(
    <Trade
      look={FULL_LOOK}
      hostConnection={{ walletUi: () => "host", requestConnect, onWalletUi: () => () => {} }}
    />,
    { config },
  );
  open();
  expect(requestConnect).toHaveBeenCalledOnce();
  expect(connect).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});
