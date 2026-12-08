// @vitest-environment jsdom

/**
 * The Candidate D swap card (`look: "candidate-d"`; `CandidateDSwap.tsx`) on
 * the real SwapPanel, with the same hooks and handlers as classic:
 *   - settlement is one radio group, Public / Stealth / Shielded, the chosen
 *     one checked and the only tab stop; arrows, Home and End move and choose;
 *   - the order line says Market and offers no Limit (D2);
 *   - From and To cards: the wallet (Connect, then the address and
 *     Disconnect), the token button naming token and network, Balance with
 *     All;
 *   - the notes say what they are in words, with an icon, and the existing
 *     live region announces them: Exceeds balance, Outside limits (with the
 *     minimum), Transfer possible (a button that opens Transfer, D5);
 *   - the quote's "New quote in Ns" is a timer, never a live region;
 *   - classic renders none of it.
 * Layout, targets and widths: candidateDSwap.browser.test.tsx.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QuoteResponseSchema, findTokenBySymbol } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub, L1_STEALTH_CAPABILITIES, TEST_ACCOUNT } from "./harness.js";
import { SwapPanel, type SwapPrefill } from "./SwapPanel.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

const quoted = () =>
  apiStub({
    "/api/intent/quote": {
      body: QuoteResponseSchema.parse(quoteWire({ to_amount: "19900000", cost_bps: 22 })),
    },
  });

beforeEach(() => {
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
const liveRegion = (): HTMLElement => {
  const region = document.querySelector<HTMLElement>('.settlement-caption[aria-live="polite"]');
  if (!region) throw new Error("no live region");
  return region;
};

describe("Candidate D swap card", () => {
  it("draws settlement as one radio group with arrow keys", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    const group = screen.getByRole("radiogroup", { name: "Settlement privacy" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((radio) => radio.textContent)).toEqual([
      "Public, recipient and amount visible",
      "Stealth, recipient and sender unlinkable",
      "Shielded, paid into zk.money, balance and transactions shielded",
    ]);
    const [publicRadio, stealthRadio] = radios as [HTMLElement, HTMLElement, HTMLElement];
    expect(publicRadio.getAttribute("aria-checked")).toBe("true");
    // One tab stop: the chosen option.
    expect(radios.map((radio) => radio.tabIndex)).toEqual([0, -1, -1]);
    // Each option shows an icon and a word, not colour alone.
    for (const radio of radios) expect(radio.querySelector("svg")).not.toBeNull();

    publicRadio.focus();
    fireEvent.keyDown(publicRadio, { key: "ArrowRight" });
    await waitFor(() => expect(stealthRadio.getAttribute("aria-checked")).toBe("true"), WAIT);
    expect(document.activeElement).toBe(stealthRadio);
    expect(stealthRadio.tabIndex).toBe(0);

    fireEvent.keyDown(stealthRadio, { key: "Home" });
    await waitFor(() => expect(publicRadio.getAttribute("aria-checked")).toBe("true"), WAIT);
    expect(document.activeElement).toBe(publicRadio);
    // Left from the first wraps to the last option that can be chosen.
    fireEvent.keyDown(publicRadio, { key: "ArrowLeft" });
    const live = radios.filter((radio) => !(radio as HTMLButtonElement).disabled);
    await waitFor(
      () => expect(live[live.length - 1]?.getAttribute("aria-checked")).toBe("true"),
      WAIT,
    );
  });

  it("skips an option that cannot be chosen", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel look="candidate-d" />);
    const radios = within(
      screen.getByRole("radiogroup", { name: "Settlement privacy" }),
    ).getAllByRole("radio") as HTMLButtonElement[];
    const disabled = radios.filter((radio) => radio.disabled);
    for (const radio of disabled) {
      // Says why, through the caption it is described by.
      expect(radio.getAttribute("aria-describedby")).toBeTruthy();
      expect(radio.tabIndex).toBe(-1);
    }
    const [first] = radios as [HTMLButtonElement];
    first.focus();
    fireEvent.keyDown(first, { key: "End" });
    const live = radios.filter((radio) => !radio.disabled);
    await waitFor(
      () => expect(live[live.length - 1]?.getAttribute("aria-checked")).toBe("true"),
      WAIT,
    );
  });

  it("says Market and offers no Limit", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel look="candidate-d" />);
    const order = screen.getByRole("group", { name: "Order" });
    expect(order.textContent).toContain("Market");
    expect(within(order).queryByText(/Limit/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Limit/ })).toBeNull();
  });

  it("asks to connect in the From card, then shows the wallet and Disconnect", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    const onConnect = vi.fn();
    await renderTrade(<SwapPanel look="candidate-d" onConnectRequest={onConnect} />);
    expect(screen.getByLabelText("From")).toBe(payAmount());
    expect(document.querySelector('label[for="swap-receive-amount"]')?.textContent).toBe("To");
    // The card's own connect, beside the From label (the main action is the other).
    const head = document.querySelector<HTMLElement>(".cd-field__head");
    if (!head) throw new Error("no From card");
    fireEvent.click(within(head).getByRole("button", { name: "Connect wallet" }));
    expect(onConnect).toHaveBeenCalled();
    cleanup();

    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    const wallet = screen.getByRole("group", { name: "Wallet" });
    const short = `${TEST_ACCOUNT.slice(0, 6)}…${TEST_ACCOUNT.slice(-4)}`;
    expect(within(wallet).getByRole("button", { name: `Wallet ${short}, details` })).toBeTruthy();
    expect(within(wallet).getByRole("button", { name: "Disconnect wallet" })).toBeTruthy();
  });

  it("names token and network on one button per side", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel look="candidate-d" />);
    const buttons = screen.getAllByRole("button", { name: / on .+ - Change token$/ });
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.getAttribute("aria-label")).toBe("USDC on Base - Change token");
    // The symbol and the network are text, the chain badge an image beside them.
    expect(buttons[0]?.querySelector(".cd-token__symbol")?.textContent).toBe("USDC");
    expect(buttons[0]?.querySelector(".cd-token__chain")?.textContent).toBe("Base");
    expect(buttons[0]?.querySelector("img.cd-token__badge")).not.toBeNull();
  });

  it("fills the whole balance from All", async () => {
    vi.stubGlobal("fetch", quoted());
    await renderTrade(<SwapPanel look="candidate-d" />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    const all = await screen.findByRole(
      "button",
      { name: "Use entire balance: 125.43 USDC" },
      WAIT,
    );
    expect(document.querySelector(".cd-balance")?.textContent).toBe("Balance: 125.43 USDC");
    fireEvent.click(all);
    await waitFor(() => expect(payAmount().value).toBe("125.43"), WAIT);
  });

  it("notes and announces an amount over the balance", async () => {
    vi.stubGlobal("fetch", quoted());
    await renderTrade(<SwapPanel look="candidate-d" />, {
      connected: true,
      tokenBalance: 2_610_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    const note = await waitFor(() => {
      const found = document.querySelector(".cd-note--warn");
      if (!found) throw new Error("no note");
      return found;
    }, WAIT);
    expect(note.textContent).toBe("Exceeds balance");
    expect(note.querySelector("svg")).not.toBeNull();
    expect(liveRegion().textContent).toContain("Exceeds balance.");
  });

  it("notes and announces an amount under the route's minimum, with the minimum", async () => {
    const body = L1_STEALTH_CAPABILITIES.body as { capabilities: Record<string, unknown> };
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/capabilities": {
          body: { ...body, capabilities: { ...body.capabilities, order_bounds_usd: { min: 5 } } },
        },
      }),
    );
    await renderTrade(<SwapPanel look="candidate-d" />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "1" } });
    await waitFor(
      () =>
        expect(document.querySelector(".cd-note--warn")?.textContent).toMatch(/^Outside limits/),
      WAIT,
    );
    expect(liveRegion().textContent).toContain("Outside limits. Minimum order is $5.");
  });

  it("offers Transfer for the same token on the same chain, and opens it", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    const usdc = findTokenBySymbol(8453, "USDC");
    if (!usdc) throw new Error("no Base USDC");
    const onTransfer = vi.fn();
    const prefill: SwapPrefill = {
      nonce: 1,
      fromChainId: 8453,
      toChainId: 8453,
      fromToken: usdc.address,
      toToken: usdc.address,
      fromAmount: "5000000",
      settlement: "public",
    };
    await renderTrade(<SwapPanel look="candidate-d" onTransfer={onTransfer} prefill={prefill} />, {
      connected: true,
    });
    const hint = await screen.findByRole("button", { name: /^Transfer possible/ }, WAIT);
    expect(hint.querySelector("svg")).not.toBeNull();
    expect(liveRegion().textContent).toContain("Transfer possible");
    fireEvent.click(hint);
    expect(onTransfer).toHaveBeenCalledTimes(1);
    cleanup();

    // No Transfer to open (a frame without it): no hint.
    await renderTrade(<SwapPanel look="candidate-d" prefill={prefill} />, { connected: true });
    expect(screen.queryByRole("button", { name: /^Transfer possible/ })).toBeNull();
  });

  it("counts down to the next quote as a timer, not a live region", async () => {
    vi.stubGlobal("fetch", quoted());
    await renderTrade(<SwapPanel look="candidate-d" />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    const timer = await screen.findByRole("timer", { name: /^New quote in \d+ seconds?$/ }, WAIT);
    expect(timer.textContent).toMatch(/^New quote in \d+s$/);
    expect(timer.closest("[aria-live]")).toBeNull();
    expect(liveRegion().textContent).not.toContain("New quote");
  });

  it("leaves classic without any of it", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel onTransfer={() => undefined} />, { connected: true });
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(document.querySelector('[class*="cd-"]')).toBeNull();
    expect(screen.queryByRole("group", { name: "Order" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Public/ }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });
});
