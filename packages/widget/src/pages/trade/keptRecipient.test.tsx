// @vitest-environment jsdom

/**
 * A recipient Swap already holds is checked again on every render, whatever put
 * it there: one whose Stealth registration can't be read gets no quote and no
 * swap, one that simply has none is paid. The sheet, which refuses the first
 * itself, is stood in for by a button that hands Swap the recipient.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { quoteWire } from "../../test/intentHarness.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { apiStub, renderTrade } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 2 }) });

const ADDRESS = "0x2222222222222222222222222222222222222222";
const held: { recipient: ResolvedRecipient } = vi.hoisted(() => ({
  recipient: {} as ResolvedRecipient,
}));
vi.mock("./RecipientSheet.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./RecipientSheet.js")>()),
  RecipientSheet: ({ onSelect }: { onSelect: (recipient: ResolvedRecipient) => void }) => (
    <button onClick={() => onSelect(held.recipient)}>Hold</button>
  ),
}));

const quotes = vi.fn((body) => quoteWire({ recipient_address: body.recipient_address }));
beforeEach(() => {
  intentAPI.clearQuoteCache();
  quotes.mockClear();
  vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { answer: quotes } }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([true, false])(
  "pays a held public recipient only if readable (unreadable: %s)",
  async (unreadable) => {
    held.recipient = {
      kind: "ens",
      input: "sealed.eth",
      name: "sealed.eth",
      address: ADDRESS,
      ...(unreadable && { stealthUnreadable: true as const }),
    };
    await renderTrade(<SwapPanel />, { connected: true, tokenBalance: 100_000_000n });
    fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Hold" }, WAIT));
    fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "20" } });
    if (!unreadable) {
      await waitFor(() => expect(quotes.mock.lastCall?.[0].recipient_address).toBe(ADDRESS), WAIT);
      expect(screen.queryByText("Can't pay this address.")).toBeNull();
      return;
    }
    expect(await screen.findByText("Can't pay this address.", {}, WAIT)).toBeTruthy();
    // Past the quote's debounce.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(quotes.mock.calls.some(([body]) => body.recipient_address === ADDRESS)).toBe(false);
  },
);

it("shows the wallet's own balance in To only while the wallet is paid", async () => {
  held.recipient = { kind: "ens", input: "mira.eth", name: "mira.eth", address: ADDRESS };
  await renderTrade(<SwapPanel />, { connected: true, tokenBalance: 100_000_000n });
  const own = () => screen.queryByLabelText(/^Wallet holds 100 USDC on /);
  await waitFor(() => expect(own()).not.toBeNull(), WAIT);
  fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Hold" }, WAIT));
  await screen.findByRole("button", { name: /mira\.eth/ }, WAIT);
  expect(own()).toBeNull();
});
