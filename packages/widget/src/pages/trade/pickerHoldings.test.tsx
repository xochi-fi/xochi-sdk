// @vitest-environment jsdom

/**
 * The token picker's "Your tokens" Max on the real swap form: the pick commits,
 * then the form's own Max fills the new token's balance, with focus on the
 * amount.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QuoteResponseSchema } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/intent/quote": {
        body: QuoteResponseSchema.parse(quoteWire({ to_amount: "19900000", cost_bps: 22 })),
      },
    }),
  );
  intentAPI.clearQuoteCache();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
});

const payAmount = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>("#swap-pay-amount");
  if (!input) throw new Error("pay amount field not rendered");
  return input;
};

describe("Your tokens in the pay picker", () => {
  it("Max picks the token and fills its balance through the form's Max", async () => {
    await renderTrade(<SwapPanel />, { connected: true, tokenBalance: 2_619_999n });
    fireEvent.change(payAmount(), { target: { value: "1" } });

    const payTrigger = (): HTMLElement =>
      screen.getAllByRole("button", { name: / - Change token$/ })[0];
    const before = payTrigger().getAttribute("aria-label");
    fireEvent.click(payTrigger());
    const held = await screen.findByRole("group", { name: "Your tokens" }, WAIT);
    const offers = await within(held).findAllByRole("button", { name: /^Use max balance: / }, WAIT);
    // A held token other than the current pay token, so the pick itself is
    // visible. The harness funds every 6-decimal stable with the same balance.
    const other = offers.find(
      (button) => !before?.startsWith(`${button.getAttribute("aria-label")?.split(" ").pop()} `),
    );
    if (!other) throw new Error("no other held token offered");
    const symbol = other.getAttribute("aria-label")?.split(" ").pop() ?? "";
    fireEvent.click(other);

    await waitFor(
      () => expect(payTrigger().getAttribute("aria-label")).toBe(`${symbol} - Change token`),
      WAIT,
    );
    await waitFor(() => expect(payAmount().value).toBe("2.619999"), WAIT);
    expect(screen.queryByRole("dialog", { name: "Select token" })).toBeNull();
    expect(document.activeElement).toBe(payAmount());
  });
});
