// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { WalletProvider } from "../../components/WalletProvider.js";
import { CandidateDWalletPicker } from "./CandidateDWalletPicker.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

const renderPicker = (onClose: () => void = () => undefined) => {
  // RainbowKit 2.2.10 measures on mount and leaves its debounce armed on unmount.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    render(
      <WalletProvider>
        <CandidateDWalletPicker open onClose={onClose} />
      </WalletProvider>,
    );
    // Revisit this if another mount timer would also advance.
    expect(vi.getTimerCount()).toBe(1);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
  return screen.getByRole("dialog", { name: "Connect wallet" });
};

const names = (rows: Iterable<Element>) =>
  Array.from(rows, (row) => row.querySelector("span")?.textContent);

it("names each wallet once: WalletConnect-backed wallets are not merged", () => {
  const dialog = renderPicker();
  const recommended = dialog.querySelectorAll(
    ":scope > section > .cd-wallet-picker__rows > button",
  );
  // MetaMask without its extension, WalletConnect, Rainbow and Ledger all use
  // the connector id `walletConnect`; each keeps its own row and name.
  expect(names(recommended)).toEqual(["Coinbase Wallet", "MetaMask", "WalletConnect"]);
  const more = names(dialog.querySelectorAll(".cd-wallet-picker__more button"));
  expect(more).toEqual(expect.arrayContaining(["Rainbow", "Ledger", "Base Account"]));
  // Safe works only inside the Safe app; no provider means no bare Injected row.
  expect(more).not.toContain("Safe");
  expect(more).not.toContain("Injected");
  const all = [...names(recommended), ...more];
  expect(new Set(all).size).toBe(all.length);
});

it("draws each wallet's own icon", async () => {
  const dialog = renderPicker();
  await waitFor(() => {
    for (const row of dialog.querySelectorAll(".cd-wallet-picker__row"))
      expect(row.querySelector("img")?.getAttribute("src")).toMatch(/^(data:|https?:|\/)/);
  });
});

it("opens with the first wallet focused and a closed labelled disclosure", () => {
  const dialog = renderPicker();
  const details = dialog.querySelector("details");
  expect(details?.open).toBe(false);
  expect(document.activeElement?.textContent).toBe("Coinbase Wallet");
  fireEvent.click(within(dialog).getByText("More wallets"));
  expect(details?.open).toBe(true);
});

it("wraps Tab inside the dialog, skipping rows hidden in the closed disclosure", () => {
  const dialog = renderPicker();
  const close = within(dialog).getByRole("button", { name: "Close" });
  const summary = within(dialog).getByText("More wallets");
  // The summary is the last stop while More is closed: Tab wraps to Close.
  summary.focus();
  fireEvent.keyDown(summary, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(summary);
  // Open, the last More row is the last stop.
  fireEvent.click(summary);
  const moreRows = dialog.querySelectorAll<HTMLElement>(".cd-wallet-picker__more button");
  const last = moreRows[moreRows.length - 1] as HTMLElement;
  close.focus();
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(last);
});

it("closes with Escape", () => {
  const onClose = vi.fn();
  const dialog = renderPicker(onClose);
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});
