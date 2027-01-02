// @vitest-environment jsdom

import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createConnector } from "wagmi";
import { mock } from "wagmi/connectors";
import { configureWidget } from "../../config.js";
import { useStealth } from "../../hooks/useStealth.js";
import * as qr from "../../lib/qr.js";
import { testBudget, WAIT } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, makeTestConfig, renderTrade, TEST_ACCOUNT } from "./harness.js";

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

// Hold the request open and emit display_uri locally. No wallet SDK or relay.
function pairingConfig() {
  const wallet = mock({ accounts: [TEST_ACCOUNT] });
  const connector = createConnector((options) => ({
    ...wallet(options),
    id: "walletConnect",
    type: "walletConnect",
    name: "WalletConnect",
  }));
  const config = makeTestConfig(0n, false, undefined, connector);
  const row = config.connectors[0];
  const pending = Promise.withResolvers<void>();
  const original = row.connect.bind(row);
  const connect = vi.spyOn(row, "connect").mockImplementation(async (parameters) => {
    await pending.promise;
    return original(parameters);
  });
  const { emitter } = row;
  const display = (data: string) =>
    act(() => emitter.emit("message", { type: "display_uri", data }));
  return { config, connect, emitter, display, pending };
}

const dialog = () => screen.getByRole("dialog", { name: "Connect wallet" });
const button = (name: string) => within(dialog()).getByRole("button", { name });
const choose = () => act(async () => void fireEvent.click(button("WalletConnect")));

it("recovers only the picker, once per opening, without replaying the pending request", async () => {
  const { config, connect, display, emitter } = pairingConfig();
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
  const listeners = emitter.listenerCount("message");
  await choose();
  expect(connect).toHaveBeenCalledOnce();
  expect(emitter.listenerCount("message")).toBe(listeners + 1);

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
  expect(emitter.listenerCount("message")).toBe(listeners);
  expect(config.state.status).toBe("connecting");
  fireEvent.keyDown(button("Close"), { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(button("Back to wallets"));
  fireEvent.keyDown(button("Back to wallets"), { key: "Tab" });
  expect(document.activeElement).toBe(button("Close"));
  display("wc:late");
  fireEvent.click(button("Back to wallets"));
  expect(document.activeElement).toBe(button("WalletConnect"));
  expect(connect).toHaveBeenCalledOnce();
  expect(within(dialog()).queryByRole("alert")).toBeNull();
  display("wc:after-back");
  expect(within(dialog()).queryByRole("img", { name: /QR code/ })).toBeNull();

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
  expect(emitter.listenerCount("message")).toBe(listeners);
  expect(connect).toHaveBeenCalledTimes(4);
});

it.each(["approval", "rejection"])("handles a late %s after the QR fails", async (result) => {
  const { config, display, connect, pending } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
  await choose();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(qr, "buildQrSvg").mockImplementation(() => {
    throw new Error("unavailable encoder");
  });
  display("wc:offline");
  expect(button("Back to wallets")).toBeTruthy();

  if (result === "approval") {
    pending.resolve();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
    expect(config.state.status).toBe("connected");
    expect(config.state.connections.size).toBe(1);
  } else {
    fireEvent.click(button("Back to wallets"));
    pending.reject(new Error("rejected"));
    await waitFor(() => expect(config.state.status).toBe("disconnected"), WAIT);
    expect(document.activeElement).toBe(button("WalletConnect"));
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    expect(config.state.connections.size).toBe(0);
  }
  expect(connect).toHaveBeenCalledOnce();
});

it("stops after one user retry even if the wallet list itself cannot render", async () => {
  const { config, connect } = pairingConfig();
  await renderTrade(<Trade look={FULL_LOOK} />, { config });
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.defineProperty(config.connectors[0], "icon", {
    get() {
      throw new Error("unavailable icon");
    },
  });
  const trigger = screen.getByRole("button", { name: "Connect wallet" });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(button("Back to wallets"));
  expect(within(dialog()).getAllByRole("button")).toEqual([button("Close")]);
  expect(document.activeElement).toBe(button("Close"));
  fireEvent.click(button("Close"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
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
