// @vitest-environment jsdom

import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { pairingConfig } from "../../test/pairingHarness.js";
import { WalletConnectRedirect } from "../../components/WalletProvider.js";
import { configureWidget } from "../../config.js";
import { useStealth } from "../../hooks/useStealth.js";
import * as qr from "../../lib/qr.js";
import { testBudget } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderTrade } from "./harness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 1 }) });

// A Candidate D frame on a classic deployment. Exercise Trade's own Connect
// button, the real wagmi mutation and the picker portaled outside the frame.
beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.invalid",
    embedPresentations: ["candidate-d"],
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});
beforeEach(() => {
  vi.stubGlobal("fetch", apiStub({}));
  window.history.replaceState({}, "", "/embed?presentation=candidate-d&toChain=42161");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/");
});

const dialog = () => screen.getByRole("dialog", { name: "Connect wallet" });
const button = (name: string) => within(dialog()).getByRole("button", { name });
const choose = (name = "WalletConnect") => act(async () => void fireEvent.click(button(name)));

it("recovers only the picker, once per opening, without replaying the pending request", async () => {
  const { config, connect, display, provider } = pairingConfig();
  const mounted = vi.fn();
  function StealthProbe() {
    // The provider owns this stable reader. Never derive or read keys here.
    const { getKeys } = useStealth();
    useEffect(() => {
      mounted();
    }, [getKeys]);
    return null;
  }
  const { container } = await renderTrade(
    <>
      <StealthProbe />
      <Trade look={FULL_LOOK} />
    </>,
    { config },
  );
  const amount = screen.getByLabelText<HTMLInputElement>("From");
  fireEvent.change(amount, { target: { value: "12.34" } });
  const trigger = screen.getByRole("button", { name: "Connect wallet" });
  trigger.focus();
  fireEvent.click(trigger);
  expect(container.contains(dialog())).toBe(false);
  const listeners = provider.listenerCount("display_uri");
  await choose();
  expect(connect).toHaveBeenCalledOnce();
  // One wagmi forwarder and one listener for the current picker request.
  expect(provider.listenerCount("display_uri")).toBe(listeners + 2);

  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const secret = "wc:private-pairing-data";
  const encoder = vi.spyOn(qr, "buildQrSvg").mockImplementation((value) => {
    throw new Error(value);
  });
  display(secret);
  expect(within(dialog()).getByRole("alert").textContent).toBe("Something went wrong. Try again.");
  expect(dialog().outerHTML).not.toContain(secret);
  expect([...error.mock.calls, ...warn.mock.calls].flat().map(String).join()).not.toContain(secret);
  expect(document.activeElement).toBe(button("Close"));
  expect(provider.listenerCount("display_uri")).toBe(listeners + 1);
  expect(config.state.status).toBe("connecting");
  display("wc:late");
  fireEvent.click(button("Back to wallets"));
  expect(document.activeElement).toBe(button("WalletConnect"));
  expect(connect).toHaveBeenCalledOnce();
  expect(within(dialog()).queryByRole("alert")).toBeNull();

  // A second failure leaves Close and Escape.
  await choose();
  display(secret);
  expect(within(dialog()).queryByRole("button", { name: "Back to wallets" })).toBeNull();
  expect(document.activeElement).toBe(button("Close"));
  fireEvent.keyDown(button("Close"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText("From")).toBe(amount);
  expect(amount.value).toBe("12.34");
  expect(mounted).toHaveBeenCalledOnce();

  fireEvent.click(trigger);
  expect(connect).toHaveBeenCalledTimes(2);
  await choose();
  display(secret);
  encoder.mockRestore();
  fireEvent.click(button("Back to wallets"));
  expect(connect).toHaveBeenCalledTimes(3);
  await choose();
  display("wc:fresh");
  expect(
    within(dialog()).getByRole("img", { name: "QR code to connect WalletConnect" }),
  ).toBeTruthy();
  fireEvent.click(button("Close"));
  expect(provider.listenerCount("display_uri")).toBe(listeners + 1);
  expect(connect).toHaveBeenCalledTimes(4);
});

it("can pair a second row on the same provider after QR recovery", async () => {
  const { config, connect, requests, display } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  await choose();
  expect(connect).toHaveBeenCalledOnce();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const encoder = vi.spyOn(qr, "buildQrSvg").mockImplementation(() => {
    throw new Error("offline fault");
  });
  display("first");
  expect(screen.getByRole("alert").textContent).toBe("Something went wrong. Try again.");
  encoder.mockRestore();
  fireEvent.click(button("Back to wallets"));
  await choose("Rainbow");
  expect(connect).toHaveBeenCalledTimes(2);
  display("second");
  expect(screen.queryByRole("img", { name: "QR code to connect Rainbow" })).toBeTruthy();
  await act(async () => requests[0].reject(new Error("declined")));
  expect(screen.queryByRole("img", { name: "QR code to connect Rainbow" })).toBeTruthy();
  await act(async () => requests[1].resolve());
  expect(config.state.current).toBe(config.connectors[1].uid);
});

it("honors a late first approval without sending the second wallet a link after close", async () => {
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("iPhone");
  const { config, requests, connect, display, provider, mobile } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  await choose();
  display("#first");
  fireEvent.click(button("Back to wallets"));
  await choose("Rainbow");
  await act(async () => requests[0].resolve());
  expect(config.state.current).toBe(config.connectors[0].uid);
  expect(screen.queryByRole("dialog")).toBeNull();
  display("#late");
  expect(mobile[1]).not.toHaveBeenCalled();
  expect(window.location.hash).toBe("#first");
  await act(async () => requests[1].reject(new Error("declined")));
  expect(provider.listenerCount("display_uri")).toBe(0);
  expect(config.state.current).toBe(config.connectors[0].uid);
  expect(connect).toHaveBeenCalledTimes(2);
});

it.each(["Back to wallets", "Close"])(
  "discards a late URI after %s before starting another request",
  async (action) => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("iPhone");
    const { config, connect, display, provider, mobile, requests } = pairingConfig();
    await renderTrade(<Trade look={FULL_LOOK} />, { config });
    const trigger = screen.getByRole("button", { name: "Connect wallet" });
    fireEvent.click(trigger);
    await choose();
    const listeners = provider.listeners("display_uri");
    fireEvent.click(button(action));
    if (action === "Close") fireEvent.click(trigger);
    // Only wagmi's own listener survives. The anonymous event still needs draining.
    expect(
      provider.listeners("display_uri").filter((listener) => listeners.includes(listener)),
    ).toHaveLength(1);
    await choose("Rainbow");
    expect(within(dialog()).getByRole("alert").textContent).toBe("Connection failed. Try again.");
    expect(connect).toHaveBeenCalledOnce();
    display("#late");
    expect(mobile[0]).not.toHaveBeenCalled();
    expect(mobile[1]).not.toHaveBeenCalled();
    expect(provider.listenerCount("display_uri")).toBe(1);
    await choose("Rainbow");
    await act(async () => requests[0].reject(new Error("declined")));
    display("#second");
    expect(window.location.hash).toBe("#rainbow");
    expect(within(dialog()).getByRole("link").getAttribute("href")).toBe("#rainbow");
    expect(connect).toHaveBeenCalledTimes(2);
    expect(provider.listenerCount("display_uri")).toBe(1);
  },
);

it.each(["Ledger", "Rainbow"])(
  "keeps only a matching Send redirect when %s connects in Candidate D Swap",
  async (wallet) => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("iPhone");
    const { config, requests, display } = pairingConfig();
    const key = "WALLETCONNECT_DEEPLINK_CHOICE";
    await renderTrade(
      <>
        <WalletConnectRedirect />
        <Trade look={FULL_LOOK} />
      </>,
      { config },
    );
    // Send opens RainbowKit. Its mobile button records the choice before approval.
    fireEvent.click(screen.getByRole("tab", { name: "Transfer" }));
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    await act(
      async () =>
        void fireEvent.click(
          within(screen.getByRole("dialog")).getByRole("button", { name: "Rainbow" }),
        ),
    );
    await act(async () => display("#local"));
    await act(async () => requests[0].reject(new Error("declined")));
    fireEvent.keyDown(document, { key: "Escape" });
    const hint = JSON.stringify({ href: "#rainbow", name: "Rainbow" });
    expect(window.localStorage.getItem(key)).toBe(hint);

    fireEvent.click(screen.getByRole("tab", { name: "Swap" }));
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    await choose(wallet);
    display("#fresh");
    expect(window.localStorage.getItem(key)).toBe(hint);
    await act(async () => requests[1].resolve());
    expect(config.state.current).toBe(config.connectors[wallet === "Ledger" ? 2 : 1].uid);
    expect(window.localStorage.getItem(key)).toBe(wallet === "Rainbow" ? hint : null);
  },
);

it("allows a direct wallet after Back while the pairing provider is still silent", async () => {
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("iPhone");
  const { config, coinbase, connect, display, mobile } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  await choose("Rainbow");
  fireEvent.click(button("Back to wallets"));
  await choose("Coinbase Wallet");
  expect(coinbase.connect).toHaveBeenCalledOnce();
  display("#late");
  expect(mobile[1]).not.toHaveBeenCalled();
  expect(window.location.hash).toBe("");
  expect(window.localStorage.getItem("WALLETCONNECT_DEEPLINK_CHOICE")).toBeNull();
  expect(connect).toHaveBeenCalledOnce();
});

it("drops a pending provider lookup on Back and handles a new lookup failure without prompting", async () => {
  const { config, connect, display, provider } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  const lookup = Promise.withResolvers<unknown>();
  vi.spyOn(config.connectors[0], "getProvider").mockReturnValueOnce(lookup.promise);
  vi.spyOn(config.connectors[1], "getProvider").mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  await choose();
  fireEvent.click(button("Back to wallets"));
  await choose("Rainbow");
  expect(within(dialog()).getByRole("alert").textContent).toBe("Connection failed. Try again.");
  await act(async () => lookup.resolve(provider));
  expect(connect).not.toHaveBeenCalled();
  expect(provider.listenerCount("display_uri")).toBe(0);
  await choose("Rainbow");
  display("fresh");
  expect(screen.queryByRole("img", { name: "QR code to connect Rainbow" })).toBeTruthy();
  expect(connect).toHaveBeenCalledOnce();
});

it("cleans up a rejection before display_uri and lets another row connect", async () => {
  const { config, requests, display, provider } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  await choose();
  await act(async () => requests[0].reject(new Error("declined")));
  expect(within(dialog()).getByRole("alert").textContent).toBe("Connection failed. Try again.");
  expect(provider.listenerCount("display_uri")).toBe(1);
  await choose("Rainbow");
  display("second");
  expect(screen.queryByRole("img", { name: "QR code to connect Rainbow" })).toBeTruthy();
  await act(async () => requests[1].resolve());
  expect(provider.listenerCount("display_uri")).toBe(0);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("stops after one user retry even if the wallet list itself cannot render", async () => {
  const { config, connect } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.defineProperty(config.connectors[0], "rkDetails", { value: undefined });
  Object.defineProperty(config.connectors[0], "icon", {
    get() {
      throw new Error("unavailable icon");
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  fireEvent.click(button("Back to wallets"));
  expect(within(dialog()).getAllByRole("button")).toEqual([button("Close")]);
  expect(document.activeElement).toBe(button("Close"));
  fireEvent.click(button("Close"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(connect).not.toHaveBeenCalled();
});

it("keeps the mobile handoff and tap link independent of the QR encoder", async () => {
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("iPhone");
  const { config, display, connect } = pairingConfig();
  const encoder = vi.spyOn(qr, "buildQrSvg");
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  await choose();
  // A local fragment exercises navigation without leaving jsdom.
  display("#pairing");
  expect(window.location.hash).toBe("#pairing");
  const link = within(dialog()).getByRole("link", { name: "Open WalletConnect" });
  expect(link.getAttribute("href")).toBe("#pairing");
  expect(encoder).not.toHaveBeenCalled();
  expect(connect).toHaveBeenCalledOnce();
});

it("leaves a host-owned connection entirely to the host", async () => {
  const requestConnect = vi.fn();
  const { config, connect } = pairingConfig();
  await renderTrade(
    <Trade
      look={FULL_LOOK}
      hostConnection={{ walletUi: () => "host", requestConnect, onWalletUi: () => () => {} }}
    />,
    { config },
  );
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  expect(requestConnect).toHaveBeenCalledOnce();
  expect(connect).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("does not intercept a sibling render failure while the picker is open", async () => {
  function Sibling() {
    const [failed, setFailed] = useState(false);
    if (failed) throw new Error("sibling render failed");
    return <button onClick={() => setFailed(true)}>Fail sibling</button>;
  }
  await renderTrade(
    <>
      <Trade look={FULL_LOOK} />
      <Sibling />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  expect(dialog()).toBeTruthy();
  expect(() => fireEvent.click(screen.getByText("Fail sibling"))).toThrow("sibling render failed");
});
