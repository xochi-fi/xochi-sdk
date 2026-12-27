// @vitest-environment jsdom

/**
 * Trade's amount slider: what it may ask for, what stays while it is held, and
 * that the amount quoted and signed is the one on screen. Where a press lands
 * is AmountSlider.test.tsx's.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { XOCHI_TYPES } from "@xochi/signer";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import {
  apiStub,
  harnessTokenBalance,
  L1_STEALTH_CAPABILITIES,
  renderTrade,
  type StubbedRoute,
} from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { useSwapPanel } from "./useSwapPanel.js";
import { STEALTH_SIGN_WARNING } from "./settlementCopy.js";
import { TOKENS } from "./config.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { candidateD } from "../../test/look.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

type Request = Record<string, string>;
const BALANCE = 100_000_000n;
/** 0 to 100 USDC in stops of 1, 2 px each: stop n is n USDC. */
const TRACK = 200;
const SIGNATURE = `0x${"ab".repeat(64)}1b`;

/** Half of what is sent, signable; the terms name the request they answer. */
const quoteFor = (r: Request) => {
  const from = BigInt(r.swap_kind === "exact_output" ? Number(r.output_amount) * 2 : r.from_amount);
  const to = String(from / 2n);
  return quoteWire({
    from_amount: String(from),
    to_amount: to,
    min_to_amount: "1",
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
        fromAmount: String(from),
        toAmount: to,
        recipient: r.wallet,
        settlementPreference: r.settlement_preference,
        deadline: Math.floor(Date.now() / 1000) + 300,
      },
    },
  });
};

/** Every amount quoted, every typed-data signature asked for, and quotes to hold back. */
function venue({ answer = quoteFor, ...routes }: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const signed: string[] = [];
  const gate: { hold: Promise<void> | null } = { hold: null };
  const api = apiStub({
    "/api/intent/quote": {
      answer: (body) => {
        const r = body as Request;
        asked.push(r.swap_kind === "exact_output" ? `out ${r.output_amount}` : r.from_amount);
        return (answer as typeof quoteFor)(r);
      },
    },
    ...(routes as Record<string, StubbedRoute>),
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (typeof init?.body === "string" && init.body.includes("eth_signTypedData_v4")) {
      const { id, params } = JSON.parse(init.body) as { id: number; params: [string, string] };
      signed.push((JSON.parse(params[1]) as { message: Request }).message.fromAmount);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: SIGNATURE }));
    }
    const response = await api(input, init);
    if (url.includes("/api/intent/quote") && gate.hold) await gate.hold;
    return response;
  });
  return { asked, signed, gate };
}

const capabilities = (change: (caps: Record<string, unknown>) => Record<string, unknown>) => {
  const body = L1_STEALTH_CAPABILITIES.body as { capabilities: Record<string, unknown> };
  return { body: { ...body, capabilities: change(body.capabilities) } };
};
const MINIMUM = capabilities((caps) => ({ ...caps, order_bounds_usd: { min: 5 } }));
const EXACT_OUTPUT = capabilities((caps) => ({
  ...caps,
  routes: (caps.routes as Record<string, unknown>[]).map((route) => ({
    ...route,
    exact_output: true,
  })),
}));

const connected = { connected: true, walletChainId: 8453, tokenBalance: BALANCE };
const field = (id: string) => {
  const input = document.querySelector<HTMLInputElement>(`#${id}`);
  if (!input) throw new Error(`${id} not rendered`);
  return input;
};
const pay = () => field("swap-pay-amount");
const receive = () => field("swap-receive-amount");
const slider = () => screen.getByRole<HTMLInputElement>("slider", { name: "Choose amount" });
const button = () => {
  const found = document.querySelector<HTMLButtonElement>(".submit-btn");
  if (!found) throw new Error("no main button");
  return found;
};
const type = (value: string) => fireEvent.change(pay(), { target: { value } });
const quoted = (payout: string) =>
  waitFor(() => {
    expect(receive().value).toBe(payout);
    expect(button().disabled).toBe(false);
  }, WAIT);
/** Past the typing pause (500 ms) and any answer to it. */
const settle = (ms = 900) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

const x = (stop: number) => 10 + stop * (TRACK / Number(slider().max));
const press = (stop: number) =>
  fireEvent.pointerDown(slider(), { clientX: x(stop), pointerId: 1, button: 0 });
const moveTo = (stop: number) => {
  fireEvent.pointerMove(window, { clientX: x(stop), pointerId: 1 });
  fireEvent.change(slider(), { target: { value: String(stop) } });
};
const lift = (stop: number) => fireEvent.pointerUp(window, { clientX: x(stop), pointerId: 1 });
const scrolls = () => fireEvent.pointerCancel(window, { pointerId: 1 });

beforeEach(() => {
  window.localStorage.clear();
  intentAPI.clearQuoteCache();
  const box = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLInputElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLInputElement,
  ) {
    return this.type === "range" ? new DOMRect(0, 0, TRACK + 20, 44) : box.call(this);
  });
});
afterEach(() => {
  cleanup();
  harnessTokenBalance.override = undefined;
  window.history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  intentAPI.clearQuoteCache();
});

describe("Trade's amount slider", () => {
  it("asks for nothing while held, keeps the last quote, and asks once when let go", async () => {
    const { asked } = venue();
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await quoted("10");
    press(20);
    for (const stop of [30, 44, 60]) moveTo(stop);
    await settle();
    expect(pay().value).toBe("60");
    expect(asked).toEqual(["20000000"]);
    // The quote is still there, dimmed, and cannot be taken.
    expect(receive().value).toBe("10");
    expect(document.querySelector(".trade-card__receipt--refreshing")).not.toBeNull();
    expect(button().textContent).toBe("Updating quote...");
    expect(button().disabled).toBe(true);
    expect(document.querySelector(".trade-card__receipt--outslid .quote-countdown")).not.toBeNull();
    if (candidateD()) {
      const timer = document.querySelector<HTMLElement>(".cd-note--timer");
      expect(timer?.style.visibility).toBe("hidden");
    }
    lift(60);
    // Until the new one is in, the old one stays as it was: dimmed and dead.
    expect(document.querySelector(".trade-card__receipt--refreshing")).not.toBeNull();
    expect(button().disabled).toBe(true);
    await quoted("30");
    await settle();
    expect(asked).toEqual(["20000000", "60000000"]);
    expect(document.querySelector(".trade-card__receipt--refreshing")).toBeNull();
    expect(document.querySelector<HTMLElement>(".cd-note--timer")?.style.visibility).toBeFalsy();
  });

  it("never uses an answer to an older amount that lands under a drag", async () => {
    const { asked, gate } = venue();
    await renderTrade(<SwapPanel />, connected);
    let land = (): void => undefined;
    gate.hold = new Promise((resolve) => (land = resolve));
    type("20");
    await waitFor(() => expect(asked).toEqual(["20000000"]), WAIT);
    press(20);
    moveTo(60);
    land();
    gate.hold = null;
    await settle(200);
    expect(receive().value).toBe("");
    lift(60);
    await settle(200);
    expect(receive().value).toBe("");
    expect(button().disabled).toBe(true);
    await quoted("30");
    expect(asked).toEqual(["20000000", "60000000"]);
  });

  it("signs the amount on screen, and submits nothing itself", async () => {
    const { signed } = venue();
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await quoted("10");
    // Held, back on the very amount the quote is for: still nothing to take.
    press(20);
    moveTo(60);
    moveTo(20);
    fireEvent.click(button());
    expect(button().disabled).toBe(true);
    lift(20);
    expect(screen.queryByRole("dialog")).toBeNull();
    // A tap, a drag and a key.
    press(80);
    lift(80);
    await waitFor(() => expect(pay().value).toBe("75"), WAIT);
    press(75);
    moveTo(41);
    fireEvent.click(button());
    lift(41);
    fireEvent.click(button());
    fireEvent.keyDown(slider(), { key: "Enter" });
    fireEvent.change(slider(), { target: { value: "42" } });
    fireEvent.click(button());
    expect(screen.queryByRole("dialog")).toBeNull();
    await quoted("21");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(signed).toEqual([]);
    expect(pay().value).toBe("42");
    fireEvent.click(button());
    const review = await screen.findByRole("dialog", {}, WAIT);
    fireEvent.click(within(review).getByRole("button", { name: "Confirm swap" }));
    await waitFor(() => expect(signed).toEqual(["42000000"]), WAIT);
  });

  it("submits nothing while its button is off: by key, by submit event, or past the button", async () => {
    const { signed } = venue();
    let panel: ReturnType<typeof useSwapPanel> | undefined;
    const Hook = () => {
      panel = useSwapPanel(null);
      return null;
    };
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await quoted("10");
    press(20);
    moveTo(60);
    moveTo(20);
    expect(button().disabled).toBe(true);
    for (const target of [pay(), slider(), button()]) {
      fireEvent.keyDown(target, { key: "Enter" });
      fireEvent.keyPress(target, { key: "Enter", charCode: 13 });
      fireEvent.keyUp(target, { key: "Enter" });
      fireEvent.submit(target);
    }
    fireEvent.submit(document.querySelector(".trade-card__form") as HTMLElement);
    await settle(200);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();

    // What the button calls, without the button.
    await renderTrade(<Hook />, connected);
    act(() => panel?.handleAmountChange("20"));
    await waitFor(() => expect(panel?.intent.canSign).toBe(true), WAIT);
    act(() => panel?.slider.onDrag(true));
    await act(async () => panel?.handleMarketSubmit());
    expect(panel?.flowOpen).toBe(false);
    act(() => panel?.slider.onDrag(false));
    await act(async () => panel?.handleMarketSubmit());
    expect(panel?.flowOpen).toBe(true);
    expect(signed).toEqual([]);
  });

  it("asks once after the last of several key presses", async () => {
    const { asked } = venue();
    await renderTrade(<SwapPanel />, connected);
    for (const stop of [1, 2, 3, 4, 5, 6])
      fireEvent.change(slider(), { target: { value: String(stop) } });
    await quoted("3");
    await settle();
    expect(asked).toEqual(["6000000"]);
  });

  it("puts the amount back and asks for nothing when the drag was a scroll", async () => {
    const { asked } = venue();
    await renderTrade(<SwapPanel />, connected);
    type("20.50");
    await quoted("10.25");
    press(20);
    moveTo(60);
    scrolls();
    await settle();
    expect(pay().value).toBe("20.50");
    expect(receive().value).toBe("10.25");
    expect(button().disabled).toBe(false);
    expect(asked).toEqual(["20500000"]);
  });

  it("takes over a typed To amount when it moves, and gives it back on a scroll", async () => {
    const { asked } = venue({ "/api/capabilities": EXACT_OUTPUT });
    await renderTrade(<SwapPanel />, connected);
    await waitFor(() => expect(receive().readOnly).toBe(false), WAIT);
    fireEvent.change(receive(), { target: { value: "15" } });
    await waitFor(() => expect(pay().value).toBe("30"), WAIT);
    press(30);
    moveTo(60);
    scrolls();
    await settle();
    expect([pay().value, receive().value]).toEqual(["30", "15"]);
    expect(asked).toEqual(["out 15000000"]);
    press(30);
    moveTo(60);
    lift(60);
    await quoted("30");
    expect(asked).toEqual(["out 15000000", "60000000"]);
  });

  it("holds a refresh that comes due under it until it is let go", async () => {
    // Refreshes 5 s before expiry: about 1.5 s after it lands.
    const { asked } = venue({
      answer: (r: Request) => ({
        ...quoteFor(r),
        expiry: new Date(Date.now() + 6_500).toISOString(),
      }),
    });
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await quoted("10");
    press(20);
    moveTo(60);
    await settle(2_000);
    expect(asked).toEqual(["20000000"]);
    scrolls();
    await waitFor(() => expect(asked).toEqual(["20000000", "20000000"]), WAIT);
  });

  it.each([
    ["nothing", 0, /^Enter amount$/],
    ["under the minimum", 3, /^Adjust amount$/],
  ])("drops the quote for %s only when let go", async (_, stop, label) => {
    const { asked } = venue({ "/api/capabilities": MINIMUM });
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await quoted("10");
    press(20);
    moveTo(stop);
    await settle(200);
    expect(receive().value).toBe("10");
    expect(button().textContent).toBe("Updating quote...");
    // Nothing that would move the form under the finger.
    expect(screen.queryByText("Amount out of range")).toBeNull();
    lift(stop);
    await waitFor(() => expect(receive().value).toBe(""), WAIT);
    expect(button().textContent).toMatch(label);
    await settle();
    expect(asked).toEqual(["20000000"]);
  });

  it("keeps the Stealth key warning's line until it is let go", async () => {
    venue();
    window.history.replaceState({}, "", "/?toChain=1&settlement=stealth");
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await screen.findByText(STEALTH_SIGN_WARNING, undefined, WAIT);
    press(20);
    moveTo(0);
    expect(screen.queryByText(STEALTH_SIGN_WARNING)).not.toBeNull();
    expect(button().disabled).toBe(true);
    lift(0);
    expect(screen.queryByText(STEALTH_SIGN_WARNING)).toBeNull();
  });

  it("parks at the right end over the balance and leaves the typed amount", async () => {
    venue();
    await renderTrade(<SwapPanel />, { ...connected, tokenBalance: 2_619_999n });
    type("20");
    await quoted("10");
    expect(slider().value).toBe(slider().max);
    expect(pay().value).toBe("20");
    expect(slider().getAttribute("aria-valuetext")).toBe("20 USDC");
    fireEvent.keyDown(slider(), { key: "End" });
    expect(pay().value).toBe("2.619999");
    fireEvent.keyDown(slider(), { key: "Home" });
    fireEvent.change(slider(), { target: { value: "0" } });
    expect(pay().value).toBe("0");
  });

  it.runIf(candidateD())("keeps both dollar values from 1,000 up", async () => {
    const at = Math.floor(Date.now() / 1000);
    venue({
      "/api/prices": {
        body: {
          prices: { USDC: 1 },
          live: true,
          sources: { USDC: "defillama" },
          updated_at: { USDC: at },
        },
      },
    });
    await renderTrade(<SwapPanel />, { ...connected, tokenBalance: 4_000_000_000n });
    fireEvent.change(slider(), { target: { value: slider().max } });
    await quoted("2,000");
    expect(pay().value).toBe("4,000");
    const dollars = Array.from(document.querySelectorAll(".cd-note--usd"), (n) => n.textContent);
    expect(dollars).toEqual([
      expect.stringContaining("$4,000.00"),
      expect.stringContaining("$2,000.00"),
    ]);
  });

  it("ends at the balance cut to six decimals, as the token picker's Max does", async () => {
    venue();
    const weth = TOKENS[8453].find((token) => token.symbol === "WETH");
    const usdc = TOKENS[42161].find((token) => token.symbol === "USDC");
    if (!weth || !usdc) throw new Error("tokens missing");
    await renderTrade(
      <SwapPanel
        prefill={{
          nonce: 1,
          fromChainId: 8453,
          toChainId: 42161,
          fromToken: weth.address,
          toToken: usdc.address,
          fromAmount: "",
          settlement: "public",
        }}
      />,
      { ...connected, tokenBalance: 1_234_567_890_123_456_789_012n },
    );
    await waitFor(() => expect(slider().disabled).toBe(false), WAIT);
    fireEvent.change(slider(), { target: { value: slider().max } });
    expect(pay().value).toBe("1,234.56789");
    expect(slider().value).toBe(slider().max);
  });

  it("is off with its thumb at 0 for an empty balance, and for one not read", async () => {
    venue();
    await renderTrade(<SwapPanel />, { ...connected, tokenBalance: 0n });
    type("20");
    expect(slider().disabled).toBe(true);
    expect(slider().value).toBe("0");
    expect(pay().value).toBe("20");
    cleanup();
    // Tron: a deposit chain whose balance this wallet does not show.
    window.history.replaceState({}, "", "/?fromChain=728126428&sell=USDT&toChain=8453&buy=USDC");
    await renderTrade(<SwapPanel />, connected);
    await waitFor(() => expect(document.body.textContent).toContain("-- USDT"), WAIT);
    expect(slider().disabled).toBe(true);
    expect(slider().value).toBe("0");
  }, 60_000);

  it("is not there without a wallet, nor where the host set the amount", async () => {
    venue();
    await renderTrade(<SwapPanel />);
    expect(screen.queryByRole("slider")).toBeNull();
    cleanup();
    window.history.replaceState({}, "", "/?toChain=42161&amount=25&lock=amount");
    await renderTrade(<SwapPanel />, connected);
    expect(document.querySelector("#swap-pay-amount")?.textContent).toBe("25");
    expect(screen.queryByRole("slider")).toBeNull();
  }, 60_000);
});
