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
 *     minimum); Transfer possible (D5) lives in the receive picker, on the
 *     send token's own network;
 *   - the quote's "New quote in Ns" is a timer, never a live region;
 *   - classic renders none of it.
 * Layout, targets and widths: candidateDSwap.browser.test.tsx.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QuoteResponseSchema } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { startHostBridge } from "../../lib/hostBridge.js";
import type { ViewportInsets } from "@xochi/widget-lib";
import { setHostCeiling } from "../../lib/frameCeiling.js";
import { frameExtent } from "../../lib/frameExtent.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub, L1_STEALTH_CAPABILITIES, TEST_ACCOUNT } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { SwapPanelD } from "../../test/SwapPanelD.js";
import { SettlementSegments, UsdNote } from "./CandidateDSwap.js";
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
/** Every live region whose text says `text`, outermost only. */
const regionsSaying = (text: string): HTMLElement[] =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]',
    ),
  )
    .filter((region) => (region.textContent ?? "").includes(text))
    .filter(
      (region) =>
        region.parentElement?.closest(
          '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]',
        ) == null,
    );

/** A quote declined over the route's maximum: 15 USDC is the most it fills. */
const declinedMax = () =>
  QuoteResponseSchema.parse({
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

const liveRegion = (): HTMLElement => {
  const region = document.querySelector<HTMLElement>('.settlement-caption[aria-live="polite"]');
  if (!region) throw new Error("no live region");
  return region;
};

describe("Candidate D swap card", () => {
  it("draws settlement as one radio group with arrow keys", async () => {
    const fetch = apiStub({});
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("/api/capabilities")
        ? new Promise<Response>(() => undefined)
        : fetch(input, init),
    );
    await renderTrade(<SwapPanelD />, {
      connected: true,
      awaitCapabilities: false,
    });
    // The matrix never answers here, so the receive leg stays the pending face:
    // busy, named for a screen reader, and no token shown.
    const pending = document.querySelector('.cd-token--pending[aria-busy="true"]');
    expect(pending?.querySelector(".sr-only")?.textContent).toBe("Loading the receive token");
    // The settled face's box, its text kept from view and from assistive tech.
    expect(pending?.querySelector(".cd-token__ghost")?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("button", { name: /^USDC on Arbitrum/ })).toBeNull();
    const group = screen.getByRole("radiogroup", { name: "Settlement privacy" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toEqual([
      screen.getByRole("radio", { name: "Public, recipient and amount visible" }),
      screen.getByRole("radio", {
        name: "Stealth, recipient hidden onchain, amount visible",
      }),
      screen.getByRole("radio", {
        name: "Shielded, paid into zk.money, balance and transactions shielded",
      }),
    ]);
    expect(radios.map((radio) => radio.querySelector(".cd-segment__hint")?.textContent)).toEqual([
      "Visible",
      "Recipient",
      "Balance",
    ]);
    const [publicRadio, stealthRadio] = radios as [HTMLElement, HTMLElement, HTMLElement];
    // Candidate D previews its preferred private route while exact route data
    // resolves, so Public never flashes first.
    expect(stealthRadio.getAttribute("aria-checked")).toBe("true");
    // One tab stop: the chosen option.
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
    // Each option shows an icon and a word, not colour alone.
    for (const radio of radios) expect(radio.querySelector("svg")).not.toBeNull();

    publicRadio.focus();
    fireEvent.keyDown(publicRadio, { key: "ArrowRight" });
    await waitFor(() => {
      const currentStealth = within(group).getAllByRole("radio")[1];
      expect(currentStealth?.getAttribute("aria-checked")).toBe("true");
      expect(document.activeElement).toBe(currentStealth);
      expect(currentStealth?.tabIndex).toBe(0);
    }, WAIT);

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

  it.each(["automatic", "manual", "passing", "cancel"] as const)(
    "highlights only a settled automatic switch to Public (%s)",
    async (scenario) => {
      // Earlier renders pin Arbitrum in the URL. Exercise an unconfigured opening.
      window.history.replaceState({}, "", "/");
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const held = Promise.withResolvers<void>();
      const api = apiStub({});
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/api/capabilities")) await held.promise;
        return api(input, init);
      });
      const changes = vi.fn();
      const observer = new MutationObserver(changes);
      try {
        await renderTrade(<SwapPanelD />, {
          connected: true,
          automaticRoute: true,
          awaitCapabilities: false,
        });
        const radio = (name: string) => screen.getByRole("radio", { name: new RegExp("^" + name) });
        const pub = radio("Public");
        observer.observe(pub, { attributeFilter: ["data-public-switch"] });
        expect(radio("Stealth").getAttribute("aria-checked")).toBe("true");
        if (scenario === "manual") fireEvent.click(pub);
        if (scenario !== "passing") fireEvent.change(payAmount(), { target: { value: "25" } });
        held.resolve();
        await waitFor(() => expect(document.querySelector(".cd-token--pending")).toBeNull(), WAIT);
        if (scenario === "passing" || scenario === "manual") {
          expect(
            radio(scenario === "passing" ? "Stealth" : "Public").getAttribute("aria-checked"),
          ).toBe("true");
          expect(changes).not.toHaveBeenCalled();
          return;
        }
        expect(pub.getAttribute("aria-checked")).toBe("true");
        expect(pub.hasAttribute("data-public-switch")).toBe(true);
        if (scenario === "cancel") fireEvent.click(radio("Stealth"));
        else
          await act(async () => {
            await vi.advanceTimersByTimeAsync(1000);
          });
        expect(pub.hasAttribute("data-public-switch")).toBe(false);
      } finally {
        observer.disconnect();
        vi.useRealTimers();
      }
    },
  );

  it.each(["flip", "background read"] as const)(
    "highlights a later automatic change from Stealth after a %s",
    async (cause) => {
      window.history.replaceState({}, "", "/?fromChain=42161&toChain=1");
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const live = structuredClone(L1_STEALTH_CAPABILITIES.body) as {
          capabilities: { stealth_chains: number[] };
        };
        vi.stubGlobal("fetch", apiStub({ "/api/capabilities": { body: live } }));
        await renderTrade(<SwapPanelD />, { connected: true });
        const pub = screen.getByRole("radio", { name: /^Public/ });
        expect(screen.getByRole("radio", { name: /^Stealth/, checked: true })).toBeTruthy();
        if (cause === "flip") {
          fireEvent.change(payAmount(), { target: { value: "25" } });
          fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
        } else {
          live.capabilities.stealth_chains = [];
          await act(async () => vi.advanceTimersByTimeAsync(300_000));
        }
        await waitFor(() => expect(pub.getAttribute("aria-checked")).toBe("true"), WAIT);
        expect(pub.hasAttribute("data-public-switch")).toBe(true);
      } finally {
        window.history.replaceState({}, "", "/");
        vi.useRealTimers();
      }
    },
  );

  it("keeps Public when a background capabilities refetch is in flight", async () => {
    // Live data says this route cannot settle privately, so the unchosen
    // default is Public. The 300 s refetch (react-query isFetching) must not
    // send it back through the provisional Stealth preview: that changes the
    // settlement and drops the quote.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const noStealth = {
        source: "live",
        capabilities: {
          ...(L1_STEALTH_CAPABILITIES.body as { capabilities: Record<string, unknown> })
            .capabilities,
          stealth_chains: [],
        },
      };
      let hangCapabilities = false;
      let capabilityReads = 0;
      const base = apiStub({ "/api/capabilities": { body: noStealth } });
      vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/api/capabilities")) {
          capabilityReads += 1;
          if (hangCapabilities) return new Promise<Response>(() => undefined);
        }
        return base(input, init);
      });
      await renderTrade(<SwapPanelD />, { connected: true });
      const group = screen.getByRole("radiogroup", { name: "Settlement privacy" });
      const checked = () =>
        within(group)
          .getAllByRole("radio")
          .filter((radio) => radio.getAttribute("aria-checked") === "true")
          .map((radio) => radio.textContent);
      await waitFor(() => expect(checked()).toEqual([expect.stringMatching(/^Public/)]), WAIT);

      const readsBefore = capabilityReads;
      hangCapabilities = true;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(capabilityReads).toBeGreaterThan(readsBefore);
      expect(group.querySelector("[data-public-switch]")).toBeNull();
      expect(checked()).toEqual([expect.stringMatching(/^Public/)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips an option that cannot be chosen", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanelD />);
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

  it("confirms only checked Stealth and moves from the focused radio when a choice is refused", () => {
    // The panel can refuse a choice (it keeps the old one): keys go on from
    // the radio that has focus, so focus is never held in place.
    const options = (["public", "stealth", "shielded"] as const).map((id) => ({
      id,
      label: id,
      hint: id,
      description: id,
      icon: null,
      disabled: false,
    }));
    const onChoose = vi.fn();
    const segments = (selected: "public" | "stealth" | "shielded") => (
      <SettlementSegments options={options} selected={selected} onChoose={onChoose} />
    );
    const { rerender } = render(segments("public"));
    const [publicRadio, stealthRadio, shieldedRadio] = screen.getAllByRole("radio") as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    fireEvent.click(publicRadio);
    rerender(segments("shielded"));
    fireEvent.click(shieldedRadio);
    rerender(segments("stealth"));
    fireEvent.click(stealthRadio);
    expect(onChoose.mock.calls).toEqual([["stealth"]]);
    onChoose.mockClear();
    rerender(segments("public"));
    publicRadio.focus();
    fireEvent.keyDown(publicRadio, { key: "ArrowRight" });
    expect(document.activeElement).toBe(stealthRadio);
    fireEvent.keyDown(stealthRadio, { key: "ArrowRight" });
    expect(document.activeElement).toBe(shieldedRadio);
    expect(onChoose.mock.calls).toEqual([["stealth"], ["shielded"]]);
    // Still public: ArrowLeft goes from Shielded back to Stealth.
    fireEvent.keyDown(shieldedRadio, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(stealthRadio);
  });

  it("waits for a wallet-scoped first-swap guide and omits the unused order row", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanelD />);
    expect(screen.queryByRole("button", { name: /First swap guide/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "Order" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Limit/ })).toBeNull();
  });

  it("asks to connect only with the main action, then shows the wallet and Disconnect", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    let connects = 0;
    await renderTrade(
      <SwapPanelD
        onConnectRequest={() => {
          connects += 1;
        }}
      />,
    );
    expect(screen.getByLabelText("From")).toBe(payAmount());
    expect(document.querySelector('label[for="swap-receive-amount"]')?.textContent).toBe("To");
    // The From card's wallet slot is empty while disconnected: the coral main
    // action is the one connect ask, focusable, and it asks the host.
    const head = document.querySelector<HTMLElement>(".cd-field__head");
    if (!head) throw new Error("no From card");
    expect(within(head).queryByRole("button", { name: /connect/i })).toBeNull();
    expect(head.querySelector(".cd-wallet")).toBeNull();
    const asks = screen.getAllByRole("button", { name: "Connect wallet" });
    expect(asks).toHaveLength(1);
    const cta = asks[0]!;
    expect(cta.classList.contains("submit-btn")).toBe(true);
    cta.focus();
    expect(document.activeElement).toBe(cta);
    fireEvent.click(cta);
    expect(connects).toBe(1);
    cleanup();

    await renderTrade(<SwapPanelD />, { connected: true });
    const wallet = screen.getByRole("group", { name: "Wallet" });
    const short = `${TEST_ACCOUNT.slice(0, 6)}…${TEST_ACCOUNT.slice(-4)}`;
    expect(within(wallet).getByRole("button", { name: `Wallet ${short}, details` })).toBeTruthy();
    expect(within(wallet).getByRole("button", { name: "Disconnect wallet" })).toBeTruthy();
  });

  it("offers Switch network in the wallet sheet on an unsupported network", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    // 31337 is outside the app's chains (harness.tsx): wagmi leaves `chain` unset.
    await renderTrade(<SwapPanelD />, { connected: true, walletChainId: 31337 });
    const short = `${TEST_ACCOUNT.slice(0, 6)}…${TEST_ACCOUNT.slice(-4)}`;
    const chip = await screen.findByRole(
      "button",
      { name: `Wallet ${short} on an unsupported network, details` },
      WAIT,
    );
    fireEvent.click(chip);
    const sheet = await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT);
    expect(within(sheet).getByText("Unsupported network")).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "Switch network" })).toBeTruthy();
  });

  it("names token and network on one button per side", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanelD />);
    // The receive side waits on the capability matrix for its opening route.
    await screen.findByRole("button", { name: "USDC on Arbitrum - Change token" }, WAIT);
    const buttons = screen.getAllByRole("button", { name: / on .+ - Change token$/ });
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.getAttribute("aria-label")).toBe("USDC on Base - Change token");
    // The symbol and the network are text, the chain badge an image beside them.
    expect(buttons[0]?.querySelector(".cd-token__symbol")?.textContent).toBe("USDC");
    expect(buttons[0]?.querySelector(".cd-token__chain")?.textContent).toBe("Base");
    expect(buttons[0]?.querySelector("img.cd-token__badge")).not.toBeNull();
  });

  it("notes and announces an amount over the balance", async () => {
    vi.stubGlobal("fetch", quoted());
    await renderTrade(<SwapPanelD />, {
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

  it("notes an amount under the route's minimum, announced once", async () => {
    const body = L1_STEALTH_CAPABILITIES.body as { capabilities: Record<string, unknown> };
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/capabilities": {
          body: { ...body, capabilities: { ...body.capabilities, order_bounds_usd: { min: 5 } } },
        },
      }),
    );
    await renderTrade(<SwapPanelD />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "1" } });
    await waitFor(
      () =>
        expect(document.querySelector(".cd-note--warn")?.textContent).toBe("Minimum order is $5."),
      WAIT,
    );
    // The note under the amount is all there is to see; the live caption says it once.
    expect(document.querySelector(".error-display")).toBeNull();
    expect(regionsSaying("Minimum order is $5.")).toEqual([liveRegion()]);
    expect(liveRegion().textContent).toBe("Amount out of range. Minimum order is $5.");
  });

  it("clears the earlier quote when the amount drops under the minimum", async () => {
    const body = L1_STEALTH_CAPABILITIES.body as { capabilities: Record<string, unknown> };
    vi.stubGlobal(
      "fetch",
      apiStub({
        "/api/capabilities": {
          body: { ...body, capabilities: { ...body.capabilities, order_bounds_usd: { min: 5 } } },
        },
        "/api/intent/quote": {
          body: QuoteResponseSchema.parse(quoteWire({ to_amount: "19900000", cost_bps: 22 })),
        },
      }),
    );
    await renderTrade(<SwapPanelD />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    const receive = () => document.querySelector<HTMLInputElement>("#swap-receive-amount");
    fireEvent.change(payAmount(), { target: { value: "20" } });
    await waitFor(() => expect(receive()?.value).toBe("19.9"), WAIT);
    fireEvent.change(payAmount(), { target: { value: "1" } });
    await waitFor(
      () =>
        expect(document.querySelector(".cd-note--warn")?.textContent).toBe("Minimum order is $5."),
      WAIT,
    );
    await waitFor(() => expect(receive()?.value ?? "").not.toBe("19.9"), WAIT);
    expect(document.body.textContent).not.toMatch(/Fees? \(incl\. network\)/);
  });

  it("offers Max in the message after a declined maximum, in place of classic's retry", async () => {
    vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { body: declinedMax() } }));
    await renderTrade(<SwapPanelD />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    const max = await screen.findByRole(
      "button",
      { name: /^Set to the most this route fills: [\d.]+ USDC$/ },
      WAIT,
    );
    expect(max.textContent).toBe("Max");
    expect(max.closest(".error-display")?.textContent).toMatch(/^\[0\]Amount too large/);
    expect(document.querySelectorAll(".cd-field .cd-chip")).toHaveLength(0);
    expect(document.querySelector(".cd-note--warn")?.textContent).toMatch(/^Outside limits/);
    // One way to take the maximum, not two.
    expect(screen.queryByRole("button", { name: /^Try a smaller amount/ })).toBeNull();
    fireEvent.click(max);
    await waitFor(() => expect(Number(payAmount().value)).toBeLessThan(15), WAIT);
    expect(Number(payAmount().value)).toBeGreaterThan(14.9);
    cleanup();

    // Classic keeps its retry and draws no Max.
    vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { body: declinedMax() } }));
    await renderTrade(<SwapPanel />, { connected: true, tokenBalance: 125_430_000n });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    await screen.findByRole("button", { name: /^Try a smaller amount: [\d.]+ USDC$/ }, WAIT);
    expect(screen.queryByRole("button", { name: /^Set to the most this route fills/ })).toBeNull();
  });

  it("reads the To balance with its chain, as classic does", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanelD />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    await waitFor(
      () =>
        expect(document.querySelectorAll(".cd-balance")[1]?.textContent).toContain(
          "Wallet holds 125.43 USDC on Arbitrum",
        ),
      WAIT,
    );
    const toBalance = document.querySelectorAll(".cd-balance")[1];
    // The visible "Balance: …" is hidden from assistive tech, the label read instead.
    expect(toBalance?.querySelector('span[aria-hidden="true"]')?.textContent).toBe(
      "Balance: 125.43 USDC",
    );
  });

  it("opens the Candidate D picker from the token button, and returns focus on Close", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanelD />, { connected: true });
    const from = screen.getByRole("button", { name: "USDC on Base - Change token" });
    fireEvent.click(from);
    const picker = await screen.findByRole("dialog", { name: "Select Token, From" }, WAIT);
    expect(document.querySelector(".token-search-modal")).toBeNull();
    expect(within(picker).getByRole("grid", { name: "Tokens" })).toBeTruthy();
    fireEvent.click(within(picker).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(from);
  });

  it("offers Transfer in the receive picker on the send token's own network", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    const onTransfer = vi.fn();
    await renderTrade(<SwapPanelD onTransfer={onTransfer} />, {
      connected: true,
    });
    // The card itself says nothing about Transfer.
    expect(screen.queryByText("Transfer possible")).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "USDC on Arbitrum - Change token" }, WAIT),
    );
    const picker = await screen.findByRole("dialog", { name: "Select Token, To" }, WAIT);
    fireEvent.click(within(picker).getByRole("gridcell", { name: /^USDC,/ }));
    const base = within(picker).getByRole("gridcell", { name: /^Base, Transfer possible/ });
    expect(base.querySelector(".cd-picker__transfer svg")).not.toBeNull();
    fireEvent.click(base);
    expect(onTransfer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();

    // No Transfer to open (a frame without it): the row is an ordinary network.
    await renderTrade(<SwapPanelD />, { connected: true });
    fireEvent.click(
      await screen.findByRole("button", { name: "USDC on Arbitrum - Change token" }, WAIT),
    );
    const plain = await screen.findByRole("dialog", { name: "Select Token, To" }, WAIT);
    fireEvent.click(within(plain).getByRole("gridcell", { name: /^USDC,/ }));
    expect(within(plain).queryByRole("gridcell", { name: /Transfer possible/ })).toBeNull();
  });

  it("keeps classic on its own token modal", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel />, { connected: true });
    fireEvent.click(screen.getAllByRole("button", { name: "USDC - Change token" })[0]!);
    await waitFor(() => expect(document.querySelector(".token-search-modal")).not.toBeNull(), WAIT);
    expect(document.querySelector(".cd-picker")).toBeNull();
  });

  it("does not hold the frame open when the host shrinks during approval", async () => {
    const body = QuoteResponseSchema.parse(
      quoteWire({ payment_method: "permit2", to_amount: "19951200", min_to_amount: "19900000" }),
    );
    vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { body } }));
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 400px)",
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal("innerHeight", 495);
    await renderTrade(<SwapPanelD />, {
      connected: true,
      hostWallet: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    await screen.findByRole("timer", { name: /^New quote/ }, WAIT);
    const height = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(544);
    try {
      act(() => setHostCeiling(544));
      fireEvent.click(document.querySelector<HTMLButtonElement>(".submit-btn")!);
      await screen.findByRole("checkbox", { name: "Unlimited approval" }, WAIT);
      expect(document.querySelector(".cd-approval .modal-header")?.textContent).toContain("Public");
      act(() => setHostCeiling(507));
      expect(frameExtent()).toBe(0);
      act(() => setHostCeiling(null));
      expect(frameExtent()).toBe(0);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      height.mockRestore();
      act(() => setHostCeiling(null));
    }
  });

  it.each(["before", "after"])("bounds an approval rotated %s expiry", async (order) => {
    vi.stubGlobal("parent", { postMessage: vi.fn() });
    const phone = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal("matchMedia", (query: string) =>
      query === "(max-width: 400px)" ? phone : Object.assign(new EventTarget(), { matches: false }),
    );
    vi.stubGlobal("innerHeight", 482);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const lease = startHostBridge();
    const stub = apiStub({
      "/api/intent/quote": {
        answer: () =>
          QuoteResponseSchema.parse(
            quoteWire({
              payment_method: "permit2",
              to_amount: "19951200",
              min_to_amount: "19900000",
              expiry: new Date(Date.now() + 6500).toISOString(),
            }),
          ),
      },
    });
    let quoted = false;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/intent/quote")) {
        if (quoted) return new Promise<Response>(() => {});
        quoted = true;
      }
      return stub(input, init);
    });
    try {
      await renderTrade(
        <div id="root">
          <SwapPanelD />
        </div>,
        {
          connected: true,
          hostWallet: true,
          walletChainId: 8453,
          tokenBalance: 125_430_000n,
        },
      );
      fireEvent.change(payAmount(), { target: { value: "20" } });
      await screen.findByRole("timer", { name: /^New quote/ }, WAIT);
      // Like the bridge, replay the latest report on a new subscription.
      let latest: ViewportInsets = { top: 0, bottom: 0, room: 25 };
      let notify: ((value: ViewportInsets) => void) | undefined;
      const viewport = (value: ViewportInsets) => {
        latest = value;
        act(() => notify?.(value));
      };
      vi.spyOn(lease.bridge!, "onViewport").mockImplementation((listener) => {
        notify = listener;
        listener(latest);
        return () => {
          notify = undefined;
        };
      });
      fireEvent.click(document.querySelector<HTMLButtonElement>(".submit-btn")!);
      await screen.findByRole("checkbox", { name: "Unlimited approval" }, WAIT);
      const root = document.getElementById("root")!;
      const panel = document.querySelector<HTMLElement>(".cd-approval")!;
      expect(root.querySelector(".trade-card__receipt")).not.toBeNull();
      // jsdom has no layout. Model a 465px sheet including its two margins.
      Object.defineProperty(panel, "scrollHeight", { value: 449 });
      panel.style.margin = "8px";
      const resize = (matches: boolean) => {
        phone.matches = matches;
        act(() => {
          phone.dispatchEvent(new Event("change"));
        });
      };
      viewport(latest);
      if (order === "before") resize(false);
      const refresh = await screen.findByRole("button", { name: "Refresh" }, WAIT);
      expect(root.querySelector(".trade-card__receipt")).toBeNull();
      if (order === "before") {
        expect(root.style.minHeight).toBe("");
        vi.stubGlobal("innerHeight", 434);
        viewport({ top: 0, bottom: 0, room: 73 });
        resize(true);
        expect(root.style.minHeight).toBe("");
        viewport({ top: 0, bottom: 0, room: 81 });
      }
      expect(root.style.minHeight).toBe("465px");
      viewport({ top: 0, bottom: 0, room: 0 });
      expect(root.style.minHeight).toBe("");
      vi.stubGlobal("innerHeight", 434);
      viewport({ top: 0, bottom: 0, room: 20 });
      expect(root.style.minHeight).toBe("453px");
      viewport({ top: 4, bottom: 0, room: 20 });
      expect(root.style.minHeight).toBe("");
      viewport({ top: 0, bottom: 0, room: 73 });
      expect(root.style.minHeight).toBe("465px");
      resize(false);
      expect(root.style.minHeight).toBe("");
      resize(true);
      expect(root.style.minHeight).toBe("");
      viewport({ top: 0, bottom: 0, room: 81 });
      expect(root.style.minHeight).toBe("465px");
      fireEvent.click(refresh);
      expect(root.querySelector(".trade-card__receipt")).not.toBeNull();
      expect(root.style.minHeight).toBe("");
    } finally {
      lease.stop();
    }
  });

  it("counts down to the next quote as a timer, not a live region", async () => {
    vi.stubGlobal("fetch", quoted());
    await renderTrade(<SwapPanelD />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    const timer = await screen.findByRole("timer", { name: /^New quote in \d+ seconds?$/ }, WAIT);
    // Short beside the dollar value: the ring and the seconds; the name says it in full.
    expect(timer.textContent).toMatch(/^(New quote in )?\d+s$/);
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

  it("says a value that would round to zero is under one cent, as the token picker does, and none for no value", () => {
    const note = (value: number | null) => {
      const { container, unmount } = render(<UsdNote value={value} livePrices={{}} />);
      const text = container.textContent;
      unmount();
      return text;
    };
    expect([0.001, 0.01, 0, -1, null].map(note)).toEqual(["<$0.01", "≈ $0.01", "", "", ""]);
  });
});
