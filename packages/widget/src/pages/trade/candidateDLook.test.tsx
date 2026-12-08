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
 *     `{ tab: "trade", mode }`, `send`, `claims`, `activity`;
 *   - each panel is named by the bar's entry that shows it.
 * The production gate (any other build renders classic): classicLook.test.tsx.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { QuoteResponseSchema } from "@xochi/client";
import type { TradeNavigation } from "@xochi/widget-lib";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub } from "./harness.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { configureWidget, WIDGET_LOOK } from "../../config.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { testBudget } from "../../test/waitBudget.js";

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
const ramp = (): HTMLElement | null => screen.queryByRole("tablist", { name: "Trade mode" });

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
});
