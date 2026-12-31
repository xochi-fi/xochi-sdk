// @vitest-environment jsdom

/**
 * Trade's amount slider: what it may ask for, what stays while it is held, and
 * that the amount quoted and signed is the one on screen. Where a press lands
 * is AmountSlider.test.tsx's.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { XOCHI_TYPES } from "@xochi/signer";
import type { PreferenceCurrency } from "@xochi/widget-lib";
import { PreferencesContext } from "../../hooks/usePreferences.js";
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
import { STEALTH_SETUP_CONFIRM, STEALTH_SIGN_WARNING } from "./settlementCopy.js";
import { TOKENS } from "./config.js";
import { testBudget } from "../../test/waitBudget.js";
import { candidateD, lossWords, settlementOption } from "../../test/look.js";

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

const WETH_PREFILL = () => {
  const weth = TOKENS[8453].find((token) => token.symbol === "WETH");
  const usdc = TOKENS[42161].find((token) => token.symbol === "USDC");
  if (!weth || !usdc) throw new Error("tokens missing");
  return {
    nonce: 1,
    fromChainId: 8453,
    toChainId: 42161,
    fromToken: weth.address,
    toToken: usdc.address,
    fromAmount: "",
    settlement: "public",
  } as const;
};

/** Every amount quoted, every typed-data signature asked for, and quotes to hold back. */
function venue({ answer = quoteFor, ...routes }: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const requests: Request[] = [];
  const signed: string[] = [];
  const gate: { hold: Promise<void> | null } = { hold: null };
  const api = apiStub({
    "/api/intent/quote": {
      answer: (body) => {
        const r = body as Request;
        requests.push(r);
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
  return { asked, requests, signed, gate };
}

const capabilities = (change: (caps: Record<string, unknown>) => Record<string, unknown>) => {
  const body = L1_STEALTH_CAPABILITIES.body as { capabilities: Record<string, unknown> };
  return { body: { ...body, capabilities: change(body.capabilities) } };
};
const MINIMUM = capabilities((caps) => ({ ...caps, order_bounds_usd: { min: 5 } }));
/** Between USDC and USDC only: USDT takes no typed To amount. */
const EXACT_OUTPUT = capabilities((caps) => ({
  ...caps,
  routes: (caps.routes as Record<string, { token: string }>[]).map((route) => ({
    ...route,
    exact_output: route.origin?.token === "USDC" && route.destination?.token === "USDC",
  })),
}));
const PRICES = () => ({
  body: {
    prices: { USDC: 1 },
    live: true,
    sources: { USDC: "defillama" },
    updated_at: { USDC: Math.floor(Date.now() / 1000) },
  },
});
/** Declined: this route fills 15 USDC at most. */
const declined = () => ({
  success: true,
  intent_id: "33333333-3333-3333-3333-333333333333",
  quote_id: "44444444-4444-4444-4444-444444444444",
  can_solve: false,
  expiry: new Date(Date.now() + 60_000).toISOString(),
  error: "This route fills at most 15 USDC right now.",
  error_category: "amount_too_large",
  max_from_amount: "15000000",
  settlement_options: [],
});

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
/** Past the typing pause (500 ms) and any answer to it, on the fake clock. */
const settle = (ms = 900) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** Turns the clock until `check` passes, for ten seconds of it at most. */
async function until<T>(check: () => T): Promise<T> {
  for (let left = 200; left > 0; left -= 1) {
    try {
      return check();
    } catch {
      await settle(50);
    }
  }
  return check();
}
const quoted = (payout: string) =>
  until(() => {
    expect(receive().value).toBe(payout);
    expect(button().disabled).toBe(false);
  });

const x = (stop: number) => 10 + stop * (TRACK / Number(slider().max));
/** The panel's own hook, for what no control on screen can do alone. */
async function renderPanel() {
  let panel: ReturnType<typeof useSwapPanel> | undefined;
  const Hook = () => {
    panel = useSwapPanel(null);
    return null;
  };
  await renderTrade(<Hook />, connected);
  return () => {
    if (!panel) throw new Error("no panel");
    return panel;
  };
}
const press = (stop: number) =>
  fireEvent.pointerDown(slider(), { clientX: x(stop), pointerId: 1, button: 0 });
const moveTo = (stop: number) => {
  fireEvent.pointerMove(window, { clientX: x(stop), pointerId: 1 });
  fireEvent.change(slider(), { target: { value: String(stop) } });
};
const lift = (stop: number) => fireEvent.pointerUp(window, { clientX: x(stop), pointerId: 1 });
const scrolls = () => fireEvent.pointerCancel(window, { pointerId: 1 });

beforeEach(() => {
  // Runs on by itself too: the harness waits on it while it mounts.
  vi.useFakeTimers({ shouldAdvanceTime: true });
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
  vi.useRealTimers();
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
    await until(() => expect(asked).toEqual(["20000000"]));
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
    await until(() => expect(pay().value).toBe("75"));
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
    const review = await until(() => screen.getByRole("dialog"));
    fireEvent.click(within(review).getByRole("button", { name: "Confirm swap" }));
    await until(() => expect(signed).toEqual(["42000000"]));
  });

  it("submits nothing while its button is off: by key, by submit event, or past the button", async () => {
    const { signed } = venue();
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
    const panel = await renderPanel();
    act(() => panel().handleAmountChange("20"));
    await until(() => expect(panel().intent.canSign).toBe(true));
    act(() => panel().slider.onDrag(true));
    await act(async () => panel().handleMarketSubmit());
    expect(panel().flowOpen).toBe(false);
    act(() => panel().slider.onDrag(false));
    await act(async () => panel().handleMarketSubmit());
    expect(panel().flowOpen).toBe(true);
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
    await until(() => expect(receive().readOnly).toBe(false));
    fireEvent.change(receive(), { target: { value: "15" } });
    await until(() => expect(pay().value).toBe("30"));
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
    await until(() => expect(asked).toEqual(["20000000", "20000000"]));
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
    await until(() => expect(receive().value).toBe(""));
    expect(button().textContent).toMatch(label);
    await settle();
    expect(asked).toEqual(["20000000"]);
  });

  it("keeps the Stealth key warning's line until it is let go", async () => {
    venue();
    window.history.replaceState({}, "", "/?toChain=1&settlement=stealth");
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await until(() => screen.getByText(STEALTH_SIGN_WARNING));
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

  it.runIf(candidateD()).each<[PreferenceCurrency, string[]]>([
    ["USD", ["≈ $4,000.00", "≈ $2,000.00"]],
    ["EUR", ["≈ €3,200.00", "≈ €1,600.00"]],
    // No live rate: dollars, as the token picker shows them.
    ["CHF", ["≈ $4,000.00", "≈ $2,000.00"]],
  ])("keeps both values from 1,000 up, in %s", async (currency, values) => {
    const prices = PRICES();
    Object.assign(prices.body.prices, { EURe: 1.25 });
    Object.assign(prices.body.sources, { EURe: "defillama" });
    Object.assign(prices.body.updated_at, { EURe: prices.body.updated_at.USDC });
    venue({ "/api/prices": prices });
    await renderTrade(
      <PreferencesContext
        value={{ preferences: { country: "US", locale: "en-US", currency }, lang: "en-US" }}
      >
        <SwapPanel />
      </PreferencesContext>,
      { ...connected, tokenBalance: 4_000_000_000n },
    );
    fireEvent.change(slider(), { target: { value: slider().max } });
    await quoted("2,000");
    expect(pay().value).toBe("4,000");
    const notes = Array.from(document.querySelectorAll(".cd-note--usd"), (n) => n.textContent);
    expect(notes).toEqual(values);
  });

  it("ends with the token it was for: flipped mid-drag, it asks for nothing of the old one", async () => {
    const { requests } = venue();
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await quoted("10");
    press(20);
    moveTo(60);
    fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
    // The finger is still down, and moves on; another types.
    fireEvent.pointerMove(window, { clientX: x(80), pointerId: 1 });
    type("7");
    await settle();
    const asked = () => requests.map((r) => [r.from_chain_id, r.from_amount]);
    const both = [
      [8453, "20000000"],
      [42161, "7000000"],
    ];
    expect(asked()).toEqual(both);
    lift(80);
    await settle();
    expect(pay().value).toBe("7");
    expect(asked()).toEqual(both);
  });

  it("counts letting go as an edit: a Stealth set-up waiting for its second click is off", async () => {
    venue();
    window.history.replaceState({}, "", "/?toChain=1&settlement=stealth");
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await until(() => screen.getByText(STEALTH_SIGN_WARNING));
    fireEvent.click(button());
    await until(() => expect(button().textContent).toBe(STEALTH_SETUP_CONFIRM));
    press(20);
    moveTo(60);
    lift(60);
    expect(button().textContent).not.toBe(STEALTH_SETUP_CONFIRM);
    // A scroll is none.
    fireEvent.click(button());
    await until(() => expect(button().textContent).toBe(STEALTH_SETUP_CONFIRM));
    press(60);
    moveTo(20);
    scrolls();
    expect(button().textContent).toBe(STEALTH_SETUP_CONFIRM);
  });

  it("asks again after a scroll where the mode changed under it", async () => {
    const { requests } = venue();
    window.history.replaceState({}, "", "/?toChain=1&settlement=stealth");
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await settle();
    const before = requests.length;
    press(20);
    moveTo(60);
    fireEvent.click(settlementOption(/^Public/));
    await settle();
    expect(requests).toHaveLength(before);
    scrolls();
    await quoted("10");
    expect(requests.slice(before)).toEqual([
      expect.objectContaining({ from_amount: "20000000", settlement_preference: "public" }),
    ]);
  });

  it("asks once, after its pause, where a typed amount's pause ran out under it", async () => {
    const { asked } = venue();
    await renderTrade(<SwapPanel />, connected);
    type("20");
    press(20);
    moveTo(60);
    await settle();
    lift(60);
    await settle(200);
    expect(asked).toEqual([]);
    await settle();
    expect(asked).toEqual(["60000000"]);
  });

  it("never says the quote failed after a hold past its expiry", async () => {
    const { asked } = venue({
      answer: (r: Request) => ({
        ...quoteFor(r),
        expiry: new Date(Date.now() + 7_000).toISOString(),
      }),
    });
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await quoted("10");
    press(20);
    moveTo(60);
    await settle(9_000);
    lift(60);
    const said = new Set<string | null>();
    for (let ms = 0; ms < 1_200; ms += 50) {
      said.add(button().textContent);
      await settle(50);
    }
    expect([...said]).not.toContain("Quote failed");
    expect(asked.slice(0, 2)).toEqual(["20000000", "60000000"]);
  });

  it("keeps its button's words after a slide away from a decline, until it asks", async () => {
    const { asked, gate } = venue({
      answer: (r: Request) => (r.from_amount === "20000000" ? declined() : quoteFor(r)),
    });
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await until(() => expect(button().textContent).toBe("Quote failed"));
    press(20);
    moveTo(10);
    const held = button().textContent;
    expect(held).toMatch(/quote\.\.\.$/);
    gate.hold = new Promise(() => {});
    lift(10);
    for (; asked.length < 2; await settle(50)) {
      expect(button().textContent).toBe(held);
      expect(button().disabled).toBe(true);
    }
    expect(button().textContent).toBe("Getting quote...");
  });

  it("says a decline again when the slide's own amount gets the same one", async () => {
    const { asked } = venue({ answer: declined });
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await until(() => expect(button().textContent).toBe("Quote failed"));
    press(20);
    moveTo(60);
    lift(60);
    expect(button().textContent).not.toBe("Quote failed");
    await until(() => expect(asked).toEqual(["20000000", "60000000"]));
    await settle();
    expect(button().textContent).toBe("Quote failed");
  });

  it("says a decline again after a scroll, or a drag back to it", async () => {
    const { asked } = venue({ answer: declined });
    await renderTrade(<SwapPanel />, connected);
    type("20");
    await until(() => expect(button().textContent).toBe("Quote failed"));
    press(20);
    moveTo(60);
    scrolls();
    await settle();
    expect(button().textContent).toBe("Quote failed");
    press(20);
    moveTo(60);
    moveTo(20);
    lift(20);
    await settle();
    expect(button().textContent).toBe("Quote failed");
    expect(asked).toEqual(["20000000"]);
  });

  it("gives a flip's stand-in amount back on a scroll", async () => {
    venue({ "/api/capabilities": EXACT_OUTPUT });
    const panel = await renderPanel();
    act(() => panel().handleAmountChange("20"));
    await until(() => expect(panel().payoutField).toBe("10"));
    act(() => panel().handleSwapTokens());
    await until(() => expect([panel().anchor, panel().amount]).toEqual(["receive", "40"]));
    act(() => panel().slider.onDrag(true));
    act(() => panel().slider.onAmount(60_000_000n));
    act(() => {
      panel().slider.onCancel("40");
      panel().slider.onDrag(false);
    });
    expect([panel().anchor, panel().amount]).toEqual(["receive", "40"]);
    // A To token that takes no typed amount: the flip's own amount steps in.
    const usdt = TOKENS[8453].find((token) => token.symbol === "USDT");
    if (!usdt) throw new Error("USDT missing");
    act(() => panel().handleToTokenChange(usdt));
    await until(() => expect(panel().anchor).toBe("pay"));
    expect(panel().amount).toBe("10");
  });

  it("keeps the loss check's words until it is let go", async () => {
    venue({
      "/api/prices": PRICES(),
      answer: (r: Request) => ({ ...quoteFor(r), to_amount: "1000" }),
    });
    await renderTrade(<SwapPanel />, connected);
    type("20");
    const words = ["Rate too low", "Over 50% below market."];
    await until(() => expect(lossWords()).toEqual(words));
    press(20);
    moveTo(0);
    // An amount of 0 loses nothing: read live, it would blame the costs.
    expect(lossWords()).toEqual(words);
    lift(0);
    expect(lossWords()).toBeNull();
  });

  it("leaves a high-fee review nothing to press while held", async () => {
    venue({
      answer: (r: Request) => ({
        ...declined(),
        error: "Amount too small for this route.",
        error_category: "amount_too_small",
        from_amount: r.from_amount,
        to_amount: "19534560",
        min_to_amount: "19402510",
        estimated_gas_cost: "0.05",
        cost_bps: 250,
        fee_denomination: "origin",
        high_fee_acknowledgement_required: true,
      }),
    });
    await renderTrade(<SwapPanel enableHighFeeAcknowledgement />, connected);
    type("20");
    const accept = () => {
      const found = document.querySelector<HTMLButtonElement>(
        ".btn--primary.high-fee-review__action",
      );
      if (!found) throw new Error("no review");
      return found;
    };
    await until(() => expect(accept().disabled).toBe(false));
    press(20);
    moveTo(60);
    moveTo(20);
    expect(accept().disabled).toBe(true);
    lift(20);
    expect(accept().disabled).toBe(false);
  });

  it("reads an 18-decimal amount just over the balance as over it", async () => {
    venue();
    await renderTrade(<SwapPanel prefill={WETH_PREFILL()} />, {
      ...connected,
      tokenBalance: 1_234_567_000_000_000_000n,
    });
    await until(() => expect(slider().disabled).toBe(false));
    type("1.234567000000000001");
    expect(slider().value).toBe(slider().max);
    // Not the right end's own amount: End still has it to pick.
    fireEvent.keyDown(slider(), { key: "End" });
    expect(pay().value).toBe("1.234567");
  });

  it("ends at the exact balance including all digits after a grouped whole part", async () => {
    venue();
    await renderTrade(<SwapPanel prefill={WETH_PREFILL()} />, {
      ...connected,
      tokenBalance: 1_234_567_890_123_456_789_012n,
    });
    await until(() => expect(slider().disabled).toBe(false));
    fireEvent.change(slider(), { target: { value: slider().max } });
    expect(pay().value).toBe("1,234.567890123456789012");
    expect(slider().value).toBe(slider().max);
    // A plain balance: the slider's end is its Max.
    expect(document.querySelector(".cd-chip")).toBeNull();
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
    await until(() => expect(document.body.textContent).toContain("-- USDT"));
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

/** Every control that fills an amount for the user. */
const fills = () =>
  screen
    .queryAllByRole("button")
    .filter((b) => /^(Max|Try a smaller amount: .*)$/.test(b.textContent ?? ""))
    .map((b) => (b === button() ? "main" : "route"));

describe("one Max at a time, for an amount over the balance and the route's most", () => {
  it("offers the balance alone where that is the smaller", async () => {
    venue({ answer: declined });
    await renderTrade(<SwapPanel />, { ...connected, tokenBalance: 10_000_000n });
    type("20");
    await until(() => expect(document.querySelector(".error-display")).not.toBeNull());
    expect(fills()).toEqual(["main"]);
    expect(button().textContent).toBe("Max");
    // Not the colours of a failed quote, whose button is off.
    expect(button().dataset.state).toBeUndefined();
    if (candidateD())
      expect(document.querySelector(".cd-note--warn")?.textContent).toBe("Exceeds balance");
    fireEvent.click(button());
    expect(pay().value).toBe("10");
  });

  it("offers the route's most alone where that is, over a button as on any decline", async () => {
    venue({ answer: declined });
    await renderTrade(<SwapPanel />, { ...connected, tokenBalance: 17_500_000n });
    type("20");
    await until(() => expect(document.querySelector(".error-display")).not.toBeNull());
    expect(fills()).toEqual(["route"]);
    expect(button().textContent).toBe("Quote failed");
    expect(button().disabled).toBe(true);
    fireEvent.click(
      screen.getByRole("button", {
        name: candidateD() ? /^Set to the most this route fills/ : /^Try a smaller amount/,
      }),
    );
    const filled = Number(pay().value);
    expect(filled).toBeGreaterThan(14.9);
    expect(filled).toBeLessThanOrEqual(15);
  });

  it.each([
    [1n, "0.000000000000000001"],
    [999_999_999_999n, "0.000000999999999999"],
    [1_234_567_890_123_456_789n, "1.234567890123456789"],
  ] as const)("fills all %s wei with Max", async (tokenBalance, text) => {
    const address = WETH_PREFILL().fromToken;
    const { asked } = venue({
      "/api/capabilities": capabilities((caps) => ({
        ...caps,
        tokens: [
          ...(caps.tokens as unknown[]),
          { symbol: "WETH", roles: ["origin"], decimals: 18, addresses: { 8453: address } },
        ],
        routes: [
          ...(caps.routes as unknown[]),
          {
            origin: { chain_id: 8453, token: "WETH" },
            destination: { kind: "chain", chain_id: 42161, token: "USDC" },
            privacy_modes: ["public"],
          },
        ],
      })),
    });
    await renderTrade(<SwapPanel prefill={WETH_PREFILL()} />, {
      ...connected,
      tokenBalance,
    });
    await until(() => expect(slider().disabled).toBe(false));
    type("2");
    await until(() => expect(button().textContent).toBe("Max"));
    expect(button().getAttribute("aria-label")).toBe(`Max: ${text} WETH`);
    fireEvent.click(button());
    expect(pay().value).toBe(text);
    if (tokenBalance < 10n ** 18n) return;

    type("1.2345669");
    expect(slider().value).not.toBe(slider().max);
    await settle();
    asked.length = 0;
    const end = Number(slider().max);
    press(10);
    moveTo(end);
    await settle();
    expect(asked).toEqual([]);
    lift(end);
    await settle();
    expect(asked).toEqual([String(tokenBalance)]);
    expect(pay().value).toBe(text);
    expect(slider().getAttribute("aria-valuetext")).toBe(`${text} WETH`);

    type("1");
    fireEvent.click(screen.getAllByRole("button", { name: / - Change token$/ })[0]);
    if (candidateD()) {
      // Only classic offers Max inside the picker.
      await until(() => screen.getByRole("gridcell", { name: /^WETH, Wrapped Ether, on Base/ }));
      expect(screen.queryByRole("button", { name: /^Use max balance:/ })).toBeNull();
      return;
    }
    const max = await until(() =>
      screen.getByRole("button", { name: /^Use max balance: .* WETH$/ }),
    );
    fireEvent.click(max);
    await until(() => expect(pay().value).toBe(text));
  });
});

it.runIf(candidateD())("keeps the To card's balance below where it has no room above", async () => {
  venue();
  const box = Element.prototype.getBoundingClientRect;
  let digits = 40;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.matches(".cd-balance__digits")) return new DOMRect(0, 0, digits, 14);
    if (this.matches(".cd-field__row")) return new DOMRect(0, 0, 300, 44);
    if (this.matches(".cd-recipient-wrap")) return new DOMRect(200, 0, 100, 24);
    return box.call(this);
  });
  await renderTrade(<SwapPanel />, connected);
  expect(document.querySelectorAll(".cd-field--folds")).toHaveLength(1);
  expect(document.querySelector(".cd-field--balance-below")).toBeNull();
  cleanup();
  digits = 250;
  await renderTrade(<SwapPanel />, connected);
  expect(document.querySelectorAll(".cd-field--balance-below")).toHaveLength(1);
  // From goes by its own measure of the same digits.
  expect(document.querySelectorAll(".cd-field--above-flip")).toHaveLength(1);
});
