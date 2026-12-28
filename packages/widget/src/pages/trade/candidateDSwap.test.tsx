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
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QuoteResponseSchema } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub, L1_STEALTH_CAPABILITIES, TEST_ACCOUNT } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { SettlementSegments } from "./CandidateDSwap.js";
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
    await renderTrade(<SwapPanel look="candidate-d" />, {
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
      await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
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
      expect(checked()).toEqual([expect.stringMatching(/^Public/)]);
    } finally {
      vi.useRealTimers();
    }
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

  it("moves from the focused radio when a choice is refused", () => {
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
    render(<SettlementSegments options={options} selected="public" onChoose={onChoose} />);
    const [publicRadio, stealthRadio, shieldedRadio] = screen.getAllByRole("radio") as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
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
    await renderTrade(<SwapPanel look="candidate-d" />);
    expect(screen.queryByRole("button", { name: /First swap guide/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "Order" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Limit/ })).toBeNull();
  });

  it("asks to connect only with the main action, then shows the wallet and Disconnect", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    let connects = 0;
    await renderTrade(
      <SwapPanel
        look="candidate-d"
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

    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    const wallet = screen.getByRole("group", { name: "Wallet" });
    const short = `${TEST_ACCOUNT.slice(0, 6)}…${TEST_ACCOUNT.slice(-4)}`;
    expect(within(wallet).getByRole("button", { name: `Wallet ${short}, details` })).toBeTruthy();
    expect(within(wallet).getByRole("button", { name: "Disconnect wallet" })).toBeTruthy();
  });

  it("offers Switch network in the wallet sheet on an unsupported network", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    // 31337 is outside the app's chains (harness.tsx): wagmi leaves `chain` unset.
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true, walletChainId: 31337 });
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
    await renderTrade(<SwapPanel look="candidate-d" />);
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
    // The "Amount out of range" status already announces the minimum: the
    // note's own line stays out of the live caption, so it is said once.
    await waitFor(() => expect(regionsSaying("Minimum order is $5.")).toHaveLength(1), WAIT);
    expect(liveRegion().textContent).not.toContain("Outside limits");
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
    await renderTrade(<SwapPanel look="candidate-d" />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    const receive = () => document.querySelector<HTMLInputElement>("#swap-receive-amount");
    fireEvent.change(payAmount(), { target: { value: "20" } });
    await waitFor(() => expect(receive()?.value).toBe("19.9"), WAIT);
    fireEvent.change(payAmount(), { target: { value: "1" } });
    await waitFor(
      () =>
        expect(document.querySelector(".cd-note--warn")?.textContent).toMatch(/^Outside limits/),
      WAIT,
    );
    await waitFor(() => expect(receive()?.value ?? "").not.toBe("19.9"), WAIT);
    expect(document.body.textContent).not.toMatch(/Fees? \(incl\. network\)/);
  });

  it("offers Max on To after a declined maximum, in place of classic's retry", async () => {
    vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { body: declinedMax() } }));
    await renderTrade(<SwapPanel look="candidate-d" />, {
      connected: true,
      tokenBalance: 125_430_000n,
    });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    const max = await screen.findByRole(
      "button",
      { name: "Set to the most this route fills: 14.955 USDC" },
      WAIT,
    );
    expect(max.textContent).toBe("Max");
    expect(document.querySelector(".cd-note--warn")?.textContent).toMatch(/^Outside limits/);
    // One way to take the maximum, not two.
    expect(screen.queryByRole("button", { name: /^Try a smaller amount/ })).toBeNull();
    fireEvent.click(max);
    await waitFor(() => expect(payAmount().value).toBe("14.955"), WAIT);
    cleanup();

    // Classic keeps its retry and draws no Max.
    vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { body: declinedMax() } }));
    await renderTrade(<SwapPanel />, { connected: true, tokenBalance: 125_430_000n });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    const retry = await screen.findByRole(
      "button",
      { name: "Try a smaller amount: 14.955 USDC" },
      WAIT,
    );
    fireEvent.click(retry);
    await waitFor(() => expect(payAmount().value).toBe("14.955"), WAIT);
    expect(screen.queryByRole("button", { name: /^Set to the most this route fills/ })).toBeNull();
  });

  it.each([
    ["candidate-d", "1", 10],
    ["candidate-d", "15000000", 0.000001],
    ["classic", "15000000", 0.0000005],
    ["candidate-d", "15000000", 1_000_000.01],
    ["classic", "15000000", 1_000_000.01],
    ["classic", undefined, undefined],
  ] as const)(
    "%s offers no retry for unit cap %s and USD cap %s",
    async (look, max_from_amount, max_order_usd) => {
      const body = {
        ...declinedMax(),
        error: "Amount above the maximum for this trade.",
        max_from_amount,
        max_order_usd,
      };
      vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { body } }));
      await renderTrade(<SwapPanel look={look} />, {
        connected: true,
        tokenBalance: 125_430_000n,
      });
      fireEvent.change(payAmount(), { target: { value: "20" } });
      await screen.findByText(/Amount too large for this route/i, undefined, WAIT);
      expect(
        screen.queryByRole("button", {
          name: /^(Set to the most this route fills|Try a smaller amount)/,
        }),
      ).toBeNull();
      expect(document.body.textContent).not.toContain("This route fills up to");
      expect(payAmount().value).toBe("20");
    },
  );

  it("shows and fills one origin unit under a destination USD cap", async () => {
    const body = {
      ...declinedMax(),
      error: "Amount above the maximum for this trade.",
      leg: "destination",
      max_from_amount: "1",
      max_to_amount: "1",
      max_order_usd: 0.000002,
    };
    vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { body } }));
    await renderTrade(<SwapPanel />, { connected: true, tokenBalance: 125_430_000n });
    fireEvent.change(payAmount(), { target: { value: "20" } });
    const retry = await screen.findByRole(
      "button",
      { name: "Try a smaller amount: 0.000001 USDC" },
      WAIT,
    );
    expect(payAmount().value).toBe("20");
    fireEvent.click(retry);
    await waitFor(() => expect(payAmount().value).toBe("0.000001"), WAIT);
  });

  it("reads the To balance with its chain, as classic does", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel look="candidate-d" />, {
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
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    const from = screen.getByRole("button", { name: "USDC on Base - Change token" });
    fireEvent.click(from);
    const picker = await screen.findByRole("dialog", { name: "Select Token, From" }, WAIT);
    expect(document.querySelector(".token-search-modal")).toBeNull();
    expect(within(picker).getByRole("listbox", { name: "Tokens" })).toBeTruthy();
    fireEvent.click(within(picker).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(from);
  });

  it("offers Transfer in the receive picker on the send token's own network", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    const onTransfer = vi.fn();
    await renderTrade(<SwapPanel look="candidate-d" onTransfer={onTransfer} />, {
      connected: true,
    });
    // The card itself says nothing about Transfer.
    expect(screen.queryByText("Transfer possible")).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "USDC on Arbitrum - Change token" }, WAIT),
    );
    const picker = await screen.findByRole("dialog", { name: "Select Token, To" }, WAIT);
    fireEvent.click(within(picker).getByRole("option", { name: /^USDC,/ }));
    const base = within(picker).getByRole("option", { name: /^Base, Transfer possible/ });
    expect(base.querySelector(".cd-picker__transfer svg")).not.toBeNull();
    fireEvent.click(base);
    expect(onTransfer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();

    // No Transfer to open (a frame without it): the row is an ordinary network.
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    fireEvent.click(
      await screen.findByRole("button", { name: "USDC on Arbitrum - Change token" }, WAIT),
    );
    const plain = await screen.findByRole("dialog", { name: "Select Token, To" }, WAIT);
    fireEvent.click(within(plain).getByRole("option", { name: /^USDC,/ }));
    expect(within(plain).queryByRole("option", { name: /Transfer possible/ })).toBeNull();
  });

  it("keeps classic on its own token modal", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel />, { connected: true });
    fireEvent.click(screen.getAllByRole("button", { name: "USDC - Change token" })[0]!);
    await waitFor(() => expect(document.querySelector(".token-search-modal")).not.toBeNull(), WAIT);
    expect(document.querySelector(".cd-picker")).toBeNull();
  });

  it("counts down to the next quote as a timer, not a live region", async () => {
    vi.stubGlobal("fetch", quoted());
    await renderTrade(<SwapPanel look="candidate-d" />, {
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
});
