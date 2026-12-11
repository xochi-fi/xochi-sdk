// @vitest-environment jsdom

/**
 * Repeated flips settle; they do not drift.
 *
 * The flip used to carry the quote's OUTPUT into the pay field. Each flip then
 * quoted the previous output net of fees, so pressing it repeatedly walked the
 * amounts down (1000 -> 998 -> 996 ...). The pay field now re-denominates from
 * the amount the user entered (`flipCarry.ts`), so ten flips alternate between
 * exactly two figures. And a flip supersedes any quote still in the air: its
 * request is aborted and its late answer never lands over the newer one.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { QuoteResponseSchema } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

/** The default pair is Base USDC -> Arbitrum USDC: 6 decimals on both legs, 0.2% fees. */
const priced = (fromAmount: string, toAmount?: string) =>
  QuoteResponseSchema.parse(
    quoteWire({
      to_amount: toAmount ?? ((BigInt(fromAmount) * 998n) / 1000n).toString(),
      min_to_amount: "1",
      cost_bps: 20,
    }),
  );

const payAmount = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>("#swap-pay-amount");
  if (!input) throw new Error("pay amount field not rendered");
  return input;
};
const receiveAmount = (): string =>
  document.querySelector<HTMLInputElement>("#swap-receive-amount")?.value ?? "";
const flip = (): void => {
  fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
};

beforeEach(() => {
  localStorage.clear();
  intentAPI.clearQuoteCache();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
});

describe("ten flips in a row", () => {
  it(
    "alternate between the entered amount and its quoted payout",
    async () => {
      const requested: string[] = [];
      vi.stubGlobal(
        "fetch",
        apiStub({
          "/api/intent/quote": {
            answer: (body) => {
              const from = String((body as { from_amount: string }).from_amount);
              requested.push(from);
              return priced(from);
            },
          },
        }),
      );
      await renderTrade(<SwapPanel />, { connected: true });
      fireEvent.change(payAmount(), { target: { value: "1000" } });
      await waitFor(() => expect(receiveAmount()).toBe("998"), WAIT);

      for (let i = 1; i <= 10; i++) {
        flip();
        const pay = i % 2 === 1 ? "998" : "1000";
        const receive = i % 2 === 1 ? "996.004" : "998";
        await waitFor(() => expect(payAmount().value).toBe(pay), WAIT);
        await waitFor(() => expect(receiveAmount()).toBe(receive), WAIT);
      }
      // Only the two nominal sizes were ever priced: nothing crept.
      expect(new Set(requested)).toEqual(new Set(["1000000000", "998000000"]));
    },
    testBudget({ renders: 1, waits: 21 }),
  );

  it(
    "abort every superseded quote and land only the latest",
    async () => {
      const held: { from: string; signal: AbortSignal; answer: (to?: string) => void }[] = [];
      let hold = false;
      const stub = apiStub({
        "/api/intent/quote": {
          answer: (body) => priced(String((body as { from_amount: string }).from_amount)),
        },
      });
      vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (!hold || !url.includes("/api/intent/quote")) return stub(input, init);
        const from = String(JSON.parse(String(init?.body)).from_amount);
        const { promise, resolve } = Promise.withResolvers<Response>();
        held.push({
          from,
          signal: init?.signal as AbortSignal,
          answer: (to) =>
            resolve(
              new Response(JSON.stringify(priced(from, to)), {
                headers: { "content-type": "application/json" },
              }),
            ),
        });
        return promise;
      });
      await renderTrade(<SwapPanel />, { connected: true });
      fireEvent.change(payAmount(), { target: { value: "1000" } });
      await waitFor(() => expect(receiveAmount()).toBe("998"), WAIT);

      hold = true;
      for (let i = 1; i <= 10; i++) {
        flip();
        // The client's quote cache would answer the entered size without a
        // request; this test is about the wire.
        intentAPI.clearQuoteCache();
        // Let each flip's debounced request reach the wire before the next flip.
        await waitFor(() => expect(held).toHaveLength(i), WAIT);
      }
      expect(payAmount().value).toBe("1000");
      expect(held.map((h) => h.from)).toEqual(
        Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? "998000000" : "1000000000")),
      );
      // Every request but the last was cancelled by the flip after it.
      expect(held.slice(0, -1).every((h) => h.signal.aborted)).toBe(true);
      expect(held[9].signal.aborted).toBe(false);

      // The latest answers first; the stale ones then answer with a figure
      // that must never reach the form.
      held[9].answer();
      await waitFor(() => expect(receiveAmount()).toBe("998"), WAIT);
      for (const h of held.slice(0, -1)) h.answer("1");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(receiveAmount()).toBe("998");
      expect(payAmount().value).toBe("1000");
    },
    testBudget({ renders: 1, waits: 12 }),
  );
});
