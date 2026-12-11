// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { WalletProvider } from "../../components/WalletProvider.js";
import { CandidateDWalletPicker } from "./CandidateDWalletPicker.js";

afterEach(cleanup);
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

it("shows three recommended wallet rows, then a labelled disclosure", () => {
  render(
    <WalletProvider>
      <CandidateDWalletPicker open onClose={() => undefined} />
    </WalletProvider>,
  );
  const dialog = screen.getByRole("dialog", { name: "Connect wallet" });
  const rows = dialog.querySelectorAll(":scope > section > .cd-wallet-picker__rows > button");
  expect(rows).toHaveLength(3);
  for (const row of rows) expect(row.classList.contains("cd-wallet-picker__row")).toBe(true);
  expect(within(dialog).getByText("More wallets")).toBeTruthy();
  const details = dialog.querySelector("details");
  expect(details?.open).toBe(false);
  fireEvent.click(within(dialog).getByText("More wallets"));
  expect(details?.open).toBe(true);
  expect(details?.querySelectorAll("button").length).toBeGreaterThan(0);
  expect(document.activeElement).toBe(rows[0]);
});

it("closes with Escape", () => {
  const onClose = vi.fn();
  render(
    <WalletProvider>
      <CandidateDWalletPicker open onClose={onClose} />
    </WalletProvider>,
  );
  fireEvent.keyDown(screen.getByRole("dialog", { name: "Connect wallet" }), { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});
