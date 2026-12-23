// @vitest-environment jsdom

/**
 * The wrong-chain gate reads the wallet's ACTUAL chain (xochi#539).
 *
 * wagmi does not sync a connector chain it has no config for, so `useChainId()`
 * keeps the last configured one while the wallet sits on, say, Metatarz's
 * 31337. A gate keyed on it saw "Base", skipped the switch prompt, and the
 * EIP-712 request then failed inside the wallet as an opaque signing error.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { act, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { UserRejectedRequestError, numberToHex, type EIP1193Provider } from "viem";
import { base } from "wagmi/chains";
import { QuoteResponseSchema } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

// One render per test; waits: the priced receipt, the prompt, an edit's fresh
// quote, the switched CTA and its outcome.
vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

/** Not in the app's wagmi config: Metatarz's Canton mainnet facade. */
const UNCONFIGURED_CHAIN_ID = 31337;

/** Base USDC -> Arbitrum USDC, the panel's default pair: 1000 in, 998 out. */
const quoteBody = QuoteResponseSchema.parse(
  quoteWire({ to_amount: "998000000", min_to_amount: "996000000", cost_bps: 22 }),
);

let walletMethods: string[] = [];
let quoteRequests = 0;

beforeEach(() => {
  walletMethods = [];
  quoteRequests = 0;
  vi.stubGlobal(
    "fetch",
    apiStub(
      { "/api/intent/quote": { answer: () => (quoteRequests++, quoteBody) } },
      { onWalletRpc: (method) => walletMethods.push(method) },
    ),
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

describe("a wallet on an unconfigured chain", () => {
  it("is prompted to switch to the origin and never asked to sign", async () => {
    await renderTrade(<SwapPanel />, {
      connected: true,
      walletChainId: UNCONFIGURED_CHAIN_ID,
      // 10,000 USDC, so the over-balance "Use max (...)" CTA cannot outrank the prompt.
      tokenBalance: 10_000_000_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "1000" } });
    await waitFor(() => expect(document.querySelector(".quote-details")).not.toBeNull(), WAIT);

    const prompt = await screen.findByRole("button", { name: "Switch to Base" }, WAIT);
    const quotedBeforeSwitch = quoteRequests;
    fireEvent.click(prompt);

    // The prompt moves the wallet onto the origin and the same tap carries on
    // into the review, on the quote already held: no second quote, no second
    // tap, and still no signature until the review is confirmed.
    await screen.findByRole("dialog", {}, WAIT);
    expect(quoteRequests).toBe(quotedBeforeSwitch);
    expect(walletMethods).not.toContain("eth_signTypedData_v4");
  });

  it("does nothing more after a declined switch", async () => {
    const rendered = await renderTrade(<SwapPanel />, {
      connected: true,
      walletChainId: UNCONFIGURED_CHAIN_ID,
      tokenBalance: 10_000_000_000n,
    });
    const [connector] = rendered.config.connectors;
    if (!connector) throw new Error("no connector");
    connector.switchChain = async () => {
      throw new UserRejectedRequestError(new Error("declined"));
    };
    fireEvent.change(payAmount(), { target: { value: "1000" } });
    await waitFor(() => expect(document.querySelector(".quote-details")).not.toBeNull(), WAIT);

    fireEvent.click(await screen.findByRole("button", { name: "Switch to Base" }, WAIT));
    await screen.findByText(
      "Switch to Base",
      { selector: "[class*=toast] *, [class*=toast]" },
      WAIT,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Switch to Base" })).toBeTruthy();
    expect(walletMethods).not.toContain("eth_signTypedData_v4");
  });

  it("never opens the review for a switch made by hand after an edit", async () => {
    const rendered = await renderTrade(<SwapPanel />, {
      connected: true,
      walletChainId: UNCONFIGURED_CHAIN_ID,
      tokenBalance: 10_000_000_000n,
    });
    const [connector] = rendered.config.connectors;
    if (!connector) throw new Error("no connector");
    const provider = (await connector.getProvider()) as EIP1193Provider;
    // A wallet that accepts the switch but has not reported the new chain yet.
    connector.switchChain = async () => base;
    fireEvent.change(payAmount(), { target: { value: "1000" } });
    await waitFor(() => expect(document.querySelector(".quote-details")).not.toBeNull(), WAIT);
    fireEvent.click(await screen.findByRole("button", { name: "Switch to Base" }, WAIT));
    await act(async () => {});

    // The user edits the form (and undoes it), then moves the wallet themselves.
    fireEvent.change(payAmount(), { target: { value: "999" } });
    await act(async () => {});
    fireEvent.change(payAmount(), { target: { value: "1000" } });
    await screen.findByRole("button", { name: "Switch to Base" }, WAIT);
    await act(async () => {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: numberToHex(base.id) }],
      });
    });
    await screen.findByRole("button", { name: "Bridge USDC" }, WAIT);
    // Room for a stray submit to open the review before the check.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
