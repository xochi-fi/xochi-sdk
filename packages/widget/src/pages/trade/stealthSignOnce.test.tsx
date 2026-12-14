// @vitest-environment jsdom

/**
 * Stealth asks for its key signature once, inside the swap action, and never
 * offers a public send.
 *
 * The owner's rule: once the user has chosen Stealth, nothing suggests sending
 * publicly. And setup is not a step of its own: no "Sign once to set up
 * Stealth." pre-prompt and separate "Set up Stealth" click before the swap
 * button. One click on the swap action derives the keys (the one setup
 * signature) and opens the review on the Stealth quote; the intent signature
 * follows Confirm. Prompts are counted at the mock wallet's RPC.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { querySettlementOption, settlementChosen } from "../../test/look.js";
import { apiStub, renderTrade } from "./harness.js";
import { TOKENS } from "./config.js";
import { SwapPanel } from "./SwapPanel.js";
import { STEALTH_SIGN_WARNING } from "./settlementCopy.js";
import { XOCHI_TYPES } from "@xochi/signer";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

const BASE = 8453;
const ETHEREUM = 1;
const SIGNATURE = `0x${"ab".repeat(64)}1b`;
const KEY_PROMPTS = new Set(["personal_sign", "eth_sign"]);
const INTENT_PROMPTS = new Set(["eth_signTypedData_v4"]);

const signableQuote = (r: Record<string, unknown>) =>
  quoteWire({
    to_amount: "4990000",
    min_to_amount: "4965000",
    claim_info: { factory_address: SIMPLE_ACCOUNT_FACTORY, salt: 0 },
    settlement_options: [{ type: "stealth", available: true }],
    eip712: {
      domain: { name: "Xochi", version: "3", chainId: r.from_chain_id },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        wallet: r.wallet,
        fromChainId: r.from_chain_id,
        toChainId: r.to_chain_id,
        fromToken: r.from_token,
        toToken: r.to_token,
        fromAmount: r.from_amount,
        toAmount: "4990000",
        recipient: r.wallet,
        settlementPreference: r.settlement_preference,
        deadline: Math.floor(Date.now() / 1000) + 300,
      },
    },
  });

const refusedQuote = () =>
  quoteWire({
    can_solve: false,
    error: "Stealth settlement is not supported on this route",
    error_category: "route_unsupported",
  });

const submitButton = (): HTMLButtonElement => {
  const button = document.querySelector<HTMLButtonElement>(".submit-btn");
  if (!button) throw new Error("submit button not rendered");
  return button;
};

/** Any control or line that steers a Stealth order to a public send. */
function expectNoPublicFallback(): void {
  expect(screen.queryByText(/public instead|publicly instead|try the public|choose public/i)).toBe(
    null,
  );
  expect(screen.queryByText("Sign once to set up Stealth.")).toBeNull();
  // The Public option of the mode picker is the only public control, and it is not chosen.
  const publicControls = [...screen.queryAllByRole("button"), ...screen.queryAllByRole("radio")]
    .filter((control) => /public/i.test(control.textContent ?? ""))
    .filter((control) => control !== querySettlementOption(/^Public/));
  expect(publicControls).toEqual([]);
  if (querySettlementOption(/^Public/)) expect(settlementChosen(/^Public/)).toBe("false");
}

async function openStealthOrder(
  answer: (request: Record<string, unknown>) => unknown,
): Promise<{ prompts: string[]; quotes: Record<string, unknown>[] }> {
  const prompts: string[] = [];
  const quotes: Record<string, unknown>[] = [];
  const api = apiStub(
    {
      "/api/intent/quote": {
        answer: (request) => {
          const body = request as Record<string, unknown>;
          quotes.push(body);
          return answer(body);
        },
      },
    },
    { onWalletRpc: (method) => prompts.push(method) },
  );
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("harness.invalid") && typeof init?.body === "string") {
      const body = JSON.parse(init.body) as { id: number; method: string };
      if (INTENT_PROMPTS.has(body.method)) {
        prompts.push(body.method);
        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: SIGNATURE })),
        );
      }
    }
    // A real fetch names the url it answered; the transport refuses a reply that names none.
    return api(input, init).then((response) => {
      Object.defineProperty(response, "url", { value: url });
      return response;
    });
  });

  const baseUsdc = TOKENS[BASE].find((token) => token.symbol === "USDC");
  const ethereumUsdc = TOKENS[ETHEREUM].find((token) => token.symbol === "USDC");
  if (!baseUsdc || !ethereumUsdc) throw new Error("USDC fixture missing");
  await renderTrade(
    <SwapPanel
      prefill={{
        nonce: 1,
        fromChainId: BASE,
        toChainId: ETHEREUM,
        fromToken: baseUsdc.address,
        toToken: ethereumUsdc.address,
        fromAmount: "",
        settlement: "stealth",
      }}
    />,
    { connected: true, walletChainId: BASE, tokenBalance: 10n ** 12n },
  );
  await waitFor(() => expect(settlementChosen(/^Stealth/)).toBe("true"), WAIT);
  fireEvent.change(document.querySelector("#swap-pay-amount") as HTMLInputElement, {
    target: { value: "5" },
  });
  return { prompts, quotes };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  intentAPI.clearQuoteCache();
});

describe("Stealth swap signatures", () => {
  it("asks for the key signature once, inside the swap action, then the intent signature", async () => {
    const { prompts, quotes } = await openStealthOrder(signableQuote);
    const keyPrompts = () => prompts.filter((method) => KEY_PROMPTS.has(method));
    const intentPrompts = () => prompts.filter((method) => INTENT_PROMPTS.has(method));

    // Before the click: the swap action itself, live, and nothing asked yet.
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    expect(submitButton().textContent).toMatch(/^(Bridge|Swap) USDC/);
    expect(screen.queryByRole("button", { name: /Set up Stealth/ })).toBeNull();
    expect(keyPrompts()).toEqual([]);
    expect(quotes).toEqual([]);
    expectNoPublicFallback();
    // The key signature is the Stealth key seed: said before it is asked for.
    expect(screen.getByText(STEALTH_SIGN_WARNING)).toBeTruthy();

    // One click: the key signature, the Stealth quote, and the review opens.
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy(), WAIT);
    expect(keyPrompts()).toHaveLength(1);
    expect(intentPrompts()).toEqual([]);
    expect(screen.queryByText(STEALTH_SIGN_WARNING)).toBeNull();
    expect(quotes.length).toBeGreaterThan(0);
    expect(
      quotes.every(
        (q) => q.settlement_preference === "stealth" && q.stealth_meta_address !== undefined,
      ),
    ).toBe(true);
    expectNoPublicFallback();

    // Confirm: the intent signature, and no second key signature.
    fireEvent.click(screen.getByRole("button", { name: "Confirm swap" }));
    await waitFor(() => expect(intentPrompts()).toHaveLength(1), WAIT);
    expect(keyPrompts()).toHaveLength(1);
  });

  it("offers no public send when the solver refuses the Stealth route", async () => {
    const { prompts } = await openStealthOrder(refusedQuote);
    await waitFor(() => expect(submitButton().disabled).toBe(false), WAIT);
    fireEvent.click(submitButton());
    await waitFor(
      () => expect(screen.getByText("Stealth isn't available for this route")).toBeTruthy(),
      WAIT,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(prompts.filter((method) => KEY_PROMPTS.has(method))).toHaveLength(1);
    expectNoPublicFallback();
  });
});
