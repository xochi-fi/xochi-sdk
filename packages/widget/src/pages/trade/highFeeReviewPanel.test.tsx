// @vitest-environment jsdom

/**
 * The high-fee review card in the swap panel: its amounts read at each token's
 * decimals like the rest of the quote UI, and the receive field states the
 * reviewed payout while the card is open (a declined quote has no other payout).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { intentAPI } from "../../lib/intentAPI.js";
import { L1_STEALTH_CAPABILITIES, apiStub, renderTrade } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { SwapPanelD } from "../../test/SwapPanelD.js";
import { candidateD } from "../../test/look.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 2 }) });

let quotes: Record<string, unknown>[] = [];

function review(request: Record<string, unknown>) {
  return {
    success: true,
    can_solve: false,
    intent_id: "xi_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    quote_id: "xq_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    expiry: new Date(Date.now() + 30_000).toISOString(),
    error: "Amount too small for this route.",
    error_category: "amount_too_small",
    from_amount: request.from_amount,
    // Six-decimal tokens on both legs, with more precision than the UI shows.
    to_amount: "1953456",
    min_to_amount: "1940251",
    estimated_gas_cost: "0.05",
    cost_bps: 250,
    fee_denomination: "origin",
    settlement_options: [],
    high_fee_acknowledgement_required: true,
  };
}

beforeEach(() => {
  quotes = [];
  intentAPI.clearQuoteCache();
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/intent/quote": {
        answer: (request) => {
          const body = request as Record<string, unknown>;
          quotes.push(body);
          return review(body);
        },
      },
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
});

const field = (id: string): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>(`#${id}`);
  if (!input) throw new Error(`${id} not rendered`);
  return input;
};

describe("high-fee review in the swap panel", () => {
  it("formats the reviewed terms and shows the reviewed payout in the receive field", async () => {
    await renderTrade(<SwapPanel enableHighFeeAcknowledgement />, { connected: true });
    expect(field("swap-receive-amount").value).toBe("");
    fireEvent.change(field("swap-pay-amount"), { target: { value: "2" } });

    await screen.findByText("High fee for this small transfer", undefined, WAIT);
    // Candidate D leaves out what its From and To cards show just above.
    const repeated = candidateD() ? 0 : 1;
    expect(screen.queryAllByText("2 USDC")).toHaveLength(repeated);
    expect(screen.queryAllByText("1.9534 USDC")).toHaveLength(repeated);
    expect(screen.getByText("$0.05")).toBeTruthy();
    expect(screen.getByText("1.9402 USDC")).toBeTruthy();
    expect(field("swap-receive-amount").value).toBe("1.9534");
    expect(quotes).toHaveLength(1);
    // One action and one fee row: the card's own action stands in for the
    // panel's submit, which would otherwise read "Quote failed".
    expect(document.querySelector(".submit-btn")).toBeNull();
    expect(screen.queryByText("Quote failed")).toBeNull();
    expect(screen.queryByText("Fee breakdown total")).toBeNull();
    expect(document.querySelectorAll(".high-fee-review__terms dt")).toHaveLength(
      candidateD() ? 2 : 4,
    );

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByText("High fee for this small transfer")).toBeNull();
    expect(field("swap-receive-amount").value).toBe("");
    expect(document.querySelector(".submit-btn")).not.toBeNull();
  });

  it.each(["classic", "candidate-d"])(
    "says what the user pays when they typed the amount to receive (%s)",
    async (look) => {
      const body = structuredClone(L1_STEALTH_CAPABILITIES.body) as {
        capabilities: { routes: Record<string, unknown>[] };
      };
      for (const route of body.capabilities.routes) route.exact_output = true;
      vi.stubGlobal(
        "fetch",
        apiStub({
          "/api/capabilities": { body },
          "/api/intent/quote": {
            answer: (request) => ({
              ...review(request as Record<string, unknown>),
              from_amount: "3500000",
              to_amount: "2000000",
              min_to_amount: "2000000",
              estimated_gas_cost: "1.50",
            }),
          },
        }),
      );
      const Panel = look === "classic" ? SwapPanel : SwapPanelD;
      await renderTrade(<Panel enableHighFeeAcknowledgement />, { connected: true });
      await waitFor(() => expect(field("swap-receive-amount").readOnly).toBe(false), WAIT);
      fireEvent.change(field("swap-receive-amount"), { target: { value: "2" } });
      await screen.findByText("High fee for this small transfer", undefined, WAIT);
      expect(field("swap-pay-amount").value).toBe("");
      expect(screen.getByText("You pay").nextElementSibling?.textContent).toBe("3.5 USDC");
    },
  );

  it("says a failed sign-in in the title's place, not on a line of its own", async () => {
    await renderTrade(<SwapPanelD enableHighFeeAcknowledgement />, { connected: true });
    fireEvent.change(field("swap-pay-amount"), { target: { value: "2" } });
    await screen.findByText("High fee for this small transfer", undefined, WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Sign in to review high fees" }));
    const failed = await screen.findByText("Sign-in failed. Try again.", undefined, WAIT);
    expect(failed.getAttribute("role")).toBe("status");
    expect(screen.queryByText("High fee for this small transfer")).toBeNull();
  });
});
