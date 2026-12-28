// @vitest-environment jsdom

/**
 * Receive amounts (item 404). Where the route's capability row says
 * `exact_output`, the receive field takes a typed amount: it is quoted
 * exact-output and the pay field fills with the input the solver sized. A flip
 * keeps the typed number with its token on every press, as the input on the
 * pay side and as the exact payout on the receive side, so nothing drifts.
 * Without the flag the field stays the read-only payout.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { QuoteResponseSchema } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub, L1_STEALTH_CAPABILITIES } from "./harness.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { OfframpPortContext } from "../../ramp/offramp/port.js";
import { memoryOfframpPort } from "../../test/offrampPort.js";
import { TEST_ACCOUNT } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { settlementOption } from "../../test/look.js";

type QuoteBody = { swap_kind?: string; from_amount?: string; output_amount?: string };

/** Base USDC <-> Arbitrum USDC at a 0.2% fee, priced in either direction. */
const priced = (body: QuoteBody) => {
  if (body.swap_kind === "exact_output") {
    const out = BigInt(String(body.output_amount));
    const from = (out * 1000n + 997n) / 998n;
    return QuoteResponseSchema.parse(
      quoteWire({ from_amount: from.toString(), to_amount: out.toString(), min_to_amount: "1" }),
    );
  }
  const from = BigInt(String(body.from_amount));
  return QuoteResponseSchema.parse(
    quoteWire({
      from_amount: from.toString(),
      to_amount: ((from * 998n) / 1000n).toString(),
      min_to_amount: "1",
    }),
  );
};

/** The default matrix with every USDC route marked exact-output. */
const EXACT_OUTPUT_CAPABILITIES = (() => {
  const body = L1_STEALTH_CAPABILITIES.body as {
    capabilities: { routes: Record<string, unknown>[] };
  };
  return {
    body: {
      ...body,
      capabilities: {
        ...body.capabilities,
        routes: body.capabilities.routes.map((route) => {
          const origin = route.origin as { token: string };
          const destination = route.destination as { kind: string; token: string };
          return destination.kind === "chain" &&
            origin.token === "USDC" &&
            destination.token === "USDC"
            ? { ...route, exact_output: true }
            : route;
        }),
      },
    },
  };
})();

const payField = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>("#swap-pay-amount");
  if (!input) throw new Error("pay amount field not rendered");
  return input;
};
const receiveField = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>("#swap-receive-amount");
  if (!input) throw new Error("receive amount field not rendered");
  return input;
};
const flip = (): void => {
  fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
};

const recordQuotes = (capabilities?: { body: unknown }) => {
  const requested: QuoteBody[] = [];
  vi.stubGlobal(
    "fetch",
    apiStub({
      ...(capabilities ? { "/api/capabilities": capabilities } : {}),
      "/api/intent/quote": {
        answer: (body) => {
          requested.push(body as QuoteBody);
          return priced(body as QuoteBody);
        },
      },
    }),
  );
  return requested;
};
const shape = (b: QuoteBody) =>
  b.swap_kind === "exact_output" ? `out:${b.output_amount}` : `in:${b.from_amount}`;

beforeEach(() => {
  localStorage.clear();
  intentAPI.clearQuoteCache();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
});

describe("receive amount on an exact-output route", () => {
  it(
    "requests a fresh payout after returning from Cash out with a cached mismatched answer",
    async () => {
      const requests: QuoteBody[] = [];
      vi.stubGlobal(
        "fetch",
        apiStub({
          "/api/capabilities": EXACT_OUTPUT_CAPABILITIES,
          "/api/intent/quote": {
            answer: (body) => {
              requests.push(body as QuoteBody);
              const answer = priced(body as QuoteBody);
              // Transport can cache this successful response before the machine
              // notices that its payout is not the one requested.
              return requests.length === 1 ? { ...answer, to_amount: "999999999" } : answer;
            },
          },
        }),
      );
      await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
      await waitFor(() => expect(receiveField().readOnly).toBe(false), WAIT);
      fireEvent.change(receiveField(), { target: { value: "1000" } });
      await waitFor(
        () => expect(document.querySelector('.submit-btn[data-state="failed"]')).toBeTruthy(),
        WAIT,
      );
      fireEvent.click(screen.getByRole("tab", { name: /^(Cash out|Ramp)$/ }));
      expect(document.querySelector('.submit-btn[data-state="failed"]')).toBeNull();
      fireEvent.click(screen.getByRole("tab", { name: "Swap" }));
      await waitFor(() => expect(payField().value).toBe("1,002.004009"), WAIT);
      expect(requests.map(shape)).toEqual(["out:1000000000", "out:1000000000"]);
    },
    testBudget({ renders: 1, waits: 3 }),
  );

  it(
    "quotes the typed payout exact-output and fills the pay field with the sized input",
    async () => {
      const requested = recordQuotes(EXACT_OUTPUT_CAPABILITIES);
      await renderTrade(<SwapPanel />, { connected: true });
      await waitFor(() => expect(receiveField().readOnly).toBe(false), WAIT);

      // Typed over a payout that read "<0.000001".
      fireEvent.change(receiveField(), { target: { value: "<1000" } });
      await waitFor(() => expect(payField().value).toBe("1,002.004009"), WAIT);
      expect(receiveField().value).toBe("1000");
      const last = requested.at(-1);
      expect(last).toMatchObject({ swap_kind: "exact_output", output_amount: "1000000000" });
      expect(last).not.toHaveProperty("from_amount");
    },
    testBudget({ renders: 1, waits: 2 }),
  );

  it(
    "keeps the typed number exactly across ten flips",
    async () => {
      const requested = recordQuotes(EXACT_OUTPUT_CAPABILITIES);
      await renderTrade(<SwapPanel />, { connected: true });
      fireEvent.change(payField(), { target: { value: "1000" } });
      await waitFor(() => expect(receiveField().value).toBe("998"), WAIT);

      for (let i = 1; i <= 10; i++) {
        flip();
        if (i % 2 === 1) {
          // The entered USDC is now the payout: received exactly, paid as sized.
          await waitFor(() => expect(receiveField().value).toBe("1000"), WAIT);
          await waitFor(() => expect(payField().value).toBe("1,002.004009"), WAIT);
        } else {
          await waitFor(() => expect(payField().value).toBe("1000"), WAIT);
          await waitFor(() => expect(receiveField().value).toBe("998"), WAIT);
        }
      }
      // Two questions, ever: 1000 in, and 1000 out.
      expect(new Set(requested.map(shape))).toEqual(new Set(["in:1000000000", "out:1000000000"]));
    },
    testBudget({ renders: 1, waits: 21 }),
  );
});

describe("receive amount without the capability", () => {
  it(
    "stays the read-only payout, and a flip falls back to the exact-input stand-in",
    async () => {
      const requested = recordQuotes();
      await renderTrade(<SwapPanel />, { connected: true });
      fireEvent.change(payField(), { target: { value: "1000" } });
      await waitFor(() => expect(receiveField().value).toBe("998"), WAIT);
      expect(receiveField().readOnly).toBe(true);

      flip();
      await waitFor(() => expect(payField().value).toBe("998"), WAIT);
      await waitFor(() => expect(receiveField().value).toBe("996.004"), WAIT);
      expect(requested.every((b) => b.swap_kind === undefined)).toBe(true);
    },
    testBudget({ renders: 1, waits: 3 }),
  );
});

describe("receive amount for a guest choosing Stealth", () => {
  afterEach(() => window.history.replaceState({}, "", "/"));

  it(
    "keeps the typed amount and asks for a wallet, keyed on the receive side",
    async () => {
      const requested = recordQuotes(EXACT_OUTPUT_CAPABILITIES);
      window.history.replaceState({}, "", "/?fromChain=8453&toChain=1&sell=USDC&buy=USDC");
      await renderTrade(<SwapPanel />);
      const stealth = (): HTMLButtonElement => settlementOption(/^Stealth/) as HTMLButtonElement;
      await waitFor(() => {
        expect(stealth().disabled).toBe(false);
        expect(receiveField().readOnly).toBe(false);
      }, WAIT);
      fireEvent.click(stealth());

      fireEvent.change(receiveField(), { target: { value: "1000" } });
      await waitFor(
        () => expect(screen.getByText("Connect a wallet to price Stealth")).toBeTruthy(),
        WAIT,
      );
      // The typed number stays, and stays editable; nothing is priced for a guest.
      expect(receiveField().value).toBe("1000");
      expect(receiveField().readOnly).toBe(false);
      expect(payField().value).toBe("");
      expect(requested.filter((b) => b.swap_kind === "exact_output")).toEqual([]);
    },
    testBudget({ renders: 1, waits: 2 }),
  );
});

it("removes only the failed chain's funding choices after a refresh error", async () => {
  recordQuotes(EXACT_OUTPUT_CAPABILITIES);
  const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
  port.spendable = async () => 0n;
  let client!: QueryClient;
  function CashOut() {
    client = useQueryClient();
    return (
      <OfframpPortContext value={port}>
        <Trade look={FULL_LOOK} embed={{ initialMode: "offramp" }} />
      </OfframpPortContext>
    );
  }
  await renderTrade(<CashOut />, { connected: true, tokenBalance: 100000000n });
  fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "5" } });
  const arb = { name: /^Use .* USDC on Arbitrum/ };
  const eth = { name: /^Use .* USDC on Ethereum/ };
  await screen.findByRole("button", arb, WAIT);
  await screen.findByRole("button", eth, WAIT);
  const query = client.getQueryCache().find({
    queryKey: ["readContracts", { contracts: [{ chainId: 42161 }] }],
    exact: false,
  })!;
  const prior = query.state.data;
  await act(async () => {
    await expect(
      client.fetchQuery({
        queryKey: query.queryKey,
        queryFn: async () => {
          throw new Error("Arbitrum offline");
        },
        staleTime: 0,
      }),
    ).rejects.toThrow("Arbitrum offline");
  });
  expect(query.state.data).toBe(prior);
  await waitFor(() => expect(screen.queryByRole("button", arb)).toBeNull());
  expect(screen.getByRole("button", eth)).toBeTruthy();
  act(() => {
    client.setQueryData(query.queryKey, prior);
  });
  await screen.findByRole("button", arb, WAIT);
  expect(port.signed).toEqual([]);
});

it("states a small balance as <0.01 among Cash out's funding choices", async () => {
  recordQuotes(EXACT_OUTPUT_CAPABILITIES);
  const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
  port.spendable = async () => 0n;
  await renderTrade(
    <OfframpPortContext value={port}>
      <Trade look={FULL_LOOK} embed={{ initialMode: "offramp" }} />
    </OfframpPortContext>,
    { connected: true, tokenBalance: 4_000n },
  );
  fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "5" } });
  const choice = { name: "Use <0.01 USDC on Arbitrum" };
  expect((await screen.findByRole("button", choice, WAIT)).textContent).toContain("<0.01");
});

it.each([true, false])(
  "returns to the preserved Cash out draft after funding (exact output %s)",
  async (exact) => {
    recordQuotes(exact ? EXACT_OUTPUT_CAPABILITIES : { body: L1_STEALTH_CAPABILITIES.body });
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    port.spendable = vi.fn().mockResolvedValueOnce(1250000n).mockResolvedValue(5500000n);
    const discovery = vi.spyOn((await port.runtime(TEST_ACCOUNT)).provider, "capabilities");
    await renderTrade(
      <OfframpPortContext value={port}>
        <Trade look={FULL_LOOK} embed={{ initialMode: "offramp" }} />
      </OfframpPortContext>,
      { connected: true, tokenBalance: 100000000n },
    );
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "5.5" } });
    await screen.findByText(/^Need 4\.25 more/, {}, WAIT);
    const bridge = await screen.findByRole("button", { name: /^Use .* USDC on Arbitrum/ }, WAIT);
    expect(discovery).not.toHaveBeenCalled();
    fireEvent.click(bridge);
    await waitFor(() => expect(receiveField().value).toBe(exact ? "4.25" : ""), WAIT);
    expect(payField().value).toBe("");
    fireEvent.click(screen.getByRole("tab", { name: /^(Cash out|Ramp)$/ }));
    expect(screen.getByLabelText("USDC to cash out")).toHaveProperty("value", "5.5");
    await waitFor(() => expect(discovery).toHaveBeenCalledOnce(), WAIT);
    expect(port.spendable).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/^Need /)).toBeNull();
    expect(port.signed).toEqual([]);
  },
);
