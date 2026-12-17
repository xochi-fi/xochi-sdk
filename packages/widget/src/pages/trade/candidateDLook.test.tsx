// @vitest-environment jsdom

/**
 * The Candidate D look (`look: "candidate-d"`) in a staging build, on the real
 * Trade page: `data-look` on <html> while mounted, and the section bar of D1
 * (`candidateDNav.ts`):
 *   - Swap / Ramp / Transfer / Claim / Activity, in that order, the same
 *     WAI-ARIA tablist and keys as classic;
 *   - Ramp is Trade in Buy or Cash out, with those two as Ramp's own
 *     tablist, and comes back to the ramp mode last shown;
 *   - the embed contract's ids are unchanged: navigation events still say
 *     `{ tab: "trade", mode }`, `send`, `claims`, `activity`, and incoming
 *     navigation (the host's, the URL's, history) lands on Ramp for a ramp
 *     mode;
 *   - Ramp's Buy | Cash out moves by the same keys;
 *   - each panel is named by the bar's entry that shows it.
 * The production gate (any other build renders classic): classicLook.test.tsx.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QuoteResponseSchema } from "@xochi/client";
import type { TradeNavigation } from "@xochi/widget-lib";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub, TEST_ACCOUNT } from "./harness.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { configureWidget, WIDGET_LOOK } from "../../config.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { truncateAddress } from "../../utils/format.js";

const camera = vi.hoisted(() => {
  const getUserMedia = vi.fn();
  Object.assign(globalThis, {
    BarcodeDetector: class {
      async detect() {
        return [];
      }
    },
  });
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  return { getUserMedia };
});

vi.setConfig({ testTimeout: testBudget({ renders: 2, waits: 1 }) });

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    look: "candidate-d",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});

const stubApi = (): void => {
  const body = QuoteResponseSchema.parse(quoteWire({ to_amount: "998000000", preview: true }));
  vi.stubGlobal("fetch", apiStub({ "/api/intent/quote": { body } }));
};

beforeEach(() => {
  camera.getUserMedia.mockReset();
  clearWalletSession();
  window.localStorage.clear();
  intentAPI.clearQuoteCache();
  stubApi();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  clearWalletSession();
});

const bar = (): HTMLElement => screen.getByRole("tablist", { name: "Widget sections" });
const entries = (): HTMLElement[] => within(bar()).getAllByRole("tab");
const entry = (name: string): HTMLElement => within(bar()).getByRole("tab", { name });
const names = (): string[] => entries().map((tab) => tab.textContent ?? "");
const chosen = (): string | undefined =>
  entries().find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent ?? undefined;
const ramp = (): HTMLElement | null => screen.queryByRole("tablist", { name: "Ramp" });

/** The chosen entry's panel: shown, named by it; every other entry's hidden. */
const shownPanel = (): HTMLElement => {
  const selected = entries().find((tab) => tab.getAttribute("aria-selected") === "true");
  const panel = document.getElementById(selected?.getAttribute("aria-controls") ?? "");
  if (!panel) throw new Error("chosen entry controls no panel");
  expect(panel.getAttribute("role")).toBe("tabpanel");
  expect(panel.getAttribute("aria-labelledby")).toBe(selected?.id);
  expect(panel.hasAttribute("hidden")).toBe(false);
  for (const other of entries()) {
    const id = other.getAttribute("aria-controls");
    if (id === panel.id) continue;
    expect(document.getElementById(id ?? "")?.hasAttribute("hidden")).toBe(true);
  }
  return panel;
};

describe("Candidate D look", () => {
  it("takes the look in a staging build and marks <html> while mounted", async () => {
    expect(WIDGET_LOOK).toBe("candidate-d");
    await renderTrade(<Trade look={FULL_LOOK} />);
    expect(document.documentElement.dataset.look).toBe("candidate-d");
    cleanup();
    expect(document.documentElement.hasAttribute("data-look")).toBe(false);
  });

  it("names the sections Swap, Ramp, Transfer, Activity (Claim once connected)", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />);
    expect(names()).toEqual(["Swap", "Ramp", "Transfer", "Activity"]);
    expect(chosen()).toBe("Swap");
    // Swap is the swap card, with no mode tablist above it.
    expect(shownPanel().querySelector(".trade-card")?.closest("[hidden]")).toBeNull();
    expect(ramp()).toBeNull();
    cleanup();

    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    expect(names()).toEqual(["Swap", "Ramp", "Transfer", "Claim", "Activity"]);
  });

  it("puts the compact Tokens and History overview in Activity, with a short-address fallback", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    expect(camera.getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(entry("Activity"));
    const overview = await screen.findByRole("region", { name: "Wallet overview" }, WAIT);
    expect(overview.getAttribute("data-tap-target-exemption")).toBe("compact-wallet-overview");
    expect(within(overview).getByText(truncateAddress(TEST_ACCOUNT))).toBeTruthy();
    expect(within(overview).getByRole("img", { name: /Value over 1 day/ })).toBeTruthy();

    const inner = within(overview).getByRole("tablist", { name: "Wallet overview sections" });
    const innerTabs = within(inner).getAllByRole("tab");
    expect(innerTabs.map((tab) => tab.textContent)).toEqual(["Tokens", "History"]);
    expect(within(overview).getByText("No tokens Xochi can send yet.")).toBeTruthy();

    innerTabs[0].focus();
    fireEvent.keyDown(innerTabs[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(innerTabs[1]);
    expect(innerTabs[1].getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector(".assets-strip")).toBeNull();
    expect(within(overview).queryByRole("button", { name: /scan recipient qr/i })).toBeNull();
    expect(overview.querySelector(".send-icon-button")).toBeNull();
    expect(camera.getUserMedia).not.toHaveBeenCalled();
  });

  it("opens Ramp on Buy with Cash out beside it, and returns to the last ramp mode", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />);
    fireEvent.click(entry("Ramp"));
    expect(chosen()).toBe("Ramp");
    const modes = ramp();
    if (modes === null) throw new Error("no ramp choice");
    expect(
      within(modes)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Buy", "Cash out"]);
    const panel = shownPanel();
    await within(panel).findByLabelText("USDC to receive", {}, WAIT);
    expect(within(panel).getByLabelText("USDC to receive")).toBeTruthy();
    // The swap card stays mounted, hidden.
    expect(document.querySelector(".trade-card")?.closest("[hidden]")).not.toBeNull();

    fireEvent.click(within(modes).getByRole("tab", { name: "Cash out" }));
    fireEvent.click(entry("Swap"));
    expect(ramp()).toBeNull();
    fireEvent.click(entry("Ramp"));
    expect(
      within(ramp() as HTMLElement)
        .getAllByRole("tab")
        .find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent,
    ).toBe("Cash out");
  });

  it("moves with the same keys: arrows wrap, Home and End jump, one tab stop", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />);
    entry("Swap").focus();
    fireEvent.keyDown(entry("Swap"), { key: "ArrowRight" });
    expect(chosen()).toBe("Ramp");
    expect(document.activeElement).toBe(entry("Ramp"));
    fireEvent.keyDown(entry("Ramp"), { key: "End" });
    expect(chosen()).toBe("Activity");
    shownPanel();
    fireEvent.keyDown(entry("Activity"), { key: "ArrowRight" });
    expect(chosen()).toBe("Swap");
    fireEvent.keyDown(entry("Swap"), { key: "ArrowLeft" });
    expect(chosen()).toBe("Activity");
    fireEvent.keyDown(entry("Activity"), { key: "Home" });
    expect(chosen()).toBe("Swap");
    expect(entries().map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it("keeps the embed contract's ids in navigation events", async () => {
    const emitNavigation = vi.fn<(selection: TradeNavigation) => void>();
    const connection = {
      walletUi: () => "widget" as const,
      requestConnect: vi.fn(),
      onWalletUi: () => () => {},
      emitNavigation,
      onNavigation: () => () => {},
    };
    await renderTrade(<Trade look={FULL_LOOK} hostConnection={connection} />);
    fireEvent.click(entry("Ramp"));
    fireEvent.click(entry("Transfer"));
    fireEvent.click(entry("Activity"));
    fireEvent.click(entry("Swap"));
    expect(emitNavigation.mock.calls.map(([selection]) => selection)).toEqual([
      { tab: "trade", mode: "onramp" },
      { tab: "send", receive: false },
      { tab: "activity" },
      { tab: "trade", mode: "swap" },
    ]);
  });

  it("follows host narrowing: no Ramp without a ramp mode, no Ramp choice for one", async () => {
    await renderTrade(<Trade look={FULL_LOOK} embed={{ modes: ["swap"] }} />);
    expect(names()).toEqual(["Swap", "Transfer", "Activity"]);
    cleanup();

    await renderTrade(
      <Trade look={FULL_LOOK} embed={{ modes: ["offramp"], initialMode: "offramp" }} />,
    );
    expect(names()).toEqual(["Ramp", "Transfer", "Activity"]);
    expect(chosen()).toBe("Ramp");
    expect(ramp()).toBeNull();
    shownPanel();
  });

  const chosenRamp = (): string | undefined =>
    within(ramp() as HTMLElement)
      .getAllByRole("tab")
      .find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent ?? undefined;

  it("lands host navigation to a ramp mode on Ramp", async () => {
    const listeners = new Set<(selection: TradeNavigation) => void>();
    const connection = {
      walletUi: () => "widget" as const,
      requestConnect: vi.fn(),
      onWalletUi: () => () => {},
      emitNavigation: vi.fn(),
      onNavigation(listener: (selection: TradeNavigation) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    await renderTrade(<Trade look={FULL_LOOK} hostConnection={connection} />);
    const apply = (selection: TradeNavigation) =>
      act(() => {
        for (const listener of listeners) listener(selection);
      });
    apply({ tab: "trade", mode: "offramp" });
    expect(chosen()).toBe("Ramp");
    expect(chosenRamp()).toBe("Cash out");
    shownPanel();
    apply({ tab: "trade", mode: "swap" });
    expect(chosen()).toBe("Swap");
    expect(ramp()).toBeNull();
    apply({ tab: "trade", mode: "onramp" });
    expect(chosen()).toBe("Ramp");
    expect(chosenRamp()).toBe("Buy");
    // Applied silently: the host is not told back.
    expect(connection.emitNavigation).not.toHaveBeenCalled();
  });

  it("opens Send, never Receive, from the receive picker's Transfer possible", async () => {
    const listeners = new Set<(selection: TradeNavigation) => void>();
    const connection = {
      walletUi: () => "widget" as const,
      requestConnect: vi.fn(),
      onWalletUi: () => () => {},
      emitNavigation: vi.fn<(selection: TradeNavigation) => void>(),
      onNavigation(listener: (selection: TradeNavigation) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    {
      await renderTrade(<Trade look={FULL_LOOK} hostConnection={connection} />);
      const apply = (selection: TradeNavigation) =>
        act(() => {
          for (const listener of listeners) listener(selection);
        });
      // Receive is remembered, then the user is back on Swap.
      apply({ tab: "send", receive: true });
      apply({ tab: "trade", mode: "swap" });
      expect(chosen()).toBe("Swap");
      // The receive picker offers Transfer on the send token's own network.
      fireEvent.click(screen.getByRole("button", { name: "USDC on Arbitrum - Change token" }));
      const picker = await screen.findByRole("dialog", { name: "Select Token, To" }, WAIT);
      fireEvent.click(within(picker).getByRole("option", { name: /^USDC,/ }));
      fireEvent.click(within(picker).getByRole("option", { name: /^Base, Transfer possible/ }));
      expect(chosen()).toBe("Transfer");
      // Focus lands on the chosen section, not the body.
      await waitFor(() => expect(document.activeElement).toBe(entry("Transfer")), WAIT);
      expect(connection.emitNavigation.mock.calls.at(-1)?.[0]).toEqual({
        tab: "send",
        receive: false,
      });
    }
  });

  it.each([
    ["onramp", "Buy"],
    ["offramp", "Cash out"],
  ] as const)("opens the URL's initialMode=%s on Ramp, %s chosen", async (mode, label) => {
    const previous = window.location.href;
    window.history.replaceState(null, "", `/embed?initialTab=trade&initialMode=${mode}`);
    try {
      await renderTrade(<Trade look={FULL_LOOK} />);
      expect(chosen()).toBe("Ramp");
      expect(chosenRamp()).toBe(label);
      shownPanel();
    } finally {
      window.history.replaceState(null, "", previous);
    }
  });

  it("follows standalone history back onto Ramp", async () => {
    const previous = window.location.href;
    window.history.replaceState(null, "", "/embed?initialTab=trade&initialMode=offramp");
    try {
      await renderTrade(<Trade look={FULL_LOOK} />);
      expect(chosenRamp()).toBe("Cash out");
      fireEvent.click(entry("Swap"));
      expect(chosen()).toBe("Swap");
      await act(async () => {
        const traversed = new Promise((resolve) =>
          window.addEventListener("popstate", resolve, { once: true }),
        );
        window.history.back();
        await traversed;
      });
      expect(chosen()).toBe("Ramp");
      expect(chosenRamp()).toBe("Cash out");
      shownPanel();
    } finally {
      window.history.replaceState(null, "", previous);
    }
  });

  it("moves Ramp's Buy | Cash out with the same keys, one tab stop", async () => {
    await renderTrade(<Trade look={FULL_LOOK} />);
    fireEvent.click(entry("Ramp"));
    const modes = (): HTMLElement[] => within(ramp() as HTMLElement).getAllByRole("tab");
    const mode = (name: string): HTMLElement =>
      within(ramp() as HTMLElement).getByRole("tab", { name });
    expect(chosenRamp()).toBe("Buy");
    mode("Buy").focus();
    fireEvent.keyDown(mode("Buy"), { key: "ArrowRight" });
    expect(chosenRamp()).toBe("Cash out");
    expect(document.activeElement).toBe(mode("Cash out"));
    fireEvent.keyDown(mode("Cash out"), { key: "ArrowRight" });
    expect(chosenRamp()).toBe("Buy");
    fireEvent.keyDown(mode("Buy"), { key: "ArrowLeft" });
    expect(chosenRamp()).toBe("Cash out");
    fireEvent.keyDown(mode("Cash out"), { key: "Home" });
    expect(chosenRamp()).toBe("Buy");
    fireEvent.keyDown(mode("Buy"), { key: "End" });
    expect(chosenRamp()).toBe("Cash out");
    expect(document.activeElement).toBe(mode("Cash out"));
    expect(modes().map((tab) => tab.tabIndex)).toEqual([-1, 0]);
    // The section bar did not move: the choice is Ramp's own.
    expect(chosen()).toBe("Ramp");
    // Never wraps onto Swap: Swap is the bar's, not Ramp's.
    expect(modes().map((tab) => tab.textContent)).toEqual(["Buy", "Cash out"]);
  });
});
