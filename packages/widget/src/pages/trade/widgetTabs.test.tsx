// @vitest-environment jsdom

/**
 * The widget's in-frame tabs and account chip (xochi-fi/xochi-widget#20).
 *
 * The widget is served alone, so what used to sit below the card on one long
 * page is now tabs at the card's width (Trade / Transfer / Activity / Claims, the
 * peer-send-tab addendum). What must stay true, checked against the real
 * provider stack and the rendered DOM:
 *   - the top row is a WAI-ARIA tablist: click selects, arrows move and select
 *     (wrapping), Home/End jump, one tab stop; Trade's Buy | Swap mode is a
 *     nested tablist with the same keys;
 *   - Claims exists only where it can render (a connected wallet);
 *   - leaving Swap stops quote work and returning refreshes the typed amount;
 *   - Buy shows its critical facts before any rail, reads Peer only for an
 *     entered amount, and offers only fresh live rails (nothing executes);
 *   - host narrowing (tabs / modes / destinations / rampProviders) hides
 *     surfaces and seeds the initial selection, never adds one;
 *   - every "go claim it" path lands on the Claims tab: the claims nudge, the
 *     activity row's claim action, and the stealth receipt's "Claim your
 *     payment";
 *   - an activity retry lands on Trade's Swap mode with the row's route prefilled;
 *   - the account chip appears only while connected and opens RainbowKit's
 *     account modal, whose Disconnect works.
 */

import { expandUnavailableApps, openRampPicker } from "../../test/openRampPicker.js";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, screen, fireEvent, waitFor, within } from "@testing-library/react";
import type { Config } from "wagmi";
import { getAddress } from "viem";
import { createSiweMessage } from "viem/siwe";
import { connect, disconnect } from "wagmi/actions";
import type { TradeNavigation } from "@xochi/widget-lib";
import { QuoteResponseSchema } from "@xochi/client";
import {
  STEALTH_DERIVE_MESSAGE,
  computeMetaAddressFromKeys,
  deriveStealthKeys,
} from "@xochi/signer";
import { quoteWire, statusWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { RampDiscoveryContext } from "../../ramp/availability/useRampDiscovery.js";
import { RECORDED_AT, recordedPort } from "../../test/rampPort.js";
import {
  renderTrade,
  makeTestConfig,
  apiStub,
  signAsTestAccount,
  TEST_ACCOUNT,
  type ApiStubOptions,
  type StubbedRoute,
} from "./harness.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { listLocalSwaps } from "../../lib/localActivity.js";
import { STORAGE_KEYS } from "../../constants.js";
import type { SwapActivityItem } from "../../types/activity.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { clearWalletSession, getWalletToken } from "../../lib/walletSession.js";

// Longest tests: "lands the stealth receipt's Claim your payment on Claims"
// (the restored modal, the stealth ending, the modal closing) and the activity
// retry (the strip toggle, the row, the prefill): 1 render, 3 waits.
vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC_ARB = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const USDC_L1 = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

/**
 * 1000 USDC in, 998 out on the default Base -> Arbitrum USDC pair. A preview:
 * the one test that quotes is disconnected, and the machine refuses a served
 * `preview` that disagrees with the request.
 */
const quoteBody = QuoteResponseSchema.parse(
  quoteWire({ to_amount: "998000000", min_to_amount: "996000000", cost_bps: 22, preview: true }),
);

/** The quote as the Worker serves it: a preview when the (disconnected) panel asked for one. */
const quoteRoute: StubbedRoute = {
  answer: (request) => ({
    ...quoteBody,
    preview:
      typeof request === "object" && request !== null && Reflect.get(request, "preview") === true,
  }),
};

/** A current Worker's EIP-4361 challenge for exactly what the widget asked. */
const siweChallengeRoute: StubbedRoute = {
  answer: (request) => {
    const body = request as { wallet: string; chain_id: number; origin: string };
    const origin = new URL(body.origin);
    const nonce = "claimsnonce1";
    return {
      message: createSiweMessage({
        address: getAddress(body.wallet),
        chainId: body.chain_id,
        domain: origin.host,
        ...(origin.protocol === "https:" ? {} : { scheme: origin.protocol.slice(0, -1) }),
        uri: origin.origin,
        version: "1",
        nonce,
        issuedAt: new Date(),
        expirationTime: new Date(Date.now() + 5 * 60 * 1000),
      }),
      nonce,
    };
  },
};

/**
 * Stub `fetch` and count quote requests, so "the quote was kept" can be told
 * apart from "an identical quote was fetched again".
 */
const stubApi = (
  routes: Record<string, StubbedRoute> = {},
  options: ApiStubOptions = {},
): { quotes: () => number } => {
  let quotes = 0;
  const stub = apiStub({ "/api/intent/quote": quoteRoute, ...routes }, options);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/intent/quote")) quotes += 1;
    return stub(input, init);
  });
  return { quotes: () => quotes };
};

beforeEach(() => {
  clearWalletSession();
  window.localStorage.clear();
  intentAPI.clearQuoteCache();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  clearWalletSession();
  intentAPI.clearQuoteCache();
});

// ============================================================
// Handles
// ============================================================

/** The top row's tabs (the nested mode and destination tablists are not in it). */
const topTabs = (): HTMLElement[] =>
  within(screen.getByRole("tablist", { name: "Widget sections" })).getAllByRole("tab");

const tab = (name: "Trade" | "Transfer" | "Activity" | "Claims"): HTMLElement =>
  within(screen.getByRole("tablist", { name: "Widget sections" })).getByRole("tab", {
    name: new RegExp(`^${name}`),
  });

const modeTab = (name: "Buy" | "Swap" | "Cash out"): HTMLElement =>
  within(screen.getByRole("tablist", { name: "Trade mode" })).getByRole("tab", { name });

const tabNames = (): string[] => topTabs().map((t) => (t.textContent ?? "").replace(/\d.*$/, ""));

const selectedTab = (): string | undefined =>
  topTabs()
    .find((t) => t.getAttribute("aria-selected") === "true")
    ?.textContent?.replace(/\d.*$/, "");

const selectedMode = (): string | undefined =>
  within(screen.getByRole("tablist", { name: "Trade mode" }))
    .getAllByRole("tab")
    .find((t) => t.getAttribute("aria-selected") === "true")?.textContent ?? undefined;

/**
 * The one visible top-level tabpanel, checked against the selected tab's
 * aria-controls; every other top-level panel is hidden.
 */
const visiblePanel = (): HTMLElement => {
  const selected = topTabs().find((t) => t.getAttribute("aria-selected") === "true");
  const panel = document.getElementById(selected?.getAttribute("aria-controls") ?? "");
  if (!panel) throw new Error("selected tab controls no panel");
  expect(panel.getAttribute("role")).toBe("tabpanel");
  expect(panel.getAttribute("aria-labelledby")).toBe(selected?.id);
  expect(panel.hasAttribute("hidden")).toBe(false);
  for (const other of topTabs()) {
    if (other === selected) continue;
    const id = other.getAttribute("aria-controls");
    expect(id && document.getElementById(id)?.hasAttribute("hidden")).toBe(true);
  }
  return panel;
};

/** The pay field, found the way a screen reader names it. */
const payAmount = (): HTMLInputElement =>
  within(document.querySelector(".trade-card") as HTMLElement).getByLabelText<HTMLInputElement>(
    "Pay",
  );

const swapRecord = (over: Partial<SwapActivityItem> = {}): SwapActivityItem => ({
  id: "xi_widget_tabs",
  type: "swap",
  timestamp: Date.now() - 60_000,
  status: "failed",
  intentStatus: "failed",
  data: {
    fromChainId: 8453,
    toChainId: 42161,
    fromToken: USDC_BASE,
    toToken: USDC_ARB,
    fromAmount: "5000000",
    toAmount: "4989000",
    tier: "Standard",
    feeRate: 0.22,
    txHash: null,
    isCrossChain: true,
  },
  ...over,
});

const seedActivity = (...items: SwapActivityItem[]): void => {
  window.localStorage.setItem(
    `${STORAGE_KEYS.localActivityPrefix}${TEST_ACCOUNT.toLowerCase()}`,
    JSON.stringify(items),
  );
};

/** Expand the single row in the Activity tab. */
const expandActivityRow = async (): Promise<void> => {
  const row = await waitFor(() => {
    const found = document.querySelector("button.activity-line");
    if (!found) throw new Error("activity row not rendered");
    return found;
  }, WAIT);
  fireEvent.click(row);
};

// ============================================================
// Tablist semantics
// ============================================================

describe("Trade navigation", () => {
  const receiveControl = (name: "Send" | "Receive") =>
    within(screen.getByRole("group", { name: "Send or receive" })).getByRole("button", { name });

  it("navigates standalone history and preserves the full Peer handoff fragment", async () => {
    stubApi();
    const previousUrl = window.location.href;
    const opening =
      "/embed?theme=dim&initialTab=trade&initialMode=onramp&toChain=42161#peer-buy?amount=23&currency=USD&rail=venmo";
    window.history.replaceState(null, "", opening);
    try {
      await renderTrade(<Trade look={FULL_LOOK} />);
      expect(selectedMode()).toBe("Buy");
      expect(screen.getByLabelText<HTMLInputElement>("USDC to receive").value).toBe("23");
      fireEvent.click(tab("Transfer"));
      fireEvent.click(receiveControl("Receive"));
      expect(window.location.search).toBe("?theme=dim&initialTab=send&toChain=42161&receive=1");
      expect(window.location.hash).toBe("#peer-buy?amount=23&currency=USD&rail=venmo");
      const historyLength = window.history.length;
      fireEvent.click(receiveControl("Receive"));
      expect(window.history.length).toBe(historyLength);
      fireEvent.click(tab("Trade"));
      expect(selectedMode()).toBe("Buy");

      await act(async () => {
        const traversed = new Promise((resolve) =>
          window.addEventListener("popstate", resolve, { once: true }),
        );
        window.history.back();
        await traversed;
      });
      expect(selectedTab()).toBe("Transfer");
      expect(receiveControl("Receive").getAttribute("aria-pressed")).toBe("true");
      expect(window.history.length).toBe(historyLength + 1);
    } finally {
      window.history.replaceState(null, "", previousUrl);
    }
  });

  it("applies host navigation silently and keeps pending Claims through wallet changes", async () => {
    stubApi();
    const listeners = new Set<(selection: TradeNavigation) => void>();
    const emitNavigation = vi.fn();
    const connection = {
      walletUi: () => "host" as const,
      requestConnect: vi.fn(),
      onWalletUi: () => () => {},
      emitNavigation,
      onNavigation(listener: (selection: TradeNavigation) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    const { config } = await renderTrade(
      <Trade look={FULL_LOOK} hostConnection={connection} embed={{ modes: ["swap"] }} />,
    );
    const apply = (selection: TradeNavigation) =>
      act(() => {
        for (const listener of listeners) listener(selection);
      });
    const url = window.location.href;
    const length = window.history.length;
    apply({ tab: "trade", mode: "offramp" });
    expect(selectedMode()).toBe("Swap");
    apply({ tab: "send", receive: true });
    expect(selectedTab()).toBe("Transfer");
    expect(receiveControl("Receive").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(receiveControl("Send"));
    expect(emitNavigation).toHaveBeenCalledExactlyOnceWith({ tab: "send", receive: false });
    emitNavigation.mockClear();

    apply({ tab: "claims" });
    expect(selectedTab()).toBe("Transfer");
    expect(screen.queryByRole("region", { name: "Stealth funds" })).toBeNull();
    const reconnect = () => connect(config, { connector: config.connectors[0], chainId: 8453 });
    await act(reconnect);
    expect(selectedTab()).toBe("Transfer");
    expect(screen.getByRole("region", { name: "Stealth funds" })).toBeTruthy();
    await act(() => disconnect(config));
    expect(selectedTab()).toBe("Transfer");
    expect(screen.queryByRole("region", { name: "Stealth funds" })).toBeNull();
    await act(reconnect);
    expect(selectedTab()).toBe("Transfer");
    expect(screen.getByRole("region", { name: "Stealth funds" })).toBeTruthy();
    expect(emitNavigation).not.toHaveBeenCalled();
    expect(window.location.href).toBe(url);
    expect(window.history.length).toBe(length);
  });
});

describe("tablist", () => {
  it("switches panels by click, one panel visible at a time", async () => {
    stubApi();
    await renderTrade(<Trade look={FULL_LOOK} />);

    expect(screen.getByRole("tablist", { name: "Widget sections" })).toBeTruthy();
    expect(selectedTab()).toBe("Trade");
    expect(selectedMode()).toBe("Swap");
    expect(visiblePanel().querySelector(".trade-card")).toBeTruthy();

    fireEvent.click(tab("Activity"));
    expect(selectedTab()).toBe("Activity");
    const activity = visiblePanel();
    const activityLog = within(within(activity).getByRole("region", { name: "Transaction log" }));
    expect(activityLog.getByRole("button", { name: "Connect wallet" })).toBeTruthy();
    expect(activityLog.queryByRole("button", { expanded: false })).toBeNull();
    // The card is still mounted, only hidden: that is what keeps a swap alive.
    expect(document.querySelector(".trade-card")?.closest("[hidden]")).not.toBeNull();

    fireEvent.click(tab("Transfer"));
    expect(selectedTab()).toBe("Transfer");
    expect(within(visiblePanel()).getByRole("textbox", { name: "To" })).toBeTruthy();

    fireEvent.click(tab("Trade"));
    expect(selectedTab()).toBe("Trade");
    expect(visiblePanel().querySelector(".trade-card")).toBeTruthy();
  });

  it("keeps the wallet settings sheet and keyboard order across short-frame changes", async () => {
    stubApi();
    let height = 629;
    const change = new EventTarget();
    vi.stubGlobal("matchMedia", (query: string) =>
      Object.assign(change, {
        matches: height <= 629 && query === "(max-height: 629px)",
      }),
    );
    await renderTrade(<Trade look={FULL_LOOK} enableHighFeeAcknowledgement />, { connected: true });
    const settings = screen.getByRole("button", { name: "Wallet preferences" });
    expect(settings.closest(".widget-bar")?.classList.contains("widget-bar--compact")).toBe(true);
    expect(settings.querySelector("svg")).toBeTruthy();
    expect(settings.nextElementSibling?.classList.contains("account-chip")).toBe(true);
    settings.focus();
    fireEvent.click(settings);
    const sheet = await screen.findByRole("dialog", { name: "Preferences" });
    height = 630;
    act(() => {
      change.dispatchEvent(new Event("change"));
    });
    expect(settings.closest(".widget-bar")?.classList.contains("widget-bar--compact")).toBe(false);
    expect(settings.previousElementSibling?.classList.contains("account-chip")).toBe(true);
    expect(settings.textContent).toBe("Wallet preferences");
    expect(sheet.isConnected).toBe(true);
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(settings);
  });

  it("moves with the arrow keys, wraps, and jumps with Home/End", async () => {
    stubApi();
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    expect(tabNames()).toEqual(["Trade", "Transfer", "Activity", "Claims"]);

    const key = (k: string): void => {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: k });
    };
    tab("Trade").focus();

    key("ArrowRight");
    expect(selectedTab()).toBe("Transfer");
    expect(document.activeElement).toBe(tab("Transfer"));

    key("ArrowRight");
    expect(selectedTab()).toBe("Activity");
    expect(document.activeElement).toBe(tab("Activity"));

    key("ArrowRight");
    expect(selectedTab()).toBe("Claims");
    key("ArrowRight");
    expect(selectedTab()).toBe("Trade");
    expect(document.activeElement).toBe(tab("Trade"));

    key("ArrowLeft");
    expect(selectedTab()).toBe("Claims");
    expect(document.activeElement).toBe(tab("Claims"));

    key("Home");
    expect(selectedTab()).toBe("Trade");
    key("End");
    expect(selectedTab()).toBe("Claims");
    expect(visiblePanel().querySelector('[aria-label="Stealth receiving"]')).toBeTruthy();

    // One tab stop: only the selected tab is in the Tab order.
    expect(topTabs().map((t) => t.tabIndex)).toEqual([-1, -1, -1, 0]);
  });

  it("moves between wrapped rows while keeping one tab stop", async () => {
    stubApi();
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    for (const [index, button] of topTabs().entries()) {
      vi.spyOn(button, "getBoundingClientRect").mockReturnValue(
        DOMRect.fromRect({
          x: (index % 2) * 100,
          y: Math.floor(index / 2) * 44,
          width: 100,
          height: 44,
        }),
      );
    }
    tab("Trade").focus();
    fireEvent.keyDown(tab("Trade"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(tab("Activity"));
    expect(selectedTab()).toBe("Activity");
    fireEvent.keyDown(tab("Activity"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(tab("Trade"));
    expect(topTabs().filter((button) => button.tabIndex === 0)).toEqual([tab("Trade")]);
  });

  it("switches Trade between Buy and Swap with the same keys", async () => {
    stubApi();
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    expect(selectedMode()).toBe("Swap");

    modeTab("Swap").focus();
    fireEvent.keyDown(modeTab("Swap"), { key: "ArrowRight" });
    expect(selectedMode()).toBe("Buy");
    expect(document.activeElement).toBe(modeTab("Buy"));
    // The top row did not move: the mode is Trade's own selection.
    expect(selectedTab()).toBe("Trade");

    fireEvent.keyDown(modeTab("Buy"), { key: "End" });
    expect(selectedMode()).toBe("Cash out");
    fireEvent.keyDown(modeTab("Cash out"), { key: "ArrowRight" });
    expect(selectedMode()).toBe("Swap");
    expect(
      within(screen.getByRole("tablist", { name: "Trade mode" }))
        .getAllByRole("tab")
        .map((t) => t.tabIndex),
    ).toEqual([0, -1, -1]);
  });

  it("shows Buy's critical facts before any rail and reads Peer only for an amount", async () => {
    stubApi();
    const port = recordedPort({ account: TEST_ACCOUNT, clock: { t: RECORDED_AT } });
    await renderTrade(
      <RampDiscoveryContext value={port}>
        <Trade look={FULL_LOOK} />
      </RampDiscoveryContext>,
      { connected: true },
    );
    fireEvent.click(modeTab("Buy"));

    const buy = document.getElementById(modeTab("Buy").getAttribute("aria-controls") ?? "")!;
    expect(buy.hasAttribute("hidden")).toBe(false);
    expect(within(buy).getByRole("region", { name: "Disclosures" }).textContent).toMatch(
      /Transfers, amounts and addresses are public\./,
    );
    expect(within(buy).queryAllByRole("radio")).toHaveLength(0);
    expect(port.calls).toEqual([]);
    // The Swap card is hidden, not unmounted.
    expect(document.querySelector(".trade-card")?.closest("[hidden]")).not.toBeNull();

    fireEvent.change(within(buy).getByLabelText("USDC to receive"), { target: { value: "25" } });
    const picker = await openRampPicker("Payment app");
    expandUnavailableApps(picker);
    await within(picker).findByRole("button", { name: "Wise" }, WAIT);
    expect(port.calls).toEqual(["25000000"]);
    expect(within(picker).getByRole("button", { name: /Wise/ })).toBeTruthy();
    const unavailable = within(picker).getByText("Not available yet").closest("details")!;
    expect(within(unavailable).getByRole("img", { name: /Venmo/ })).toBeTruthy();
  });

  it("follows the host's initial tab and mode, and hides what it narrows out", async () => {
    stubApi();
    await renderTrade(
      <Trade look={FULL_LOOK} embed={{ initialTab: "trade", initialMode: "onramp" }} />,
    );
    expect(selectedTab()).toBe("Trade");
    expect(selectedMode()).toBe("Buy");
    cleanup();

    await renderTrade(
      <Trade look={FULL_LOOK} embed={{ rampProviders: [], initialMode: "onramp" }} />,
    );
    expect(selectedMode()).toBe("Swap");
    expect(
      within(screen.getByRole("tablist", { name: "Trade mode" }))
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Swap"]);
    fireEvent.click(tab("Transfer"));
    expect(screen.getByRole("textbox", { name: "To" })).toBeTruthy();
    cleanup();

    await renderTrade(
      <Trade look={FULL_LOOK} embed={{ initialTab: "trade", initialMode: "offramp" }} />,
    );
    expect(selectedTab()).toBe("Trade");
    expect(selectedMode()).toBe("Cash out");
    cleanup();

    await renderTrade(<Trade look={FULL_LOOK} embed={{ tabs: ["activity"] }} />);
    expect(tabNames()).toEqual(["Activity"]);
    expect(document.querySelector(".trade-card")).toBeNull();
  });

  it("opens Swap in the same frame with Base USDC selected from Cash out", async () => {
    const { quotes } = stubApi();
    const original = window.location.href;
    try {
      window.history.replaceState({}, "", "?initialMode=offramp&toChain=42161&ref=PARTNER");
      await renderTrade(<Trade look={FULL_LOOK} />);
      expect(selectedMode()).toBe("Cash out");
      const link = await screen.findByRole("link", { name: "Swap to USDC on Base" }, WAIT);
      expect(link.getAttribute("target")).toBe("_self");
      expect(screen.queryByLabelText("Cash out from")).toBeNull();

      // Follow the same URL contract without asking jsdom to perform a document navigation.
      const href = link.getAttribute("href")!;
      expect(new URLSearchParams(href).get("ref")).toBe("PARTNER");
      cleanup();
      window.history.replaceState({}, "", href);
      await renderTrade(<Trade look={FULL_LOOK} />);
      expect(selectedTab()).toBe("Trade");
      expect(selectedMode()).toBe("Swap");
      const receive = within(document.getElementById("swap-receive-row")!);
      expect(receive.getByRole("button", { name: "USDC - Change token" })).toBeTruthy();
      expect(receive.getByRole("button", { name: "On Base - Change network" })).toBeTruthy();
      expect(quotes()).toBe(0);
    } finally {
      window.history.replaceState({}, "", original);
    }
  });

  it("omits the cash-out Swap link when the host only enables Cash out", async () => {
    stubApi();
    await renderTrade(
      <Trade look={FULL_LOOK} embed={{ initialMode: "offramp", modes: ["offramp"] }} />,
    );
    expect(selectedMode()).toBe("Cash out");
    expect(screen.queryByRole("link", { name: "Swap to USDC on Base" })).toBeNull();
  });

  it.each(["processing", "completed"] as const)(
    "preserves a legacy %s cash-out route and its Activity on upgrade",
    async (state) => {
      const completed = state === "completed";
      const operationId = "legacy_cash_out_route";
      const id = "xi_legacy_cash_out";
      const timestamp = Date.now() - 60_000;
      const updated_at = new Date(timestamp).toISOString();
      const source = {
        asset: {
          kind: "crypto",
          chain_id: "eip155:1",
          asset_id: USDC_L1,
          symbol: "USDC",
          decimals: 6,
        },
        atomic: "5000000",
      };
      const checkpointKey = `xochi:w6:1:${TEST_ACCOUNT.toLowerCase()}`;
      const checkpoint = JSON.stringify({
        wallet: TEST_ACCOUNT,
        source,
        snapshot: {
          contract_version: "ramp/1",
          kind: "snapshot",
          operation_id: operationId,
          revision: "2",
          direction: "offramp",
          leg_order: ["xochi", "peer"],
          xochi: { name: "xochi", state, recoverable: !completed },
          peer: { name: "peer", state: "not_started", recoverable: false },
          allowed_actions: completed ? [] : ["check_status"],
          updated_at,
          terminal: false,
        },
        preview: {
          quoteId: "legacy_quote",
          expiresAt: updated_at,
          pay: source,
          receive: {
            asset: { ...source.asset, chain_id: "eip155:8453", asset_id: USDC_BASE },
            atomic: "4989000",
          },
          recipient: TEST_ACCOUNT,
          settlement: "public",
        },
      });
      const row = swapRecord({
        id,
        rampOperationId: operationId,
        timestamp,
        status: completed ? "completed" : "pending",
        intentStatus: completed ? "completed" : "executing",
        data: {
          ...swapRecord().data,
          fromChainId: 1,
          fromToken: USDC_L1,
          toChainId: 8453,
          toToken: USDC_BASE,
          settlementType: "public",
        },
      });
      window.localStorage.setItem(checkpointKey, checkpoint);
      seedActivity(row);
      const { quotes } = stubApi({
        "/status": { body: statusWire({ intent_id: id, status: "completed", terminal: true }) },
      });
      await renderTrade(<Trade look={FULL_LOOK} embed={{ initialMode: "offramp" }} />, {
        connected: true,
      });
      expect(screen.getByLabelText("USDC to cash out")).toBeTruthy();
      fireEvent.click(tab("Activity"));
      await waitFor(
        () => expect(listLocalSwaps(TEST_ACCOUNT)[0]?.intentStatus).toBe("completed"),
        WAIT,
      );
      expect(listLocalSwaps(TEST_ACCOUNT)).toEqual([
        expect.objectContaining({
          id,
          rampOperationId: operationId,
          timestamp,
          status: "completed",
          data: expect.objectContaining(row.data),
        }),
      ]);
      expect(document.querySelector("button.activity-line")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Cash-out to recover" })).toBeNull();
      expect(window.localStorage.getItem(checkpointKey)).toBe(checkpoint);
      expect(quotes()).toBe(0);
    },
  );

  it("offers Claims only to a connected wallet", async () => {
    stubApi();
    await renderTrade(<Trade look={FULL_LOOK} />);
    // A disconnected visitor can neither set up stealth keys nor claim, so the
    // tab would open on an empty panel.
    expect(tabNames()).toEqual(["Trade", "Transfer", "Activity"]);
  });
});

// ============================================================
// The swap survives a tab switch
// ============================================================

describe("leaving Swap mid-quote", () => {
  it("drops the old price but preserves the amount across rapid tab and mode switches", async () => {
    const api = stubApi();
    await renderTrade(<Trade look={FULL_LOOK} />);
    fireEvent.change(payAmount(), { target: { value: "1000" } });
    await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
    const before = api.quotes();
    fireEvent.click(tab("Activity"));
    fireEvent.click(tab("Trade"));
    fireEvent.click(modeTab("Buy"));
    fireEvent.click(modeTab("Cash out"));
    expect(document.querySelector(".quote-details")).toBeNull();
    fireEvent.click(modeTab("Swap"));
    expect(payAmount().value).toBe("1000");
    await waitFor(() => expect(api.quotes()).toBe(before + 1), WAIT);
    await waitFor(
      () => expect(screen.getByLabelText<HTMLInputElement>("Amount to receive").value).toBe("998"),
      WAIT,
    );
  });

  it("aborts an in-flight quote and ignores its late failure on return", async () => {
    stubApi();
    const late = Promise.withResolvers<never>();
    const getQuote = vi.spyOn(intentAPI, "getQuote").mockImplementationOnce(() => late.promise);
    try {
      await renderTrade(<Trade look={FULL_LOOK} />);
      fireEvent.change(payAmount(), { target: { value: "1000" } });
      await waitFor(() => expect(getQuote).toHaveBeenCalledOnce(), WAIT);
      const signal = getQuote.mock.calls[0][1]?.signal;
      fireEvent.click(modeTab("Cash out"));
      expect(signal?.aborted).toBe(true);
      fireEvent.click(modeTab("Swap"));
      await waitFor(() => expect(document.querySelector(".quote-details")).toBeTruthy(), WAIT);
      await act(async () => late.reject(new Error("obsolete")));
      expect(screen.getByLabelText<HTMLInputElement>("Amount to receive").value).toBe("998");
      expect(document.body.textContent).not.toContain("obsolete");
    } finally {
      getQuote.mockRestore();
    }
  });
});

// ============================================================
// Activity -> Swap and every claim path -> Claims
// ============================================================

describe("activity retry", () => {
  it("lands on Trade's Swap mode with the row's route prefilled", async () => {
    stubApi();
    // Only a failure the Worker marked `not_executed` is retried from the feed.
    seedActivity(swapRecord({ data: { ...swapRecord().data, substatus: "not_executed" } }));
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });

    // From Buy, so landing on Swap is the retry's doing.
    fireEvent.click(modeTab("Buy"));
    fireEvent.click(tab("Activity"));
    await expandActivityRow();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(selectedTab()).toBe("Trade");
    expect(selectedMode()).toBe("Swap");
    expect(visiblePanel().querySelector(".trade-card")).toBeTruthy();
    await waitFor(() => expect(payAmount().value).toBe("5"), WAIT);
  });
});

describe("claim paths land in Receive", () => {
  /** A wallet session plus one claimable settlement, served from the platform boundary. */
  const withClaimable = (): void => {
    sessionStorage.setItem(
      STORAGE_KEYS.walletSession,
      JSON.stringify({ token: "harness-wallet-session", wallet: TEST_ACCOUNT.toLowerCase() }),
    );
    stubApi({
      "/api/settlement": { body: { settlements: [{ status: "claimable" }] } },
      "/api/intent/history": { body: { orders: [], hasMore: false } },
    });
  };

  it("lands the claims nudge in Receive and counts the payment on the tab", async () => {
    withClaimable();
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });

    const nudge = await screen.findByRole("button", { name: /ready to claim/ }, WAIT);
    expect(tab("Claims").textContent).toContain("1");
    expect(screen.getByRole("tab", { name: /^Claims.*1 ready to claim/ })).toBeTruthy();

    fireEvent.click(nudge);
    expect(selectedTab()).toBe("Transfer");
    expect(screen.getByRole("region", { name: "Stealth funds" })).toBeTruthy();
  });

  it("opens the Activity claimable entry without scanning and drops its count on sign-out", async () => {
    withClaimable();
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    fireEvent.click(tab("Activity"));
    const entry = await screen.findByRole(
      "button",
      { name: /claimable.*Open Stealth funds/i },
      WAIT,
    );
    fireEvent.click(entry);
    const funds = within(screen.getByRole("region", { name: "Stealth funds" }));
    expect(funds.getByText("1 claimable")).toBeTruthy();
    expect(funds.queryByText("No stealth payments found")).toBeNull();

    act(clearWalletSession);
    expect(funds.queryByText("1 claimable")).toBeNull();
    expect(funds.getByRole("button", { name: "Sign in and set up" })).toBeTruthy();
  });

  it("lands the activity row's claim action in Receive", async () => {
    stubApi();
    seedActivity(
      swapRecord({
        id: "xi_stealth_done",
        status: "completed",
        intentStatus: "completed",
        data: { ...swapRecord().data, settlementType: "stealth" },
      }),
    );
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });

    fireEvent.click(tab("Activity"));
    await expandActivityRow();
    fireEvent.click(screen.getByRole("button", { name: "View Stealth funds" }));
    expect(selectedTab()).toBe("Transfer");
    expect(screen.getByRole("region", { name: "Stealth funds" })).toBeTruthy();
  });

  it("lands the stealth receipt's Claim your payment in Receive", async () => {
    // A stealth order to Ethereum L1, in flight when the tab was lost: the
    // panel resumes it, the solver reports it complete, and the modal shows the
    // stealth ending from the record alone, with no panel interaction.
    stubApi({
      "/status": {
        body: statusWire({ intent_id: "xi_stealth_l1", status: "completed", terminal: true }),
      },
    });
    seedActivity(
      swapRecord({
        id: "xi_stealth_l1",
        status: "pending",
        intentStatus: "settling",
        data: { ...swapRecord().data, toChainId: 1, toToken: USDC_L1, settlementType: "stealth" },
      }),
    );
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy(), WAIT);

    const claim = await screen.findByRole("button", { name: "Claim payment" }, WAIT);
    // Somewhere other than Claims first, so the landing is the click's doing.
    fireEvent.click(tab("Activity"));
    expect(selectedTab()).toBe("Activity");

    fireEvent.click(claim);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
    expect(selectedTab()).toBe("Transfer");
    expect(screen.getByRole("region", { name: "Stealth funds" })).toBeTruthy();
  });
});

describe("Claims sign-in scans", () => {
  const openSignIn = async (): Promise<Config> => {
    const { config } = await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    await waitFor(() => expect(config.state.status).toBe("connected"));
    fireEvent.click(tab("Claims"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Setup" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Open Stealth funds" }));
    await screen.findByRole("button", { name: "Sign in to scan" }, WAIT);
    return config;
  };

  it("signs in only on request and completes a scan with the post-auth authority", async () => {
    const signatures: string[] = [];
    stubApi(
      {
        "/api/auth/wallet/challenge": siweChallengeRoute,
        "/api/auth/wallet/verify": {
          body: { token: "claims-session", wallet: TEST_ACCOUNT },
        },
        "/api/stealth/announcements": {
          body: { announcements: [], count: 0 },
        },
      },
      {
        onWalletRpc: (method) => {
          if (method === "eth_sign" || method === "personal_sign") signatures.push(method);
        },
      },
    );
    const { config } = await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    await waitFor(() => expect(config.state.status).toBe("connected"));
    expect(signatures).toEqual([]);
    expect(getWalletToken()).toBeNull();
    fireEvent.click(tab("Claims"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Setup" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Open Stealth funds" }));
    const signIn = await screen.findByRole("button", { name: "Sign in to scan" }, WAIT);
    expect(signatures).toHaveLength(1);
    expect(screen.queryByText("No stealth payments found")).toBeNull();

    fireEvent.click(signIn);

    await screen.findByText("No stealth payments found", {}, WAIT);
    expect(getWalletToken()).toBe("claims-session");
    expect(signatures).toHaveLength(2);
  });

  it.each(["chain", "chain round trip", "wallet", "connector", "disconnect"] as const)(
    "does not transfer a pending sign-in scan across a %s change",
    async (change) => {
      let config!: Config;
      const replacement = makeTestConfig();
      let verifications = 0;
      let scans = 0;
      const changeConnection = (chainId: number): void => {
        config.setState((state) => {
          const connection = state.current && state.connections.get(state.current);
          if (!connection || !state.current) throw new Error("Harness wallet is not connected");
          return {
            ...state,
            status: change === "disconnect" ? "disconnected" : state.status,
            connections: new Map(state.connections).set(state.current, {
              ...connection,
              chainId,
              accounts:
                change === "wallet"
                  ? (["0x2222222222222222222222222222222222222222"] as const)
                  : connection.accounts,
              connector: change === "connector" ? replacement.connectors[0] : connection.connector,
            }),
          };
        });
      };
      stubApi({
        "/api/auth/wallet/challenge": siweChallengeRoute,
        "/api/auth/wallet/verify": {
          answer: () => {
            verifications += 1;
            const connection =
              config.state.current && config.state.connections.get(config.state.current);
            if (!connection) throw new Error("Harness wallet is not connected");
            const otherChain = connection.chainId === 8453 ? 1 : 8453;
            changeConnection(change.startsWith("chain") ? otherChain : connection.chainId);
            if (change === "chain round trip") changeConnection(connection.chainId);
            return { token: "claims-session", wallet: TEST_ACCOUNT };
          },
        },
        "/api/stealth/announcements": {
          answer: () => {
            scans += 1;
            return { announcements: [], count: 0 };
          },
        },
      });
      config = await openSignIn();

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Sign in to scan" }));
      });

      expect(verifications).toBe(1);
      expect(scans).toBe(0);
      expect(screen.queryByText("No stealth payments found")).toBeNull();
      if (change.startsWith("chain")) {
        expect(getWalletToken()).toBe("claims-session");
      }
    },
  );

  it("keeps rejected sign-in actionable without scanning", async () => {
    let scans = 0;
    stubApi({
      "/api/auth/wallet/challenge": siweChallengeRoute,
      "/api/auth/wallet/verify": { status: 401, body: { error: "Signature rejected" } },
      "/api/stealth/announcements": {
        answer: () => {
          scans += 1;
          return { announcements: [], count: 0 };
        },
      },
    });
    await openSignIn();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in to scan" }));
    });

    expect(getWalletToken()).toBeNull();
    expect(scans).toBe(0);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Sign in to scan" }).disabled,
    ).toBe(false);
    expect(screen.queryByText("No stealth payments found")).toBeNull();
  });
});

describe("Claims with locked keys", () => {
  const DAI_BASE = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";
  const stealthSwap = swapRecord({
    id: "xi_stealth_base",
    status: "completed",
    intentStatus: "completed",
    data: {
      ...swapRecord().data,
      toChainId: 8453,
      toToken: DAI_BASE,
      toAmount: "4980000000000000000",
      settlementType: "stealth",
    },
  });
  const signatures: string[] = [];
  let scans = 0;
  const stubClaims = (): void => {
    signatures.length = 0;
    scans = 0;
    stubApi(
      {
        "/api/settlement": {
          body: {
            settlements: [
              {
                status: "claimable",
                intentId: "xi_stealth_base",
                tokenAddress: DAI_BASE,
                amount: "4980000000000000000",
              },
            ],
          },
        },
        "/api/intent/history": { body: { orders: [], hasMore: false } },
        "/api/auth/wallet/challenge": siweChallengeRoute,
        "/api/auth/wallet/verify": { body: { token: "claims-session", wallet: TEST_ACCOUNT } },
        "/api/stealth/announcements": {
          answer: () => {
            scans += 1;
            return { announcements: [], count: 0 };
          },
        },
      },
      {
        onWalletRpc: (method) => {
          if (method === "eth_sign" || method === "personal_sign") signatures.push(method);
        },
      },
    );
  };

  it("shows what is waiting before any signature, then unlocks and scans in one click", async () => {
    sessionStorage.setItem(
      STORAGE_KEYS.walletSession,
      JSON.stringify({ token: "harness-wallet-session", wallet: TEST_ACCOUNT.toLowerCase() }),
    );
    // Set up on this device in an earlier session: only the public meta-address remains.
    window.localStorage.setItem(
      `${STORAGE_KEYS.stealthPrefix}${TEST_ACCOUNT.toLowerCase()}:1`,
      JSON.stringify(
        computeMetaAddressFromKeys(deriveStealthKeys(signAsTestAccount(STEALTH_DERIVE_MESSAGE)), 1),
      ),
    );
    stubClaims();
    seedActivity(stealthSwap);
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });

    await screen.findByRole("button", { name: /^Claim 4\.98 DAI/ }, WAIT);
    fireEvent.click(tab("Transfer"));
    fireEvent.click(within(visiblePanel()).getByRole("button", { name: "Receive" }));
    expect(
      within(visiblePanel()).getByText("4.98 DAI waiting on Base. Sign to unlock and claim."),
    ).toBeTruthy();
    expect(signatures).toEqual([]);
    expect(within(visiblePanel()).getByText(/Keys locked\./)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Unlock and scan" }));
    });

    await screen.findByText("No stealth payments found", {}, WAIT);
    expect(signatures).toHaveLength(1);
    expect(scans).toBe(5); // one per trusted chain: 1, 137, 4663, 8453, 42161

    // The scan found nothing to claim, so the server's row stops counting (item 533).
    expect(screen.queryByRole("tab", { name: /ready to claim/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Claim 4\.98 DAI/ })).toBeNull();
    fireEvent.click(tab("Activity"));
    expect(screen.queryByText(/claimable/)).toBeNull();
  });

  it("tells a never-set-up wallet to set up, then signs in, sets up and scans in one click", async () => {
    stubClaims();
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });
    fireEvent.click(tab("Transfer"));
    fireEvent.click(within(visiblePanel()).getByRole("button", { name: "Receive" }));
    expect(within(visiblePanel()).queryByText(/Keys locked/)).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in and set up" }));
    });

    await screen.findByText("No stealth payments found", {}, WAIT);
    expect(getWalletToken()).toBe("claims-session");
    expect(signatures).toHaveLength(2);
    expect(scans).toBe(5); // one per trusted chain: 1, 137, 4663, 8453, 42161
  });
});

// ============================================================
// Account chip
// ============================================================

describe("account chip", () => {
  const chipName = new RegExp(`^Account ${TEST_ACCOUNT.slice(0, 6)}…${TEST_ACCOUNT.slice(-4)} on `);

  it("is absent while disconnected", async () => {
    stubApi();
    await renderTrade(<Trade look={FULL_LOOK} />);
    expect(screen.queryByRole("button", { name: /^Account / })).toBeNull();
  });

  it("opens the account modal, whose Disconnect works", async () => {
    stubApi();
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true });

    const chip = await screen.findByRole("button", { name: chipName }, WAIT);
    expect(chip.querySelector("img.chain-icon")).toBeTruthy();

    fireEvent.click(chip);
    const disconnect = await screen.findByRole("button", { name: /Disconnect/ }, WAIT);
    fireEvent.click(disconnect);

    await waitFor(() => expect(screen.queryByRole("button", { name: chipName })).toBeNull(), WAIT);
    // Claims needs a wallet, so it goes with it.
    expect(tabNames()).toEqual(["Trade", "Transfer", "Activity"]);
  });
});
