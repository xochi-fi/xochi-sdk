// @vitest-environment jsdom

/**
 * The Candidate D swap card's form, as the real SwapPanel renders it, kept in
 * `test/fixtures/candidate-d-swap-dom.json` for the Chromium layout suite
 * (candidateDSwap.browser.test.tsx), which cannot mount the widget itself.
 * This test fails when the fixture no longer matches the markup; rewrite it
 * with `UPDATE_FIXTURES=1 npx vitest run src/pages/trade/candidateDSwapDom.test.tsx`.
 *
 * States: disconnected; quoted (timer, balances, All); over the balance;
 * under the route's minimum; declined over the route's maximum (Max on To);
 * same token and chain (Transfer possible). `UPDATE_FIXTURES=1` rewrites the
 * states that ran and keeps the others.
 * The timer's seconds are normalised, the only part that moves.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QuoteResponseSchema, findTokenBySymbol } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub, L1_STEALTH_CAPABILITIES } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/candidate-d-swap-dom.json");
const SWAP_STATES = [
  "disconnected",
  "quoted",
  "exceeds",
  "limits",
  "declined",
  "transfer",
] as const;
type State = (typeof SWAP_STATES)[number];

const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<State, string>;
const captured: Partial<Record<State, string>> = {};
const update = process.env.UPDATE_FIXTURES === "1";

const quoted = () =>
  apiStub({
    "/api/intent/quote": {
      body: QuoteResponseSchema.parse(quoteWire({ to_amount: "19900000", cost_bps: 22 })),
    },
  });

/** The form's markup, the timer's moving parts made constant. */
const form = (): string => {
  const element = document.querySelector(".trade-card__form");
  if (!element) throw new Error("no form");
  return element.outerHTML
    .replace(/New quote in \d+s/g, "New quote in 30s")
    .replace(/New quote in \d+ seconds?/g, "New quote in 30 seconds")
    .replace(/stroke-dasharray="[\d.]+ 28.3"/g, 'stroke-dasharray="20.00 28.3"');
};

const payAmount = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>("#swap-pay-amount");
  if (!input) throw new Error("pay amount field not rendered");
  return input;
};

beforeEach(() => intentAPI.clearQuoteCache());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
});
afterAll(() => {
  // Merged, so a run filtered to some states (-t) keeps the others.
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ ...stored, ...captured }, null, 2)}\n`);
});

const check = (state: State): void => {
  captured[state] = form();
  if (!update) expect(captured[state]).toBe(stored[state]);
};

describe("Candidate D swap card fixture", () => {
  it("matches disconnected", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel look="candidate-d" onTransfer={() => undefined} />);
    check("disconnected");
  });

  it("matches quoted", async () => {
    vi.stubGlobal("fetch", quoted());
    await renderTrade(<SwapPanel look="candidate-d" onTransfer={() => undefined} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    await screen.findByRole("timer", { name: /^New quote/ }, WAIT);
    await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(2), WAIT);
    check("quoted");
  });

  it("matches over the balance", async () => {
    vi.stubGlobal("fetch", quoted());
    await renderTrade(<SwapPanel look="candidate-d" onTransfer={() => undefined} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 2_610_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    await screen.findByRole("timer", { name: /^New quote/ }, WAIT);
    await waitFor(() => expect(document.querySelector(".cd-note--warn")).not.toBeNull(), WAIT);
    check("exceeds");
  });

  it("matches under the minimum", async () => {
    const body = L1_STEALTH_CAPABILITIES.body as { capabilities: Record<string, unknown> };
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/capabilities": {
          body: { ...body, capabilities: { ...body.capabilities, order_bounds_usd: { min: 5 } } },
        },
      }),
    );
    await renderTrade(<SwapPanel look="candidate-d" onTransfer={() => undefined} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "1" } });
    await waitFor(() => expect(document.querySelector(".cd-note--warn")).not.toBeNull(), WAIT);
    await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(2), WAIT);
    check("limits");
  });

  it("matches a quote declined over the route's maximum", async () => {
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/intent/quote": {
          body: QuoteResponseSchema.parse({
            success: true,
            intent_id: "33333333-3333-3333-3333-333333333333",
            quote_id: "44444444-4444-4444-4444-444444444444",
            can_solve: false,
            expiry: new Date(Date.now() + 60_000).toISOString(),
            error: "This route fills at most 15 USDC right now.",
            error_category: "amount_too_large",
            max_from_amount: "15000000",
            settlement_options: [],
          }),
        },
      }),
    );
    await renderTrade(<SwapPanel look="candidate-d" onTransfer={() => undefined} />, {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    await screen.findByRole("button", { name: /^Set to the most this route fills/ }, WAIT);
    await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(2), WAIT);
    check("declined");
  });

  it("matches the same token on the same chain", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    const usdc = findTokenBySymbol(8453, "USDC");
    if (!usdc) throw new Error("no Base USDC");
    await renderTrade(
      <SwapPanel
        look="candidate-d"
        onTransfer={() => undefined}
        prefill={{
          nonce: 1,
          fromChainId: 8453,
          toChainId: 8453,
          fromToken: usdc.address,
          toToken: usdc.address,
          fromAmount: "5000000",
          settlement: "public",
        }}
      />,
      { connected: true, walletChainId: 8453, tokenBalance: 125_430_000n },
    );
    await screen.findByRole("button", { name: /^Transfer possible/ }, WAIT);
    await waitFor(() => expect(document.querySelectorAll(".cd-balance")).toHaveLength(2), WAIT);
    check("transfer");
  });
});
