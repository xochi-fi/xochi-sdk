// @vitest-environment jsdom

/**
 * Send/payment_app end to end, over S5's real maker adapter and S4's real
 * command client with an in-memory chain (src/test/offrampPort.ts).
 *
 * What must stay true:
 *   - only a fresh available rail can be estimated; a source other than Base
 *     USDC goes through the separate Swap setup;
 *   - review shows platform, currency, deposit, an approximate payout and the
 *     public Base transaction; the payee is masked once entered and must be
 *     declared the user's own; a stale estimate cannot be confirmed;
 *   - every wallet action is its own click, and the wallet signs only the plan
 *     S5 handed out for the connected account;
 *   - progress distinguishes awaiting buyer, matched, partly paid, delivered
 *     and returned; withdrawal is a separate prepare + wallet approval;
 *   - a reload resumes the open order and never prepares a second deposit;
 *   - the payee handle and deposit identifiers never reach the public
 *     summary, the protected mapping beyond its allowlist, or Activity.
 */

import { pad } from "viem";
import { ProtectedMakerMappings } from "../peer/protectedMapping.js";
import { useState } from "react";
import { openRampPicker } from "../../test/openRampPicker.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberRampRail } from "../availability/lastRail.js";
import { STORAGE_KEYS } from "../../constants.js";
import { markStealthClaim } from "../../lib/stealthClaimMarks.js";
import { connect, disconnect, getAccount } from "wagmi/actions";
import { mock } from "wagmi/connectors";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { apiStub, renderTrade, TEST_ACCOUNT } from "../../pages/trade/harness.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import {
  memoryOfframpPort,
  SYNTHETIC_DEPOSIT_ID,
  type TestOfframpPort,
} from "../../test/offrampPort.js";
import { depositFixture } from "../../test/depositFixture.js";
import { approvalFixture } from "../../test/approvalFixture.js";
import type { PeerMakerIO } from "../peer/offramp.js";
import { DEPOSIT_NOT_SENT } from "./useOfframp.js";
import { PaymentAppSend } from "./PaymentAppSend.js";
import { OfframpPortContext } from "./port.js";
import { OfframpActivityList, useLocalOfframps } from "./OfframpActivityList.js";
import { listLocalOfframps } from "./localOfframps.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { onlineManager } from "@tanstack/react-query";
import { TIMEOUTS } from "../../config.js";
import { PreferencesContext, usePreferencesSource } from "../../hooks/usePreferences.js";
import type { RampIntent } from "@xochi/client";

vi.setConfig({ testTimeout: testBudget({ renders: 2, waits: 12 }) });

const PAYEE = "synthetic-own-handle-42";

function Activity() {
  return <OfframpActivityList items={useLocalOfframps()} />;
}

async function mount(
  port: TestOfframpPort,
  stealthClaimedTo?: ReadonlySet<string>,
  fiatCurrency?: string,
) {
  return renderTrade(
    <OfframpPortContext value={port}>
      <PaymentAppSend active stealthClaimedTo={stealthClaimedTo} fiatCurrency={fiatCurrency} />
      <Activity />
    </OfframpPortContext>,
    { connected: true },
  );
}

const section = () => screen.getByRole("region", { name: "Cash out" });
/** The payout as it is read out; its currency is the control beside it. */
const payout = () => section().querySelector(".cash-line__get")?.textContent;
const payoutApp = () => screen.getByRole("button", { name: /^Payout app/ });

const slider = () => screen.getByRole<HTMLInputElement>("slider");
const line = () => screen.getByLabelText<HTMLInputElement>("USDC to cash out");
/** What the browser does to the slider under a finger or a key. */
const slideTo = (stop: number | string) =>
  fireEvent.change(slider(), { target: { value: String(stop) } });

async function chooseRail(amount = "25", rail = /Wise/) {
  fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: amount } });
  await openRampPicker("Payout app");
  const apps = await screen.findByRole("dialog", { name: "Payout app" }, WAIT);
  fireEvent.click(await within(apps).findByRole("button", { name: rail }, WAIT));
  // The estimate is a read: it follows the choice with no click.
  await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
}

function enterPayee() {
  const form = within(screen.getByRole("group", { name: "Payout account" }));
  fireEvent.change(form.getByLabelText(/Your own .* account/), { target: { value: PAYEE } });
}

/** One hold: own account, terms and the wallet steps that follow on their own. */
async function confirmReview() {
  enterPayee();
  fireEvent.click(screen.getByRole("button", { name: "Hold to cash out" }));
  await screen.findByRole("region", { name: "Cash-out order" }, WAIT);
}

/** The wallet steps prompt on their own after the hold; a click only resumes a declined one. */
async function approveInWallet(port: TestOfframpPort, count: number) {
  const resume = screen.queryByRole("button", { name: "Approve in wallet" });
  if (resume && port.signed.length < count) fireEvent.click(resume);
  await waitFor(() => expect(port.signed).toHaveLength(count), WAIT);
  await waitFor(
    () => expect(screen.queryByRole("button", { name: "Waiting for wallet…" })).toBeNull(),
    WAIT,
  );
}

async function deposited(port: TestOfframpPort) {
  await mount(port);
  await chooseRail();
  await confirmReview();
  // Approval, then deposit: both prompt on their own after the hold.
  await approveInWallet(port, 2);
  await screen.findByText("Finding a buyer", {}, WAIT);
}

const check = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Checking…" })).toBeNull(), WAIT);
};

beforeEach(() => {
  clearWalletSession();
  window.localStorage.clear();
  // The platform boundary: Xochi API and the mock wallet's RPC, never the network.
  vi.stubGlobal("fetch", apiStub({}));
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("estimate and review", () => {
  it("compares against unlocked funds and gives a verified cap priority", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    port.spendable = async () => ({ balance: 10000000n, locked: 8500000n });
    port.cap = "5000000";
    await mount(port);
    const input = screen.getByLabelText("USDC to cash out");
    fireEvent.change(input, { target: { value: "5" } });
    await screen.findByText(/Need 3.5 more/);
    fireEvent.change(input, { target: { value: "6" } });
    expect(screen.getByText("Limit: 5 USDC")).toBeTruthy();
    expect(screen.queryByText(/^Need /)).toBeNull();
    // The thumb is parked there already: the key is what the browser reports.
    fireEvent.keyDown(slider(), { key: "End" });
    expect(input).toHaveProperty("value", "1.5");
    await screen.findByText("Choose a payout app.");
  });

  it("holds maker estimates while the initial Base USDC read is pending", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    const balance = Promise.withResolvers<bigint>();
    port.spendable = () => balance.promise;
    await mount(port);
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "5" } });
    expect(screen.getByRole("status").textContent).toMatch(/Checking balance…/);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    await act(async () => balance.resolve(0n));
    await screen.findByText(/No USDC on Base/, {}, WAIT);
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("holds maker estimates while an initial balance lookup is paused offline", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    port.spendable = vi.fn().mockResolvedValue(0n);
    onlineManager.setOnline(false);
    await mount(port);
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "55" } });
    expect(screen.getByRole("status").textContent).toMatch(/Reconnect to check balance/);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(port.spendable).not.toHaveBeenCalled();
    await act(async () => onlineManager.setOnline(true));
    await screen.findByText(/No USDC on Base/, {}, WAIT);
  });

  it("discards an outstanding estimate after a refreshed balance shows a shortfall", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    let spendable = 55_000_000n;
    port.spendable = async () => spendable;
    const runtime = await port.runtime(TEST_ACCOUNT);
    const preview = runtime.client.preview.bind(runtime.client);
    const release = Promise.withResolvers<void>();
    const previewReady = Promise.withResolvers<void>();
    runtime.client.preview = async (...args) => {
      const result = await preview(...args);
      previewReady.resolve();
      await release.promise;
      return result;
    };
    await mount(port);
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "5" } });
    await openRampPicker("Payout app");
    const apps = screen.getByRole("dialog", { name: "Payout app" });
    fireEvent.click(await within(apps).findByRole("button", { name: /Wise/ }, WAIT));
    await previewReady.promise;
    spendable = 0n;
    await act(() => vi.advanceTimersByTimeAsync(TIMEOUTS.balanceRefresh / 2));
    await screen.findByText(/No USDC on Base/, {}, WAIT);
    await act(async () => release.resolve());
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
  });
  it("explains verified zero Base USDC at 5 and 55", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    port.spendable = vi.fn().mockResolvedValueOnce(0n).mockResolvedValueOnce(55_000_000n);
    await mount(port);
    const amount = screen.getByLabelText("USDC to cash out");
    fireEvent.change(amount, { target: { value: "5" } });
    const zero = await screen.findByText(/No USDC on Base/);
    expect(zero.textContent).toMatch(/No USDC on Base/);
    expect(zero.textContent).not.toMatch(/Only/);
    expect(amount.getAttribute("aria-describedby")).toBe(zero.id);
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.change(amount, { target: { value: "55" } });
    expect(screen.getByText(/No USDC on Base/)).toBe(zero);
    const retry = screen.getByRole("button", { name: "Recheck balance" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(document.activeElement).toBe(amount));
    expect(screen.queryByText(/No USDC on Base/)).toBeNull();
    const apps = await openRampPicker("Payout app");
    expect(within(apps).getByRole("button", { name: /Wise/ })).toBeTruthy();
  });

  it("keeps a recent verified shortfall when the balance refresh fails", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    port.spendable = vi
      .fn()
      .mockResolvedValueOnce(0n)
      .mockRejectedValueOnce(new Error("RPC unavailable"));
    await mount(port);
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "55" } });
    const retry = await screen.findByRole("button", { name: "Recheck balance" });
    retry.focus();
    fireEvent.click(retry);
    const status = await screen.findByText(/Balance not refreshed.*Last: 0 USDC/);
    expect(status.getAttribute("role")).toBe("status");
    expect(document.activeElement).toBe(retry);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
  });

  it("shows available and requested USDC when reducing the amount could help", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    port.spendable = async () => 10_000_000n;
    await mount(port);
    const amount = screen.getByLabelText("USDC to cash out");
    fireEvent.change(amount, { target: { value: "55" } });
    await screen.findByText(/Need 45 more/);
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.change(amount, { target: { value: "5" } });
    const apps = await openRampPicker("Payout app");
    await within(apps).findByRole("button", { name: /Wise/ }, WAIT);
    expect(screen.queryByText(/Need 45 more/)).toBeNull();
  });

  it("preserves unverified maker states when the balance lookup fails", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: [] });
    port.spendable = vi.fn().mockRejectedValue(new Error("RPC unavailable"));
    await mount(port);
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "55" } });
    await openRampPicker("Payout app");
    await screen.findAllByText(/Not confirmed by Peer/, {}, WAIT);
    expect(port.spendable).toHaveBeenCalledWith(TEST_ACCOUNT);
    expect(screen.queryByText(/Your wallet has/)).toBeNull();
  });

  it("warns above Confirm only when this wallet received a Stealth claim here", async () => {
    const warning = "Links your stealth payment to you";
    await mount(memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] }));
    await chooseRail();
    expect(screen.queryByText(warning)).toBeNull();
    cleanup();
    await mount(
      memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] }),
      new Set(["0x2222222222222222222222222222222222222222"]),
    );
    await chooseRail();
    expect(screen.queryByText(warning)).toBeNull();
    cleanup();
    await mount(
      memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] }),
      new Set([TEST_ACCOUNT.toLowerCase()]),
    );
    await chooseRail();
    const shown = screen.getByText(warning);
    const confirm = screen.getByRole("button", { name: "Hold to cash out" });
    expect(shown.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Never steers the user to a public send instead.
    expect(within(section()).queryByText(/send publicly|public send/i)).toBeNull();
  });

  it("still warns after a reload from the stored claim mark alone", async () => {
    markStealthClaim(TEST_ACCOUNT);
    await mount(memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] }));
    await chooseRail();
    expect(screen.getByText("Links your stealth payment to you")).toBeTruthy();
    window.localStorage.removeItem(STORAGE_KEYS.stealthClaimMarks);
  });

  it("falls back to this session's claims when storage is unavailable", async () => {
    await mount(
      memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] }),
      new Set([TEST_ACCOUNT.toLowerCase()]),
    );
    const blocked = vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    try {
      await chooseRail();
      expect(screen.getByText("Links your stealth payment to you")).toBeTruthy();
    } finally {
      blocked.mockRestore();
    }
  });

  it.each([
    [undefined, "USD"],
    ["GBP", "GBP"],
    ["JPY", "USD"],
  ])("resolves host default %s to %s for discovery", async (host, expected) => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    const discovery = vi.spyOn((await port.runtime(TEST_ACCOUNT)).provider, "capabilities");
    await mount(port, undefined, host);
    const select = screen.getByLabelText("Receive in");
    expect(select).toHaveProperty("value", expected);
    expect([...select.querySelectorAll("option")].map((o) => o.value)).toEqual([
      "USD",
      "EUR",
      "GBP",
    ]);
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "5" } });
    await waitFor(() => expect(discovery).toHaveBeenCalledOnce(), WAIT);
    expect(discovery.mock.calls[0][0].fiat.currency).toBe(expected);
  });

  describe("opens in the chosen display currency", () => {
    type Bridge = NonNullable<Parameters<typeof usePreferencesSource>[0]>;
    type Shown = ReturnType<Bridge["preferences"]>;

    /** Cash out in a frame whose host names a currency by message, as xochi.fi's header does. */
    async function framed(
      currency: string,
      url?: string,
      port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["venmo", "revolut"] }),
    ) {
      let shown = { country: "US", locale: "en-US", currency } as Shown;
      const listeners = new Set<() => void>();
      const bridge = {
        preferences: () => shown,
        onPreferences: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      } as unknown as Bridge;
      function Frame() {
        return (
          <PreferencesContext value={usePreferencesSource(bridge)}>
            <OfframpPortContext value={port}>
              <PaymentAppSend active fiatCurrency={url} />
            </OfframpPortContext>
          </PreferencesContext>
        );
      }
      await renderTrade(<Frame />, { connected: true });
      return (next: string) =>
        act(async () => {
          shown = { ...shown, currency: next } as Shown;
          for (const listener of listeners) listener();
        });
    }
    const opened = () => screen.getByLabelText<HTMLSelectElement>("Receive in").value;
    /** Whether the currency is ringed, as it is when it changed by itself. */
    const ringed = () =>
      section().querySelector(".cash-line__currency.cash-line--switched") !== null;
    /** Whether the app is, as it is when it changed with the currency. */
    const appRinged = () => payoutApp().classList.contains("cash-line--switched");

    it.each([
      // [display currency, the host's URL, Cash out]
      ["GBP", undefined, "GBP"],
      ["EUR", undefined, "EUR"],
      ["USD", undefined, "USD"],
      ["CHF", undefined, "USD"],
      ["GBP", "EUR", "EUR"],
      ["GBP", "USD", "USD"],
      ["GBP", "CAD", "USD"],
    ])("display currency %s, host %s: %s", async (figures, url, expected) => {
      await framed(figures, url);
      expect(opened()).toBe(expected);
    });

    it("follows a change until an app or an amount is in, then holds still", async () => {
      const change = await framed("USD");
      await change("EUR");
      expect(opened()).toBe("EUR");
      expect(ringed()).toBe(false);
      await change("USD");
      const amount = screen.getByLabelText("USDC to cash out");
      fireEvent.change(amount, { target: { value: "2" } });
      await change("GBP");
      expect(opened()).toBe("USD");
      await chooseRail("25", /Venmo/);
      await change("EUR");
      // Venmo pays USD only.
      expect(opened()).toBe("USD");
      expect(payoutApp().getAttribute("aria-label")).toContain("Venmo");
      expect(payout()).toBe("You get ≈ 24.75");
      // The app stays chosen while the amount is retyped.
      fireEvent.change(amount, { target: { value: "" } });
      await change("GBP");
      expect(opened()).toBe("USD");
    });

    it("keeps the currency picked by hand", async () => {
      const change = await framed("GBP");
      fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "EUR" } });
      await change("USD");
      expect(opened()).toBe("EUR");
    });

    describe("switches to USD when no app pays it", () => {
      type Rails = Partial<Record<string, readonly string[]>>;
      /** What Peer's reader makes of an answer that lists no app. */
      const UNLISTED = {
        offers: [],
        estimates: [],
        availability: { state: "availability_unknown", reason_code: "capability_unavailable" },
        code: "capability_unavailable",
      } as const;
      /** Peer with these apps per currency, the currencies it was asked for, and a gate on USD. */
      async function peer(rails: Rails) {
        const port = memoryOfframpPort({
          account: TEST_ACCOUNT,
          makerRails: ["venmo", "revolut", "wise"],
        });
        const evidence = port.maker.evidence.bind(port.maker);
        port.maker.evidence = (intent, rail, wallet) =>
          (rails[intent.fiat.currency]?.includes(rail)
            ? evidence(intent, rail, wallet)
            : undefined) as ReturnType<typeof evidence>;
        const asked: string[] = [];
        const gate = { usd: Promise.resolve() };
        const { provider } = await port.runtime(TEST_ACCOUNT);
        const read = provider.capabilities.bind(provider);
        provider.capabilities = async (intent, signal) => {
          asked.push(intent.fiat.currency);
          if (intent.fiat.currency === "USD") await gate.usd;
          return rails[intent.fiat.currency]?.length ? read(intent, signal) : UNLISTED;
        };
        return { port, asked, gate, rails };
      }
      const type = (value: string) => fireEvent.change(line(), { target: { value } });
      const reviewed = () => screen.findByRole("region", { name: "Review cash-out" }, WAIT);
      /** What an answer that lists no app reads as. */
      const NONE = "Not confirmed by Peer";
      /** Revolut's estimate in EUR, Wise's offer run out and EUR empty by the next read. */
      async function wiseRanOut() {
        const stub = await peer({ EUR: ["revolut", "wise"], USD: ["venmo"] });
        const evidence = stub.port.maker.evidence;
        stub.port.maker.evidence = (intent, rail, wallet) => {
          const value = evidence(intent, rail, wallet);
          if (rail === "wise") value.valid_until = new Date(stub.port.now() + 1_000).toISOString();
          return value;
        };
        await framed("EUR", undefined, stub.port);
        await chooseRail("25", /Revolut/);
        await waitFor(() => expect(payout()).toBe("You get ≈ 24.75"), WAIT);
        enterPayee();
        stub.rails.EUR = [];
        await act(() => new Promise((done) => setTimeout(done, 1_100)));
        const before = stub.asked.length;
        await openRampPicker("Payout app");
        // The list reads the offers again, with the screen left as it is.
        await waitFor(() => expect(stub.asked.length).toBeGreaterThan(before), WAIT);
        return { ...stub, reread: () => stub.asked.slice(before) };
      }
      const settle = () => act(() => new Promise((done) => setTimeout(done, 50)));

      it.each(["EUR", "GBP"])("no app in %s, one in USD", async (currency) => {
        const { port, asked, gate } = await peer({ USD: ["venmo"] });
        let answer = () => {};
        gate.usd = new Promise((resolve) => (answer = resolve));
        await framed(currency, undefined, port);
        const said = new Set<string>();
        const watch = new MutationObserver(() => said.add(section().textContent ?? ""));
        watch.observe(section(), { childList: true, characterData: true, subtree: true });
        expect(opened()).toBe(currency);
        type("25");
        await waitFor(() => expect(asked).toEqual([currency, "USD"]), WAIT);
        // Still what an offer check shows, in the currency it began in.
        expect(opened()).toBe(currency);
        within(section()).getByText("Checking…");
        expect(ringed()).toBe(false);
        answer();
        await waitFor(() => expect(opened()).toBe("USD"), WAIT);
        expect(ringed()).toBe(true);
        // The first app is a choice filled in: none changed.
        expect(appRinged()).toBe(false);
        await reviewed();
        expect(payoutApp().getAttribute("aria-label")).toContain("Venmo");
        expect(payout()).toBe("You get ≈ 24.75");
        watch.disconnect();
        // Straight from the check to the app: no empty answer, no app to choose.
        expect(
          [...said].filter((text) =>
            [NONE, "No payout apps available", "Choose a payout app."].some((s) =>
              text.includes(s),
            ),
          ),
        ).toEqual([]);
        // The switch asks nothing again: the last read is the estimate's own.
        expect(asked).toEqual([currency, "USD", "USD"]);
        // Once: the renders since have not started it again.
        await waitFor(() => expect(ringed()).toBe(false), WAIT);
        type("30");
        await waitFor(() => expect(payout()).toBe("You get ≈ 29.70"), WAIT);
        expect(ringed()).toBe(false);
      });

      it("for an account not registered yet", async () => {
        const { port } = await peer({ USD: ["venmo"] });
        port.maker.ready.sellerSetup = "required";
        port.maker.credential = "missing";
        await framed("EUR", undefined, port);
        type("25");
        await screen.findByRole("form", { name: /^Set up .* with Peer$/ }, WAIT);
        expect(opened()).toBe("USD");
      });

      it("drops the ring when the user picks a currency under it", async () => {
        const { port } = await peer({ USD: ["venmo"] });
        await framed("EUR", undefined, port);
        type("25");
        await waitFor(() => expect(ringed()).toBe(true), WAIT);
        fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "GBP" } });
        expect(ringed()).toBe(false);
      });

      it("no app in EUR nor in USD: nothing changes", async () => {
        const { port, asked } = await peer({});
        await framed("EUR", undefined, port);
        type("25");
        await within(section()).findByText(NONE, {}, WAIT);
        expect(opened()).toBe("EUR");
        expect(asked).toEqual(["EUR", "USD"]);
        // Once per empty answer: another amount is another answer.
        type("30");
        await waitFor(() => expect(asked).toEqual(["EUR", "USD", "EUR", "USD"]), WAIT);
        await within(section()).findByText(NONE, {}, WAIT);
        expect(opened()).toBe("EUR");
      });

      it.each([
        ["picked by hand", "GBP", undefined, "EUR"],
        ["set in the URL", "EUR", "GBP", "GBP"],
      ])("keeps a currency %s", async (_, display, url, shown) => {
        const { port, asked } = await peer({ USD: ["venmo"] });
        await framed(display, url, port);
        if (!url)
          fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: shown } });
        type("25");
        await within(section()).findByText(NONE, {}, WAIT);
        expect(opened()).toBe(shown);
        expect(ringed()).toBe(false);
        expect(asked).toEqual([shown]);
      });

      it("asks nothing more when an app pays the display currency", async () => {
        const { port, asked } = await peer({ EUR: ["revolut"], USD: ["venmo"] });
        await framed("EUR", undefined, port);
        type("25");
        await reviewed();
        expect(opened()).toBe("EUR");
        // The offers, then the estimate's own read.
        expect(asked).toEqual(["EUR", "EUR"]);
      });

      it("asks nothing more when Peer did not answer", async () => {
        const { port, asked } = await peer({ USD: ["venmo"] });
        const { provider } = await port.runtime(TEST_ACCOUNT);
        const read = provider.capabilities.bind(provider);
        provider.capabilities = async (intent, signal) => {
          await read(intent, signal);
          return { offers: [], code: "provider_timeout" };
        };
        await framed("EUR", undefined, port);
        type("25");
        await waitFor(() => expect(within(section()).queryByText("Checking…")).toBeNull(), WAIT);
        expect(opened()).toBe("EUR");
        expect(asked).toEqual(["EUR"]);
      });

      it.each(["EUR", "USD"])("switches on Check again after no answer in %s", async (down) => {
        const { port, asked } = await peer({ USD: ["venmo"] });
        const { provider } = await port.runtime(TEST_ACCOUNT);
        const read = provider.capabilities.bind(provider);
        let out = true;
        provider.capabilities = async (intent, signal) => {
          const answer = await read(intent, signal);
          return out && intent.fiat.currency === down
            ? { offers: [], code: "capabilities_unavailable" }
            : answer;
        };
        await framed("EUR", undefined, port);
        type("25");
        const again = await screen.findByRole("button", { name: "Check again" }, WAIT);
        expect(opened()).toBe("EUR");
        out = false;
        asked.length = 0;
        fireEvent.click(again);
        await reviewed();
        expect(opened()).toBe("USD");
        expect(payoutApp().getAttribute("aria-label")).toContain("Venmo");
        expect(asked).toEqual(["EUR", "USD", "USD"]);
      });

      it("asks a USD visitor once when no app pays USD", async () => {
        const { port, asked } = await peer({});
        await framed("USD", undefined, port);
        type("25");
        await within(section()).findByText(NONE, {}, WAIT);
        expect(asked).toEqual(["USD"]);
      });

      it("switches too when EUR's apps are listed but none can be used", async () => {
        const { port, asked } = await peer({ EUR: ["unusable"], USD: ["venmo"] });
        await framed("EUR", undefined, port);
        type("25");
        await reviewed();
        expect(opened()).toBe("USD");
        expect(payoutApp().getAttribute("aria-label")).toContain("Venmo");
        expect(asked).toEqual(["EUR", "USD", "USD"]);
      });

      it("stays in EUR when apps are listed in both and none can be used", async () => {
        const { port, asked } = await peer({ EUR: ["unusable"], USD: ["unusable"] });
        await framed("EUR", undefined, port);
        type("25");
        await within(section()).findByText("No payout apps available", {}, WAIT);
        expect(opened()).toBe("EUR");
        expect(asked).toEqual(["EUR", "USD"]);
      });

      it("keeps the estimate and the typed account when the app list reads again", async () => {
        const { reread } = await wiseRanOut();
        await settle();
        expect(reread()).toEqual(["EUR"]);
        expect(opened()).toBe("EUR");
        expect(payout()).toBe("You get ≈ 24.75");
        expect(screen.getByLabelText<HTMLInputElement>(/Your own .* account/).value).toBe(PAYEE);
      });

      it("keeps what is being confirmed when the USD answer lands", async () => {
        const { port, gate } = await wiseRanOut();
        let answer = () => {};
        gate.usd = new Promise((resolve) => (answer = resolve));
        // The confirm's own reads wait too, so the hold is under way when USD answers.
        const { client } = await port.runtime(TEST_ACCOUNT);
        const approve = client.approve.bind(client);
        let go = () => {};
        const held = new Promise<void>((resolve) => (go = resolve));
        client.approve = async (...args) => {
          await held;
          return approve(...args);
        };
        fireEvent.click(screen.getByRole("button", { name: "Hold to cash out" }));
        answer();
        await settle();
        expect(opened()).toBe("EUR");
        expect(payoutApp().getAttribute("aria-label")).toContain("Revolut");
        screen.getByRole("region", { name: "Review cash-out" });
        go();
      });

      it("keeps the currency under a running registration when the USD answer lands", async () => {
        const { port, asked, gate, rails } = await peer({ EUR: ["revolut"], USD: ["venmo"] });
        port.maker.ready.sellerSetup = "required";
        port.maker.credential = "missing";
        let answer = () => {};
        gate.usd = new Promise((resolve) => (answer = resolve));
        port.maker.registerOwnPayee = () => new Promise(() => {});
        await framed("EUR", undefined, port);
        type("25");
        const form = await screen.findByRole("form", { name: "Set up Revolut with Peer" }, WAIT);
        fireEvent.change(within(form).getByRole("textbox"), { target: { value: PAYEE } });
        rails.EUR = [];
        type("30");
        await waitFor(() => expect(asked).toEqual(["EUR", "EUR", "USD"]), WAIT);
        fireEvent.click(screen.getByRole("button", { name: "Register with Peer" }));
        answer();
        await settle();
        expect(opened()).toBe("EUR");
      });

      it("keeps the currency once an account is registered before the USD answer lands", async () => {
        const { port, asked, gate, rails } = await peer({ EUR: ["revolut"], USD: ["venmo"] });
        port.maker.ready.sellerSetup = "required";
        port.maker.credential = "missing";
        let answer = () => {};
        gate.usd = new Promise((resolve) => (answer = resolve));
        await framed("EUR", undefined, port);
        type("25");
        const form = await screen.findByRole("form", { name: "Set up Revolut with Peer" }, WAIT);
        fireEvent.change(within(form).getByRole("textbox"), { target: { value: PAYEE } });
        rails.EUR = [];
        type("30");
        await waitFor(() => expect(asked).toEqual(["EUR", "EUR", "USD"]), WAIT);
        fireEvent.click(screen.getByRole("button", { name: "Register with Peer" }));
        // Registered: EUR is read again, with USD's first answer still out.
        await waitFor(() => expect(asked.length).toBeGreaterThan(3), WAIT);
        answer();
        await settle();
        expect(opened()).toBe("EUR");
        expect(asked).toEqual(["EUR", "EUR", "USD", "EUR"]);
      });

      it("stays in USD for another amount and another display currency", async () => {
        const { port, asked, rails } = await peer({ USD: ["venmo"] });
        const change = await framed("EUR", undefined, port);
        type("25");
        await reviewed();
        // EUR has an app again; the switch holds all the same.
        rails.EUR = ["revolut"];
        type("30");
        await waitFor(() => expect(payout()).toBe("You get ≈ 29.70"), WAIT);
        await change("GBP");
        expect(opened()).toBe("USD");
        expect(asked.slice(1)).not.toContain("EUR");
      });

      it("drops an app that has no offer in USD, even one picked by hand", async () => {
        const { port, rails } = await peer({ EUR: ["revolut", "wise"], USD: ["venmo"] });
        await framed("EUR", undefined, port);
        await chooseRail("25", /Wise/);
        rails.EUR = [];
        type("30");
        await waitFor(() => expect(opened()).toBe("USD"), WAIT);
        expect(payoutApp().getAttribute("aria-label")).toContain("Venmo");
        expect([ringed(), appRinged()]).toEqual([true, true]);
        await waitFor(() => expect(payout()).toBe("You get ≈ 29.70"), WAIT);
        await waitFor(() => expect([ringed(), appRinged()]).toEqual([false, false]), WAIT);
        type("31");
        await waitFor(() => expect(payout()).toBe("You get ≈ 30.69"), WAIT);
        expect(appRinged()).toBe(false);
      });

      it("rings the currency alone when the app stays", async () => {
        const { port, rails } = await peer({ EUR: ["revolut"], USD: ["venmo", "revolut"] });
        await framed("EUR", undefined, port);
        type("25");
        await reviewed();
        rails.EUR = [];
        type("30");
        await waitFor(() => expect(ringed()).toBe(true), WAIT);
        expect(payoutApp().getAttribute("aria-label")).toContain("Revolut");
        expect(appRinged()).toBe(false);
      });

      it("drops the app's ring when the user picks an app under it", async () => {
        const { port, rails } = await peer({ EUR: ["revolut"], USD: ["venmo", "wise"] });
        await framed("EUR", undefined, port);
        type("25");
        await reviewed();
        rails.EUR = [];
        type("30");
        await waitFor(() => expect(appRinged()).toBe(true), WAIT);
        fireEvent.click(payoutApp());
        const other = /Venmo/.test(payoutApp().getAttribute("aria-label")!) ? /Wise/ : /Venmo/;
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: other }));
        expect(payoutApp().getAttribute("aria-label")).toMatch(other);
        expect(appRinged()).toBe(false);
      });
    });
  });

  it("always lists every currency, and leaves an app that does not pay the picked one", async () => {
    await mount(memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["venmo", "revolut"] }));
    await chooseRail("25", /Venmo/);
    const select = screen.getByLabelText("Receive in");
    expect(select.textContent).toBe("USDEURGBP");
    fireEvent.change(select, { target: { value: "EUR" } });
    // Venmo pays no EUR: never shown with it, not even while Peer is read.
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    expect(payoutApp().getAttribute("aria-label")).not.toContain("Venmo");
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
    // A logo alone: its button and its mark say the name.
    expect(payoutApp().getAttribute("aria-label")).toContain("Revolut");
    within(payoutApp()).getByRole("img", { name: "Revolut" });
    expect(payout()).toBe("You get ≈ 24.75");
    const eur = await openRampPicker("Payout app");
    await within(eur).findByRole("button", { name: /Revolut/ }, WAIT);
    expect(within(eur).queryByText("Venmo")).toBeNull();
  });

  it.each([
    ["Revolut", "EUR"],
    ["Revolut", "GBP"],
    ["Wise", "EUR"],
    ["Wise", "GBP"],
  ])("reviews and orders a %s payout in %s", async (app, currency) => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port, undefined, currency);
    await chooseRail("25", new RegExp(app));
    expect(payout()).toBe("You get ≈ 24.75");
    expect(screen.getByLabelText("Receive in")).toHaveProperty("value", currency);
    // 1% under the estimate: 24.5025, never rounded up.
    expect(screen.getByText("Minimum").nextElementSibling?.textContent).toBe(`24.50 ${currency}`);
    await confirmReview();
    const order = screen.getByRole("region", { name: "Cash-out order" });
    expect(order.textContent).toContain(`≈ 24.75 ${currency}`);
  });

  it("keeps the app and the review through a currency change, holding nothing old", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail("25", /Revolut/);
    enterPayee();
    const review = screen.getByRole("region", { name: "Review cash-out" });
    const hold = within(review).getByRole("button", { name: "Hold to cash out" });
    // USD's rate is fixed: there is no lower amount to show.
    expect(within(review).queryByText("Minimum")).toBeNull();
    fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "EUR" } });
    // The USD estimate is gone at once and cannot be confirmed; its review is not.
    expect(screen.getByRole("region", { name: "Review cash-out" })).toBe(review);
    expect(section().textContent).not.toContain("24.75");
    expect(hold.getAttribute("aria-disabled")).toBe("true");
    expect(payoutApp().getAttribute("aria-label")).toContain("Revolut");
    await waitFor(() => expect(payout()).toBe("You get ≈ 24.75"), WAIT);
    expect(screen.getByRole("region", { name: "Review cash-out" })).toBe(review);
    expect(hold.getAttribute("aria-disabled")).toBe("false");
    const minimum = () => screen.getByText("Minimum").nextElementSibling?.textContent;
    expect(minimum()).toBe("24.50 EUR");
    // The old currency's floor goes with its payout.
    fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "GBP" } });
    expect(minimum()).toBe("");
  });

  it("keeps the estimate while cents that change nothing are typed", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    const runtime = await port.runtime(TEST_ACCOUNT);
    const reads = vi.spyOn(runtime.provider, "capabilities");
    await mount(port);
    await chooseRail("25", /Revolut/);
    enterPayee();
    const before = reads.mock.calls.length;
    const hold = screen.getByRole("button", { name: "Hold to cash out" });
    for (const value of ["25.", "25.0", "25.00"]) {
      fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value } });
      expect(payout()).toBe("You get ≈ 24.75");
      expect(hold.getAttribute("aria-disabled")).toBe("false");
    }
    expect(reads.mock.calls.length).toBe(before);
  });

  it("keeps the app and the review through an amount change, holding nothing old", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail("25", /Revolut/);
    enterPayee();
    const amount = screen.getByLabelText("USDC to cash out");
    const review = screen.getByRole("region", { name: "Review cash-out" });
    const hold = within(review).getByRole("button", { name: "Hold to cash out" });
    fireEvent.change(amount, { target: { value: "50" } });
    expect(screen.getByRole("region", { name: "Review cash-out" })).toBe(review);
    within(payoutApp()).getByRole("img", { name: "Revolut" });
    expect(section().textContent).not.toContain("24.75");
    expect(hold.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(hold);
    await waitFor(() => expect(payout()).toBe("You get ≈ 49.50"), WAIT);
    expect(port.maker.registeredAccounts).toEqual([]);
    expect(screen.getByRole("region", { name: "Review cash-out" })).toBe(review);
    expect(hold.getAttribute("aria-disabled")).toBe("false");
    // Nothing to price: the review goes, the app and what was typed do not.
    fireEvent.change(amount, { target: { value: "" } });
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    within(payoutApp()).getByRole("img", { name: "Revolut" });
    fireEvent.change(amount, { target: { value: "50" } });
    expect(await screen.findByLabelText("Your own Revolut account", {}, WAIT)).toHaveProperty(
      "value",
      PAYEE,
    );
  });

  /** Review 25 USDC in USD, then EUR: `landed` releases its estimate, still being read. */
  async function whileEstimating(port: TestOfframpPort) {
    port.spendable = async () => 100_000_000n;
    const runtime = await port.runtime(TEST_ACCOUNT);
    await mount(port);
    await chooseRail("25", /Revolut/);
    enterPayee();
    const preview = runtime.client.preview.bind(runtime.client);
    const late = Promise.withResolvers<void>();
    const asked = vi.spyOn(runtime.client, "preview").mockImplementationOnce(async (...args) => {
      const result = await preview(...args);
      await late.promise;
      return result;
    });
    const currency = screen.getByLabelText("Receive in");
    fireEvent.change(currency, { target: { value: "EUR" } });
    await waitFor(() => expect(asked).toHaveBeenCalledOnce(), WAIT);
    return {
      backToUsd: () => fireEvent.change(currency, { target: { value: "USD" } }),
      land: () => act(async () => late.resolve()),
    };
  }

  it.each(["", "1000", "5"])(
    "never holds the old amount after %j is typed while an estimate is read",
    async (typed) => {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      const { backToUsd, land } = await whileEstimating(port);
      fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: typed } });
      backToUsd();
      expect(section().textContent).not.toContain("24.75");
      const hold = screen.queryByRole("button", { name: "Hold to cash out" });
      expect(hold?.getAttribute("aria-disabled") ?? "true").toBe("true");
      await land();
      if (typed !== "5") {
        expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
        return;
      }
      await waitFor(() => expect(payout()).toBe("You get ≈ 4.95"), WAIT);
      fireEvent.click(screen.getByRole("button", { name: "Hold to cash out" }));
      await approveInWallet(port, 2);
      expect(port.maker.preparedAmount).toBe("5000000");
    },
  );

  it("never holds the old app after another is picked while an estimate is read", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    const { backToUsd, land } = await whileEstimating(port);
    const apps = await openRampPicker("Payout app");
    fireEvent.click(await within(apps).findByRole("button", { name: "Wise" }, WAIT));
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    backToUsd();
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    await land();
    // The next review is Wise's, and asks for a Wise account.
    const wise = await screen.findByLabelText("Your own Wise account", {}, WAIT);
    // What was typed for Revolut never becomes a Wise account.
    expect(wise).toHaveProperty("value", "");
    within(payoutApp()).getByRole("img", { name: "Wise" });
  });

  it("locks the amount, the app and the currency while the hold is confirming", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.spendable = async () => 100_000_000n;
    const runtime = await port.runtime(TEST_ACCOUNT);
    vi.spyOn(runtime.client, "approve").mockReturnValue(new Promise<never>(() => {}));
    await mount(port);
    await chooseRail();
    const controls = [
      screen.getByLabelText("USDC to cash out"),
      screen.getByLabelText("Receive in"),
      slider(),
    ];
    for (const control of controls) expect(control).toHaveProperty("disabled", false);
    expect(payoutApp().getAttribute("aria-disabled")).toBe("false");
    enterPayee();
    fireEvent.click(screen.getByRole("button", { name: "Hold to cash out" }));
    for (const control of controls) expect(control).toHaveProperty("disabled", true);
    expect(payoutApp().getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps the registered account while the hold is confirming", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    const { client } = await port.runtime(TEST_ACCOUNT);
    vi.spyOn(client, "approve").mockReturnValue(new Promise<never>(() => {}));
    await mount(port);
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "25" } });
    await openRampPicker("Payout app");
    fireEvent.click(await screen.findByRole("button", { name: "Revolut" }, WAIT));
    const setup = within(screen.getByRole("form", { name: "Set up Revolut with Peer" }));
    fireEvent.change(setup.getByRole("textbox"), { target: { value: PAYEE } });
    port.maker.ready.sellerSetup = "ready";
    fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
    const hold = await screen.findByRole("button", { name: "Hold to cash out" }, WAIT);
    await waitFor(() => expect(hold.getAttribute("aria-disabled")).toBe("false"), WAIT);
    const change = screen.getByRole("button", { name: "Use a different account" });
    expect(change).toHaveProperty("disabled", false);
    fireEvent.click(hold);
    screen.getByRole("button", { name: "Confirming…" });
    expect(change).toHaveProperty("disabled", true);
  });

  it("shows a fee the estimate carries", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    const evidence = port.maker.evidence.bind(port.maker);
    vi.spyOn(port.maker, "evidence").mockImplementation((...args) =>
      Object.assign(evidence(...args), { fees: [{ code: "peer_fee", atomic: "100000" }] }),
    );
    await mount(port);
    await chooseRail();
    expect(screen.getByText("Peer fee").nextElementSibling?.textContent).toBe("0.1 USDC");
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "50" } });
    expect(screen.getByText("Peer fee").nextElementSibling?.textContent).toBe("");
  });

  it("renews the figures at the slider's right end, within the cap", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.spendable = async () => 100_000_000n;
    port.cap = "50000000";
    await mount(port);
    await chooseRail();
    slideTo(slider().max);
    expect(line().value).toBe("50");
    expect(section().textContent).not.toContain("24.75");
    await waitFor(() => expect(payout()).toBe("You get ≈ 49.50"), WAIT);
  });

  it("signs nothing for a press that began before the new estimate landed", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail();
    enterPayee();
    const hold = screen.getByRole("button", { name: "Hold to cash out" });
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "60" } });
    expect(hold.getAttribute("aria-disabled")).toBe("true");
    fireEvent.pointerDown(hold, { button: 0, pointerId: 1 });
    await waitFor(() => expect(hold.getAttribute("aria-disabled")).toBe("false"), WAIT);
    expect(hold.isConnected).toBe(true);
    fireEvent.pointerUp(hold, { pointerId: 1 });
    fireEvent.click(hold);
    expect(hold.textContent).toBe("Hold to cash out");
    expect(port.maker.registeredAccounts).toEqual([]);
    expect(port.signed).toEqual([]);
    // Assistive technology's own click on the active button goes on.
    fireEvent.click(hold);
    await approveInWallet(port, 2);
  });

  it("closes the review when the balance falls below its amount, until it is back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ttlMs = 10 * 60_000;
    Object.defineProperty(port.maker.clock, "t", { get: () => Date.now() });
    let spendable = 100_000_000n;
    port.spendable = async () => spendable;
    await mount(port);
    await chooseRail("80");
    enterPayee();
    const hold = () => screen.queryByRole("button", { name: "Hold to cash out" });
    expect(hold()?.getAttribute("aria-disabled")).toBe("false");
    spendable = 50_000_000n;
    await act(() => vi.advanceTimersByTimeAsync(TIMEOUTS.balanceRefresh / 2));
    await screen.findByText("Need 30 more", {}, WAIT);
    await waitFor(() => expect(hold()).toBeNull(), WAIT);
    spendable = 100_000_000n;
    await act(() => vi.advanceTimersByTimeAsync(TIMEOUTS.balanceRefresh / 2));
    // The review comes back with the account as typed.
    await waitFor(() => expect(hold()?.getAttribute("aria-disabled")).toBe("false"), WAIT);
    expect(payout()).toBe("You get ≈ 79.20");
    expect(port.signed).toEqual([]);
  });

  it("closes the review when the new amount is over the cap", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.cap = "50000000";
    await mount(port);
    await chooseRail();
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "60" } });
    screen.getByText("Limit: 50 USDC");
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Hold/ })).toBeNull();
  });

  describe("the slider", () => {
    /** With 100 USDC and a Wise review of 25 on screen, its account typed. */
    async function reviewing(change?: (port: TestOfframpPort) => void) {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      port.spendable = async () => 100_000_000n;
      change?.(port);
      await mount(port);
      await chooseRail();
      enterPayee();
      const { provider } = await port.runtime(TEST_ACCOUNT);
      return { port, reads: vi.spyOn(provider, "capabilities") };
    }
    /** An amount is read as its apps, then as the chosen app's estimate. */
    const ONE_READ = 2;
    const held = () =>
      screen.getByRole("button", { name: "Hold to cash out" }).getAttribute("aria-disabled");
    const tick = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

    it("drops the estimate on the first move and holds nothing until the new one", async () => {
      const { port, reads } = await reviewing();
      expect(held()).toBe("false");
      fireEvent.pointerDown(slider(), { clientX: 0, button: 0 });
      fireEvent.pointerMove(window, { clientX: 50 });
      slideTo(39);
      expect(line().value).toBe("40");
      expect(held()).toBe("true");
      expect(payout()).toBe("You get ");
      // Back on the amount the old estimate was for, still held: no hold.
      slideTo(24);
      expect(line().value).toBe("25");
      expect(held()).toBe("true");
      slideTo(59);
      await tick(50);
      expect(reads).not.toHaveBeenCalled();
      const estimate = Promise.withResolvers<void>();
      const runtime = await port.runtime(TEST_ACCOUNT);
      const preview = runtime.client.preview.bind(runtime.client);
      vi.spyOn(runtime.client, "preview").mockImplementation(async (...args) => {
        await estimate.promise;
        return preview(...args);
      });
      fireEvent.pointerUp(window, { clientX: 50 });
      await waitFor(() => expect(reads).toHaveBeenCalledTimes(1), WAIT);
      await tick(50);
      expect(held()).toBe("true");
      await act(async () => estimate.resolve());
      await waitFor(() => expect(payout()).toBe("You get ≈ 59.40"), WAIT);
      expect(held()).toBe("false");
      expect(reads).toHaveBeenCalledTimes(ONE_READ);
      expect((reads.mock.calls[0]?.[0] as RampIntent).exact.money.atomic).toBe("60000000");
    });

    it("reads nothing while held however long, then once and at once on release", async () => {
      const { port, reads } = await reviewing();
      const balance = vi.spyOn(port, "spendable");
      // Longer than this test: only a release may skip it.
      port.debounceMs = 600_000;
      fireEvent.pointerDown(slider(), { clientX: 0, button: 0 });
      fireEvent.pointerMove(window, { clientX: 50 });
      for (const stop of [30, 45, 59]) {
        slideTo(stop);
        await tick(20);
      }
      expect(reads).not.toHaveBeenCalled();
      fireEvent.pointerUp(window, { clientX: 50 });
      await waitFor(() => expect(payout()).toBe("You get ≈ 59.40"), WAIT);
      expect(reads).toHaveBeenCalledTimes(ONE_READ);
      expect(balance).not.toHaveBeenCalled();
    });

    it("reads at once after a tap, as after a drag", async () => {
      const { port } = await reviewing();
      port.debounceMs = 600_000;
      vi.spyOn(slider(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 218, 44));
      fireEvent.pointerDown(slider(), { clientX: 108, button: 0 });
      fireEvent.pointerUp(window, { clientX: 108 });
      expect(line().value).toBe("50");
      await waitFor(() => expect(payout()).toBe("You get ≈ 49.50"), WAIT);
    });

    it("puts the typed text back when a drag turns out to scroll", async () => {
      await reviewing();
      fireEvent.change(line(), { target: { value: "25.00" } });
      fireEvent.pointerDown(slider(), { clientX: 0, button: 0 });
      fireEvent.pointerMove(window, { clientX: 50 });
      slideTo(39);
      expect(line().value).toBe("40");
      fireEvent.pointerCancel(window);
      expect(line().value).toBe("25.00");
    });

    it("drops a read under way when a drag starts", async () => {
      const { port, reads } = await reviewing();
      port.debounceMs = 30;
      fireEvent.change(line(), { target: { value: "30" } });
      fireEvent.pointerDown(slider(), { clientX: 0, button: 0 });
      fireEvent.pointerMove(window, { clientX: 50 });
      slideTo(59);
      await tick(80);
      expect(reads).not.toHaveBeenCalled();
      fireEvent.pointerUp(window, { clientX: 50 });
      await waitFor(() => expect(payout()).toBe("You get ≈ 59.40"), WAIT);
    });

    it("reads once after the last arrow key, as typing does", async () => {
      const { port, reads } = await reviewing();
      port.debounceMs = 60;
      for (const stop of [25, 26, 27]) {
        slideTo(stop);
        await tick(10);
      }
      expect(line().value).toBe("28");
      expect(held()).toBe("true");
      expect(reads).not.toHaveBeenCalled();
      await waitFor(() => expect(payout()).toBe("You get ≈ 27.72"), WAIT);
      expect(reads).toHaveBeenCalledTimes(ONE_READ);
    });

    it("runs from the least a cash-out holds to the balance, or to the cap if that is lower", async () => {
      const { port } = await reviewing();
      const ends = () => {
        slideTo(0);
        const least = line().value;
        slideTo(slider().max);
        return [least, line().value];
      };
      expect(ends()).toEqual(["1", "100"]);
      port.cap = "60500000";
      expect(ends()).toEqual(["1", "60.5"]);
    });

    it("keeps its ends under the finger, whatever the balance does", async () => {
      const { port } = await reviewing();
      const { max } = slider();
      fireEvent.pointerDown(slider(), { clientX: 0, button: 0 });
      fireEvent.pointerMove(window, { clientX: 50 });
      slideTo(39);
      port.cap = "60500000";
      slideTo(44);
      expect(slider().max).toBe(max);
      expect(line().value).toBe("45");
      fireEvent.pointerUp(window, { clientX: 50 });
      slideTo(slider().max);
      expect(line().value).toBe("60.5");
    });

    /** With 100 USDC, on a clock that moves only by `later`, one second after the balance was read. */
    async function onTheClock() {
      vi.useFakeTimers({
        toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
      });
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      const balance = vi.fn(async () => 100_000_000n);
      port.spendable = balance;
      const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      const mounted = mount(port);
      await later(1_000);
      await mounted;
      expect(balance).toHaveBeenCalledTimes(1);
      const drag = async (ms: number) => {
        fireEvent.pointerDown(slider(), { clientX: 0, button: 0 });
        fireEvent.pointerMove(window, { clientX: 50 });
        slideTo(slider().value === "39" ? 44 : 39);
        const reads = balance.mock.calls.length;
        await later(ms);
        expect(balance).toHaveBeenCalledTimes(reads);
        fireEvent.pointerUp(window, { clientX: 50 });
      };
      return { balance, later, drag };
    }

    it("stays through two short drags, at 12 and 24 seconds", async () => {
      const { later, drag } = await onTheClock();
      await later(11_000);
      await drag(100);
      await later(11_900);
      await drag(100);
      for (let second = 24; second < 45; second++) {
        await later(1_000);
        expect(screen.queryByRole("slider"), `after ${second + 1} s`).not.toBeNull();
      }
    });

    it("forgets an old balance it cannot read again offline", async () => {
      const { balance, drag } = await onTheClock();
      onlineManager.setOnline(false);
      await drag(TIMEOUTS.balanceRefresh * 2);
      expect(screen.queryByRole("slider")).toBeNull();
      expect(balance).toHaveBeenCalledTimes(1);
    });

    it("knows the balance through drags of any length, and reads it on a late release", async () => {
      const { balance, later, drag } = await onTheClock();
      // A short one leaves the refresh to come; the next is held past the balance's life.
      await later(6_000);
      await drag(100);
      expect(balance).toHaveBeenCalledTimes(1);
      await later(12_000);
      const answer = Promise.withResolvers<bigint>();
      balance.mockImplementation(() => answer.promise);
      await drag(TIMEOUTS.balanceRefresh * 2);
      expect(balance).toHaveBeenCalledTimes(2);
      // Its answer still to come: the slider stays, and an amount over the balance is refused.
      expect(slider()).toBeTruthy();
      fireEvent.change(line(), { target: { value: "150" } });
      expect(screen.getByText("Need 50 more")).toBeTruthy();
      await act(async () => answer.resolve(120_000_000n));
      expect(screen.getByText("Need 30 more")).toBeTruthy();
    });

    it("keeps the payout under the amount through a drag, where it was", async () => {
      await reviewing();
      const out = section().querySelector(".cash-line__out");
      vi.spyOn(out!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 44, 100, 44));
      fireEvent.pointerDown(slider(), { clientX: 0, button: 0 });
      fireEvent.pointerMove(window, { clientX: 50 });
      slideTo(39);
      expect(out!.closest(".cash-line--under")).toBeTruthy();
      fireEvent.pointerUp(window, { clientX: 50 });
      expect(out!.closest(".cash-line--under")).toBeNull();
    });

    it.each<[string, (port: TestOfframpPort) => void]>([
      ["the balance is under the app's least", (port) => (port.spendable = async () => 999_999n)],
      ["the balance is the app's least", (port) => (port.spendable = async () => 1_000_000n)],
      ["the balance is not known", (port) => (port.spendable = undefined)],
      [
        "the balance cannot be read",
        (port) => (port.spendable = () => Promise.reject(new Error())),
      ],
    ])("is not shown while %s", async (_, change) => {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      change(port);
      await mount(port);
      await tick(20);
      expect(screen.queryByRole("slider")).toBeNull();
    });
  });

  /** Revolut takes up to 30 USDC; Wise takes any amount here. */
  function revolutUpTo30(port: TestOfframpPort) {
    const evidence = port.maker.evidence.bind(port.maker);
    vi.spyOn(port.maker, "evidence").mockImplementation((intent, rail, wallet) => ({
      ...evidence(intent, rail, wallet),
      ...(rail === "revolut" ? { bounds: { minimum: "1000000", maximum: "30000000" } } : {}),
    }));
  }

  it("leaves the app to the user when the chosen one does not take the new amount", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    revolutUpTo30(port);
    await mount(port);
    await chooseRail("25", /Revolut/);
    const amount = screen.getByLabelText("USDC to cash out");
    fireEvent.change(amount, { target: { value: "50" } });
    await screen.findByText("Choose a payout app.", {}, WAIT);
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    expect(within(payoutApp()).queryByRole("img")).toBeNull();
    // Nor does a later amount pick one.
    fireEvent.change(amount, { target: { value: "60" } });
    await screen.findByText("Checking…", {}, WAIT);
    await screen.findByText("Choose a payout app.", {}, WAIT);
    expect(within(payoutApp()).queryByRole("img")).toBeNull();
    // A currency change still does.
    fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "EUR" } });
    await waitFor(() => within(payoutApp()).getByRole("img", { name: "Wise" }), WAIT);
  });

  it("picks another app when the one it preselected does not take the new amount", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    revolutUpTo30(port);
    rememberRampRail("offramp", "revolut");
    await mount(port);
    const amount = screen.getByLabelText("USDC to cash out");
    fireEvent.change(amount, { target: { value: "25" } });
    await waitFor(() => within(payoutApp()).getByRole("img", { name: "Revolut" }), WAIT);
    fireEvent.change(amount, { target: { value: "250" } });
    await waitFor(() => within(payoutApp()).getByRole("img", { name: "Wise" }), WAIT);
    await waitFor(() => expect(payout()).toBe("You get ≈ 247.50"), WAIT);
    expect(screen.queryByText("Choose a payout app.")).toBeNull();
  });

  it("keeps the app through an amount no app takes", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["revolut"] });
    revolutUpTo30(port);
    await mount(port);
    await chooseRail("25", /Revolut/);
    const amount = screen.getByLabelText("USDC to cash out");
    fireEvent.change(amount, { target: { value: "50" } });
    await waitFor(
      () => expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull(),
      WAIT,
    );
    fireEvent.change(amount, { target: { value: "20" } });
    await waitFor(() => expect(payout()).toBe("You get ≈ 19.80"), WAIT);
    within(payoutApp()).getByRole("img", { name: "Revolut" });
  });

  it("closes the review when its app needs setup on the new read", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail("25", /Revolut/);
    port.maker.ready.sellerSetup = "required";
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "50" } });
    await screen.findByRole("form", { name: "Set up Revolut with Peer" }, WAIT);
    await waitFor(() => expect(screen.queryByText("Getting estimate…")).toBeNull(), WAIT);
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
  });

  it("closes the review when its app needs setup and the amount is typed back", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail("25", /Revolut/);
    enterPayee();
    port.maker.ready.sellerSetup = "required";
    const amount = screen.getByLabelText("USDC to cash out");
    fireEvent.change(amount, { target: { value: "250" } });
    fireEvent.change(amount, { target: { value: "25" } });
    // The review is for this very amount again, until Peer asks for setup.
    screen.getByRole("region", { name: "Review cash-out" });
    await screen.findByRole("form", { name: "Set up Revolut with Peer" }, WAIT);
    await waitFor(
      () => expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull(),
      WAIT,
    );
    expect(screen.queryByRole("button", { name: "Hold to cash out" })).toBeNull();
  });

  it("closes the review when the balance drops below the amount being read", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    let spendable = 100_000_000n;
    port.spendable = async () => spendable;
    const runtime = await port.runtime(TEST_ACCOUNT);
    await mount(port);
    await chooseRail("25", /Revolut/);
    vi.spyOn(runtime.provider, "capabilities").mockReturnValue(new Promise<never>(() => {}));
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "50" } });
    screen.getByText("Getting estimate…");
    spendable = 30_000_000n;
    await act(() => vi.advanceTimersByTimeAsync(TIMEOUTS.balanceRefresh / 2));
    await screen.findByText("Need 20 more", {}, WAIT);
    expect(screen.queryByText("Getting estimate…")).toBeNull();
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
  });

  it("offers a new estimate when the changed currency's one fails", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    const runtime = await port.runtime(TEST_ACCOUNT);
    await mount(port);
    await chooseRail("25", /Revolut/);
    vi.spyOn(runtime.client, "preview").mockRejectedValueOnce(new Error("synthetic"));
    fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "EUR" } });
    fireEvent.click(await screen.findByRole("button", { name: "New estimate" }, WAIT));
    await waitFor(() => expect(payout()).toBe("You get ≈ 24.75"), WAIT);
  });

  it("drops the review when the app has no offer in the new currency", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    const evidence = port.maker.evidence.bind(port.maker);
    vi.spyOn(port.maker, "evidence").mockImplementation((intent, rail, wallet) => ({
      ...evidence(intent, rail, wallet),
      ...(rail === "revolut" && intent.fiat.currency === "EUR"
        ? { bounds: { minimum: "50000000", maximum: "60000000" } }
        : {}),
    }));
    await mount(port);
    await chooseRail("25", /Revolut/);
    fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "EUR" } });
    await screen.findByText("App unavailable. Pick another.", {}, WAIT);
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
  });

  it("asks Wise users for their Wisetag and registers it without the @", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    port.maker.ready.sellerSetup = "required";
    await mount(port, undefined, "GBP");
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "25" } });
    const apps = await openRampPicker("Payout app");
    fireEvent.click(await within(apps).findByRole("button", { name: "Wise" }, WAIT));
    const setup = within(await screen.findByRole("form", { name: "Set up Wise with Peer" }, WAIT));
    const field = setup.getByRole("textbox", { name: "Wisetag" });
    expect(document.getElementById(field.getAttribute("aria-describedby")!)?.textContent).toContain(
      "Turn on “Find me by Wisetag”",
    );
    // The disclosures open before anything is registered.
    fireEvent.click(screen.getByRole("button", { name: "Terms" }));
    expect(screen.getByRole("dialog", { name: "Terms" }).textContent).toMatch(
      /Your name is tied to this wallet.*Deposit to Peer escrow/,
    );
    // An email is no Wisetag: it cannot be registered.
    fireEvent.change(field, { target: { value: "alex@example.com" } });
    setup.getByText("Use your Wisetag");
    expect(setup.getByRole("button", { name: "Register with Peer" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.change(field, { target: { value: "@AlexS12" } });
    port.maker.ready.sellerSetup = "ready";
    fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
    expect(port.maker.registeredAccounts).toEqual(["AlexS12"]);
    expect(payout()).toBe("You get ≈ 24.75");
  });

  it("asks Chime users for their $ChimeSign", async () => {
    await mount(memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["chime"] }));
    await chooseRail("25", /Chime/);
    expect(screen.getByLabelText("Your own Chime account")).toHaveProperty(
      "placeholder",
      "$ChimeSign",
    );
    const hold = screen.getByRole("button", { name: "Hold to cash out" });
    fireEvent.change(screen.getByLabelText("Your own Chime account"), {
      target: { value: "me@example.com" },
    });
    screen.getByText("Invalid characters");
    expect(hold.getAttribute("aria-disabled")).toBe("true");
    enterPayee();
    expect(hold.getAttribute("aria-disabled")).toBe("false");
  });

  it("honors supported defaults and discards late discovery after changing currency", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    const runtime = await port.runtime(TEST_ACCOUNT);
    const late = Promise.withResolvers<never>();
    const capabilities = vi
      .spyOn(runtime.provider, "capabilities")
      .mockImplementationOnce(() => late.promise);
    await mount(port, undefined, "EUR");
    expect(screen.getByLabelText("Receive in")).toHaveProperty("value", "EUR");
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "25" } });
    await waitFor(() => expect(capabilities).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "USD" } });
    await act(async () => late.reject(new Error("obsolete")));
    // The USD read stands: Wise is preselected and estimated on its own.
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
  });

  it("offers only live-proven rails for Base USDC", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT, makerRails: ["wise"] });
    await mount(port);
    expect(screen.queryByLabelText("Cash out from")).toBeNull();
    // The disclosures open before an amount or an app is chosen.
    fireEvent.click(screen.getByRole("button", { name: "Terms" }));
    expect(screen.getByRole("dialog", { name: "Terms" }).textContent).toMatch(
      /Your name is tied to this wallet.*Deposit to Peer escrow/,
    );

    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "25" } });
    // The one live app is preselected and estimated, with nothing signed.
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
    const apps = await openRampPicker("Payout app");
    const group = within(apps).getByRole("group", { name: "Payout app" });
    expect(within(group).getAllByRole("button", { pressed: true })).toHaveLength(1);
    // The review behind has the estimate; a row is the app alone.
    expect(group.textContent).not.toContain("≈");
    expect(port.signed).toEqual([]);
  });

  it("reviews every fact, masks the payee and refuses a stale estimate", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail();
    const review = screen.getByRole("region", { name: "Review cash-out" });
    expect(payoutApp().getAttribute("aria-label")).toContain("Wise");
    expect(payout()).toBe("You get ≈ 24.75");
    expect(section().textContent).toMatch(/Valid until \d/);
    // One (i): the terms, and where the USDC goes with the escrow's address.
    expect(screen.getAllByRole("button", { name: "Terms" })).toHaveLength(1);
    const info = screen.getByRole("button", { name: "Terms" });
    // On the second line, after what it shows and before the account.
    expect(section().querySelector(".cash-meta")?.contains(info)).toBe(true);
    fireEvent.click(info);
    const terms = screen.getByRole("dialog", { name: "Terms" });
    expect(terms.textContent).toMatch(/^Holding deposits to Peer and accepts the terms\./);
    expect(terms.textContent).toMatch(/Your name is tied to this wallet/);
    expect(terms.textContent).toMatch(/Deposit to Peer escrow/);
    within(terms).getByRole("button", { name: "Copy escrow address" });
    const facts = within(terms).getByRole("list");
    expect(within(facts).getAllByRole("listitem")).toHaveLength(5);
    // No checkbox: holding confirms the account is the user's own and the terms.
    expect(screen.queryByRole("checkbox")).toBeNull();
    const hold = screen.getByRole("button", { name: "Hold to cash out" });
    expect(hold.getAttribute("aria-disabled")).toBe("true");
    // The hold still says what it accepts, and every fact, to a screen reader.
    const described = (hold.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(described).toMatch(/Holding deposits to Peer and accepts the terms\./);
    expect(described).toMatch(
      /Your own account only\..*Transfers, amounts and addresses are public\./,
    );
    expect(review.textContent).not.toMatch(/accepts the terms/);
    // Shortened on screen; the whole address is one tap away.
    expect(terms.innerHTML).toContain(port.escrow()!);

    enterPayee();
    expect(review.textContent).not.toContain(PAYEE);
    expect(hold.getAttribute("aria-disabled")).toBe("false");

    // The clock passes the estimate's expiry before the hold lands.
    port.maker.clock.t = Date.now() + 60_000;
    fireEvent.click(hold);
    await screen.findByText(/estimate expired/i, {}, WAIT);
    expect(screen.queryByRole("region", { name: "Cash-out order" })).toBeNull();
    expect(port.signed).toEqual([]);
    expect(port.maker.registeredAccounts).toEqual([]);
  });
});

describe("a refused estimate", () => {
  it("comes with one click on Try again after the rate moved", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    const { client } = await port.runtime(TEST_ACCOUNT);
    const estimate = client.preview.bind(client);
    // The rate moves between the read of the apps and the estimate.
    vi.spyOn(client, "preview").mockImplementationOnce((...args) => {
      port.maker.rate = { numerator: "9899", denominator: "10000" };
      return estimate(...args);
    });
    await mount(port, undefined, "EUR");
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "25" } });
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }, WAIT));
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a lapsed estimate", () => {
  /** On Wise's review, with estimates that last 20 seconds and Peer's clock running. */
  async function onReview() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    Object.defineProperty(port.maker.clock, "t", { get: () => Date.now() });
    const runtime = await port.runtime(TEST_ACCOUNT);
    const preview = vi.spyOn(runtime.client, "preview");
    fireEvent.pointerDown(document.body);
    await mount(port);
    await chooseRail();
    enterPayee();
    // By the second: what a timer changes is rendered before the next one.
    const pass = async (seconds: number) => {
      for (let i = 0; i < seconds; i++) await act(() => vi.advanceTimersByTimeAsync(1_000));
    };
    return { port, preview, pass };
  }

  it("is read again in place once, keeping the typed account, and never loops", async () => {
    const { port, preview, pass } = await onReview();
    const account = () =>
      within(screen.getByRole("region", { name: "Review cash-out" })).getByLabelText(
        /Your own .* account/,
      );
    const input = account();
    const { calls } = preview.mock;
    const shown = calls.length;
    // Peer goes quiet: each new estimate fails, some seconds after it was asked for.
    const estimate = preview.getMockImplementation()!;
    preview.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      throw new Error("capability_unavailable");
    });
    // The lapse renews on its own; without an estimate it then waits for a click.
    await pass(60);
    expect(calls).toHaveLength(shown + 1);
    screen.getByText("Expired");
    // Its offer lapsed with it: the logo is the estimate's.
    within(payoutApp()).getByRole("img", { name: "Wise" });
    // The same review, the same input and its text: nothing was unmounted.
    expect(account()).toBe(input);
    expect(input).toHaveProperty("value", PAYEE);
    preview.mockImplementation(estimate);
    fireEvent.click(screen.getByRole("button", { name: "New estimate" }));
    await screen.findByText(/^Valid until/, {}, WAIT);
    expect(calls).toHaveLength(shown + 2);
    expect(account()).toBe(input);
    expect(port.signed).toEqual([]);
  });

  it("is left alone once nobody has touched the page for three minutes", async () => {
    const { preview, pass } = await onReview();
    const { calls } = preview.mock;
    await pass(150);
    // While someone is there, each lapse brings a new estimate.
    expect(calls.length).toBeGreaterThan(4);
    await pass(60);
    const asked = calls.length;
    await pass(120);
    expect(calls).toHaveLength(asked);
    screen.getByText("Expired");
    screen.getByRole("button", { name: "New estimate" });
  });
});

describe("payment app setup", () => {
  async function chooseSetupRail(port: ReturnType<typeof memoryOfframpPort>) {
    await mount(port);
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "25" } });
    await openRampPicker("Payout app");
    const revolut = await screen.findByRole("button", { name: "Revolut" }, WAIT);
    const apps = screen.getByRole("dialog", { name: "Payout app" });
    expect(within(apps).getByRole("button", { name: "Wise" })).toBeTruthy();
    expect(within(apps).queryByRole("form")).toBeNull();
    fireEvent.click(revolut);
    expect(screen.queryByRole("button", { name: "Get estimate" })).toBeNull();
    return within(screen.getByRole("form", { name: "Set up Revolut with Peer" }));
  }
  /** The setup action once Peer's recheck settled (it is inert while checking). */
  async function readyAction(role: "button" | "link", name: string) {
    let action!: HTMLElement;
    await waitFor(() => {
      action = screen.getByRole(role, { name });
      expect(action.getAttribute("aria-disabled")).toBe("false");
    }, WAIT);
    return action;
  }
  /** The user opens the Peer app, then returns to this tab. */
  async function returnFromPeerApp() {
    const link = await readyAction("link", "Open Peer app");
    expect(link.getAttribute("href")).toBe("https://app.peer.xyz");
    fireEvent.click(link);
    fireEvent(document, new Event("visibilitychange"));
  }

  it("registers without an ownership checkbox, then finishes in the Peer app and estimates on return", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    port.maker.refuseRegistration = true;
    const setup = await chooseSetupRail(port);
    const tag = setup.getByRole("textbox", { name: "Revolut tag" });
    const submit = setup.getByRole("button", { name: "Register with Peer" });
    expect(submit).toHaveProperty("disabled", true);
    expect(setup.queryByRole("checkbox")).toBeNull();
    fireEvent.change(tag, { target: { value: PAYEE } });
    expect(submit).toHaveProperty("disabled", false);
    expect(port.maker.registeredAccounts).toEqual([]);

    // Peer refuses until its app finishes setup: one primary, never a "check again".
    fireEvent.click(submit);
    await screen.findByRole("link", { name: "Open Peer app" }, WAIT);
    expect(screen.queryByRole("form", { name: "Set up Revolut with Peer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(port.maker.registeredAccounts).toEqual([]);

    // Back from the Peer app: the registration is retried on its own.
    port.maker.refuseRegistration = false;
    await returnFromPeerApp();
    await waitFor(() => expect(port.maker.registeredAccounts).toEqual([PAYEE]), WAIT);
    await screen.findByText(/Finish Revolut setup in Peer/, {}, WAIT);
    expect(screen.queryByRole("button", { name: "Get estimate" })).toBeNull();

    // Peer now reads ready: the estimate follows without another click.
    port.maker.ready.sellerSetup = "ready";
    await returnFromPeerApp();
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
    expect(port.maker.registeredAccounts).toEqual([PAYEE]);
    expect(port.signed).toEqual([]);
  });

  it("replaces the registered account from the review", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    const { maker } = port;
    maker.ready.sellerSetup = "required";
    const setup = await chooseSetupRail(port);
    const register = maker.registerOwnPayee.bind(maker);
    maker.registerOwnPayee = async (...args) => {
      const hash = await register(...args);
      maker.ready.sellerSetup = "ready";
      return hash;
    };
    Object.assign(maker, { forgetPayee: () => (maker.ready.sellerSetup = "required") });
    const enter = (account: string) => {
      const form = within(screen.getByRole("form", { name: "Set up Revolut with Peer" }));
      fireEvent.change(form.getByRole("textbox"), { target: { value: account } });
      fireEvent.click(form.getByRole("button", { name: "Register with Peer" }));
    };
    setup.getByRole("textbox", { name: "Revolut tag" });
    enter("wrong-account-11");
    await screen.findByText("wr••••11", {}, WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Use a different account" }));
    // No review, no hold: the wrong account is gone until another is registered.
    expect(screen.queryByRole("button", { name: "Hold to cash out" })).toBeNull();
    await screen.findByRole("form", { name: "Set up Revolut with Peer" }, WAIT);
    enter(PAYEE);
    await screen.findByText("sy••••42", {}, WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Hold to cash out" }));
    await approveInWallet(port, 2);
    expect(maker.registeredAccounts).toEqual(["wrong-account-11", PAYEE]);
  });

  it("shows the payout before registering, with nothing to hold", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    port.maker.credential = "missing";
    const runtime = await port.runtime(TEST_ACCOUNT);
    const estimated = vi.spyOn(runtime.client, "preview");
    const setup = await chooseSetupRail(port);
    expect(payout()).toBe("You get ≈ 24.75");
    fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "EUR" } });
    // The old currency's figure goes at once.
    expect(payout()).toBe("You get ");
    await waitFor(() => expect(payout()).toBe("You get ≈ 24.75"), WAIT);
    fireEvent.change(setup.getByRole("textbox", { name: "Revolut tag" }), {
      target: { value: PAYEE },
    });
    // A figure, not an estimate: no floor, no expiry, no hold, and none was asked for.
    expect(section().textContent).not.toMatch(/Minimum|Valid until|Expired/);
    expect(screen.queryByRole("button", { name: "Hold to cash out" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    expect(estimated).not.toHaveBeenCalled();
    port.maker.ready.sellerSetup = "ready";
    fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
    expect(payout()).toBe("You get ≈ 24.75");
    expect(estimated).toHaveBeenCalledOnce();
  });

  it("shows no payout at setup when Peer's rate is refused", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    // What the live read does with a feed that is old, or moved too far (liveReads.test.ts).
    vi.spyOn(port.maker, "evidence").mockImplementation(() => {
      throw new Error("capability_unavailable");
    });
    const setup = await chooseSetupRail(port);
    setup.getByRole("button", { name: "Register with Peer" });
    expect(payout()).toBeUndefined();
  });

  it("asks Peer nothing more while setup or connect stays open, and keeps the payout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    port.maker.credential = "missing";
    port.maker.connectableRails = ["revolut"];
    const runtime = await port.runtime(TEST_ACCOUNT);
    const reads = vi.spyOn(runtime.provider, "capabilities");
    /** Ten minutes on the step, touching the page all along. */
    const staysOpen = async () => {
      await waitFor(() => expect(payout()).toBe("You get ≈ 24.75"), WAIT);
      const before = reads.mock.calls.length;
      for (let minute = 0; minute < 10; minute++) {
        fireEvent.pointerDown(document.body);
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(payout()).toBe("You get ≈ 24.75");
      }
      expect(reads.mock.calls.length).toBe(before);
    };
    const setup = await chooseSetupRail(port);
    fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "EUR" } });
    await staysOpen();
    port.maker.clock.t = Date.now();
    fireEvent.change(setup.getByRole("textbox", { name: "Revolut tag" }), {
      target: { value: PAYEE },
    });
    fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
    await readyAction("button", "Connect Revolut");
    await staysOpen();
  });

  function onlyRevolutNeedsSetup({ maker }: TestOfframpPort) {
    const { ready } = maker;
    vi.spyOn(maker, "readiness").mockImplementation(async (...args: unknown[]) => ({
      ...ready,
      sellerSetup: args[1] === "revolut" ? "required" : "ready",
    }));
  }

  it("drops the setup step when a new amount cannot be read, whatever the picker was reading", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    onlyRevolutNeedsSetup(port);
    const { provider } = await port.runtime(TEST_ACCOUNT);
    const setup = await chooseSetupRail(port);
    const tag = setup.getByRole("textbox", { name: "Revolut tag" });
    // Expired offers: the open picker reads them again, with the step left as it is.
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    port.maker.clock.t = Date.now();
    const reads = vi.spyOn(provider, "capabilities").mockRejectedValue(new Error("offline"));
    await openRampPicker("Payout app");
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(1), WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(tag.isConnected).toBe(true);
    // That read was for the old amount. The next one speaks for itself.
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "24" } });
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2), WAIT);
    await waitFor(() => expect(tag.isConnected).toBe(false), WAIT);
    expect(payout()).toBeUndefined();
  });

  it("lists a ready app again once its offer expired behind another app's setup", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    onlyRevolutNeedsSetup(port);
    const { provider } = await port.runtime(TEST_ACCOUNT);
    const reads = vi.spyOn(provider, "capabilities");
    const setup = await chooseSetupRail(port);
    const tag = setup.getByRole("textbox", { name: "Revolut tag" });
    fireEvent.change(tag, { target: { value: PAYEE } });
    const before = reads.mock.calls.length;
    const open = async () => within(await openRampPicker("Payout app"));
    const close = () => fireEvent.click(screen.getByRole("button", { name: "Close" }));
    const expire = async () => {
      await act(() => vi.advanceTimersByTimeAsync(21_000));
      port.maker.clock.t = Date.now();
    };
    /** The step and all that was typed in it. */
    const untouched = () => {
      expect(tag.isConnected).toBe(true);
      expect(tag).toHaveProperty("value", PAYEE);
      expect(screen.getByLabelText("USDC to cash out")).toHaveProperty("value", "25");
      expect(payoutApp().getAttribute("aria-label")).toContain("Revolut");
      expect(payout()).toBe("You get ≈ 24.75");
    };

    // Good offers: opening asks Peer nothing.
    (await open()).getByRole("button", { name: "Wise" });
    close();
    await expire();
    expect(reads.mock.calls.length).toBe(before);

    // Expired ones: one read, with the sheet and the step left as they are.
    const apps = await open();
    apps.getByRole("button", { name: "Revolut" });
    untouched();
    await apps.findByRole("button", { name: "Wise" }, WAIT);
    untouched();
    expect(reads.mock.calls.length).toBe(before + 1);
    close();

    // A read that fails takes nothing away.
    await expire();
    reads.mockRejectedValueOnce(new Error("offline"));
    await open();
    await waitFor(() => expect(reads.mock.calls.length).toBe(before + 2), WAIT);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    untouched();
    expect(reads.mock.calls.length).toBe(before + 2);
  });

  it.each(["reconnecting the wallet", "a switch to another wallet and back"])(
    "cashes out again to the same app after %s",
    async (change) => {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      const other = "0x2222222222222222222222222222222222222222";
      const mine = port.runtime.bind(port);
      const theirs = memoryOfframpPort({ account: other });
      port.runtime = (account) =>
        account.toLowerCase() === other ? theirs.runtime(account) : mine(account);
      port.maker.ready.sellerSetup = "required";
      const { config } = await mount(port);
      const amount = (value: string) =>
        fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value } });
      amount("25");
      await openRampPicker("Payout app");
      fireEvent.click(await screen.findByRole("button", { name: "Revolut" }, WAIT));
      const setup = within(screen.getByRole("form", { name: "Set up Revolut with Peer" }));
      fireEvent.change(setup.getByRole("textbox"), { target: { value: PAYEE } });
      port.maker.ready.sellerSetup = "ready";
      fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
      const hold = () =>
        waitFor(() => {
          const button = screen.getByRole("button", { name: "Hold to cash out" });
          expect(button.getAttribute("aria-disabled")).toBe("false");
          fireEvent.click(button);
        }, WAIT);
      await hold();
      await approveInWallet(port, 2);
      await screen.findByText("Finding a buyer", {}, WAIT);
      Object.assign(port.maker.facts, { remaining: "0", unmatched: "0", filled: "25000000" });
      await check();
      await screen.findByRole("button", { name: "New cash-out" }, WAIT);
      Object.assign(port.maker.facts, { filled: "0" });

      const [connector] = config.connectors;
      if (change !== "reconnecting the wallet") {
        await act(() => connect(config, { connector: mock({ accounts: [other] }) }));
        await waitFor(() => expect(getAccount(config).address).toBe(other), WAIT);
        await act(() => disconnect(config));
      }
      await act(() => disconnect(config, { connector }));
      await waitFor(() => expect(getAccount(config).address).toBeUndefined(), WAIT);
      await act(() => connect(config, { connector }));
      amount("24");
      await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
      // The screen forgot the account with the wallet: it is typed again.
      enterPayee();
      await hold();
      await approveInWallet(port, 3);
      await screen.findByText("Finding a buyer", {}, WAIT);
      expect(port.signed[2].action).toBe("create_deposit");
      expect(theirs.signed).toEqual([]);
    },
  );

  it("cashes out again to the same app in one session, without registering it twice", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    const setup = await chooseSetupRail(port);
    fireEvent.change(setup.getByRole("textbox", { name: "Revolut tag" }), {
      target: { value: PAYEE },
    });
    port.maker.ready.sellerSetup = "ready";
    fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
    const hold = async () => {
      await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
      await waitFor(() => {
        const button = screen.getByRole("button", { name: "Hold to cash out" });
        expect(button.getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(button);
      }, WAIT);
    };
    await hold();
    await approveInWallet(port, 2);
    await screen.findByText("Finding a buyer", {}, WAIT);
    Object.assign(port.maker.facts, { remaining: "0", unmatched: "0", filled: "25000000" });
    await check();
    fireEvent.click(await screen.findByRole("button", { name: "New cash-out" }, WAIT));

    // USDC is allowed already: the second hold asks for its deposit alone.
    Object.assign(port.maker.facts, { filled: "0" });
    await hold();
    await approveInWallet(port, 3);
    await screen.findByText("Finding a buyer", {}, WAIT);
    expect(port.signed.map(({ action }) => action)).toEqual([
      "approve_usdc",
      "create_deposit",
      "create_deposit",
    ]);
    expect(port.maker.registeredAccounts).toEqual([PAYEE]);
  });

  describe("once a registered account is under review", () => {
    /** Registers Revolut and reaches its review. The next read of Peer waits for `land`. */
    async function registered(port: TestOfframpPort) {
      port.maker.ready.sellerSetup = "required";
      port.maker.connectableRails = ["revolut"];
      const setup = await chooseSetupRail(port);
      fireEvent.change(setup.getByRole("textbox", { name: "Revolut tag" }), {
        target: { value: PAYEE },
      });
      port.maker.ready.sellerSetup = "ready";
      fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
      await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
      const { provider } = await port.runtime(TEST_ACCOUNT);
      const read = provider.capabilities.bind(provider);
      const landed = Promise.withResolvers<void>();
      const reads = vi.spyOn(provider, "capabilities").mockImplementationOnce(async (...args) => {
        await landed.promise;
        return read(...args);
      });
      return { reads, land: () => act(async () => landed.resolve()) };
    }
    function reviewAlone() {
      screen.getByRole("region", { name: "Review cash-out" });
      expect(section().textContent).not.toMatch(/Checking Peer|Registered\./);
      expect(screen.queryByRole("heading", { name: "Connect Revolut to Peer" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Connect Revolut" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Open Peer app" })).toBeNull();
      // The review's own, and no second one.
      screen.getByRole("button", { name: "Use a different account" });
      expect(screen.queryByRole("form", { name: "Set up Revolut with Peer" })).toBeNull();
    }

    it("shows no connect step while a new amount is read", async () => {
      const { reads, land } = await registered(memoryOfframpPort({ account: TEST_ACCOUNT }));
      fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "50" } });
      reviewAlone();
      await waitFor(() => expect(reads).toHaveBeenCalledOnce(), WAIT);
      reviewAlone();
      await land();
      await waitFor(() => expect(payout()).toBe("You get ≈ 49.50"), WAIT);
      reviewAlone();
    });

    it("shows no connect step while its estimate renews", async () => {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      port.maker.ttlMs = 1_500;
      fireEvent.pointerDown(document.body);
      const { reads, land } = await registered(port);
      // Nothing is touched: the estimate lapses and is read again on its own.
      await waitFor(() => expect(reads).toHaveBeenCalledOnce(), WAIT);
      reviewAlone();
      port.maker.ttlMs = 20_000;
      await land();
      await screen.findByText(/^Valid until/, {}, WAIT);
      reviewAlone();
    });

    it("opens the connect step in its place when Peer asks for it again", async () => {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      const { land } = await registered(port);
      port.maker.ready.sellerSetup = "required";
      fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "50" } });
      // The registration form never joins the review, not even for one render.
      const added: Node[] = [];
      const watch = new MutationObserver((records) =>
        added.push(...records.flatMap((record) => [...record.addedNodes])),
      );
      watch.observe(section(), { childList: true, subtree: true });
      await land();
      await readyAction("button", "Connect Revolut");
      watch.disconnect();
      const drawn = (selector: string) =>
        added.some((node) => node instanceof Element && node.matches(selector));
      expect(drawn(".ramp-account-setup")).toBe(true);
      expect(drawn("form.ramp-account-setup")).toBe(false);
      expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();
    });
  });

  it("goes straight to the estimate when registration alone readies the rail", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    const setup = await chooseSetupRail(port);
    fireEvent.change(setup.getByRole("textbox", { name: "Revolut tag" }), {
      target: { value: PAYEE },
    });
    const registering = port.maker;
    const original = registering.registerOwnPayee.bind(registering);
    registering.registerOwnPayee = async (rail, account) => {
      const hash = await original(rail, account);
      registering.ready.sellerSetup = "ready";
      return hash;
    };
    fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
    expect(screen.queryByText(/registered with Peer/)).toBeNull();
    // The account registered, masked: no field asks for it again.
    expect(screen.getByText("Payout account").nextElementSibling?.textContent).toBe("sy••••42");
  });

  it("connects Seller Autopilot from the widget, rechecks however the popup ends", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    port.maker.connectableRails = ["revolut"];
    port.maker.connectOutcome = "closed";
    const setup = await chooseSetupRail(port);
    fireEvent.change(setup.getByRole("textbox", { name: "Revolut tag" }), {
      target: { value: PAYEE },
    });
    const register = setup.getByRole("button", { name: "Register with Peer" });
    register.focus();
    fireEvent.click(register);
    const connect = await readyAction("button", "Connect Revolut");
    screen.getByRole("button", { name: "Terms" });
    // The button says the step; its heading is read out, and takes the focus.
    const heading = screen.getByRole("heading", { name: "Connect Revolut to Peer" });
    expect(heading.className).toBe("sr-only");
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // Registering read Peer again: the figure is back once that lands.
    await waitFor(() => expect(payout()).toBe("You get ≈ 24.75"), WAIT);
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();

    fireEvent.click(connect);
    const alert = await screen.findByRole("alert", {}, WAIT);
    expect(alert.textContent).toBe("Not connected yet. Connect again to finish.");
    expect(port.maker.connects).toEqual(["revolut"]);

    port.maker.connectOutcome = "connected";
    fireEvent.click(await readyAction("button", "Connect Revolut"));
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
    expect(port.maker.connects).toEqual(["revolut", "revolut"]);
    expect(port.signed).toEqual([]);
  });

  it("rechecks on any return to the tab, and a wrong account can be replaced", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    const setup = await chooseSetupRail(port);
    fireEvent.change(setup.getByRole("textbox", { name: "Revolut tag" }), {
      target: { value: "wrongtag" },
    });
    fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
    await readyAction("link", "Open Peer app");

    // A typo: back to the form, the registration is replaced, not stuck.
    fireEvent.click(screen.getByRole("button", { name: "Use a different account" }));
    const again = within(
      await screen.findByRole("form", { name: "Set up Revolut with Peer" }, WAIT),
    );
    fireEvent.change(again.getByRole("textbox", { name: "Revolut tag" }), {
      target: { value: PAYEE },
    });
    fireEvent.click(again.getByRole("button", { name: "Register with Peer" }));
    await readyAction("link", "Open Peer app");
    expect(port.maker.registeredAccounts).toEqual(["wrongtag", PAYEE]);

    // Finished in the Peer app on another device: coming back is enough.
    port.maker.ready.sellerSetup = "ready";
    fireEvent(document, new Event("visibilitychange"));
    await screen.findByRole("region", { name: "Review cash-out" }, WAIT);
  });

  it("words a connect page that cannot open, and keeps Connect as the way forward", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.ready.sellerSetup = "required";
    port.maker.connectableRails = ["revolut"];
    // The SDK validates its input synchronously, before any popup.
    port.maker.connectSeller = () => {
      throw Object.assign(new Error("X username must match"), { code: "invalid_input" });
    };
    const setup = await chooseSetupRail(port);
    fireEvent.change(setup.getByRole("textbox", { name: "Revolut tag" }), {
      target: { value: PAYEE },
    });
    fireEvent.click(setup.getByRole("button", { name: "Register with Peer" }));
    fireEvent.click(await readyAction("button", "Connect Revolut"));
    const alert = await screen.findByRole("alert", {}, WAIT);
    expect(alert.textContent).toBe("Not connected yet. Connect again to finish.");
    expect(await readyAction("button", "Connect Revolut")).toBeTruthy();
  });
});

describe("canary cap", () => {
  it("refuses an over-cap amount before any rail read or review", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.cap = "5000000";
    await mount(port);
    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "25" } });
    expect(screen.getByRole("status").textContent).toMatch(/Limit: 5(\.0+)? USDC/);
    expect(screen.queryByRole("button", { name: /Wise/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Review cash-out" })).toBeNull();

    fireEvent.change(screen.getByLabelText("USDC to cash out"), { target: { value: "5" } });
    await openRampPicker("Payout app");
    await screen.findByRole("button", { name: /Wise/ }, WAIT);
  });
});

describe("deposit receipt guard", () => {
  async function review() {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.hasAllowance = true;
    const runtime = await port.runtime(TEST_ACCOUNT);
    const original = port.wallet.send;
    const send = vi.spyOn(port.wallet, "send");
    const release = vi.spyOn(runtime.provider, "recordWalletRejection");
    await mount(port);
    await chooseRail();
    return { port, runtime, send, release, original };
  }

  it.each(["normal", "release", "approval"])(
    "retries only on request after quota failure (%s)",
    async (scenario) => {
      const fails = scenario === "release";
      const approval = scenario === "approval";
      const { port, send, release, original } = await review();
      port.maker.hasAllowance = !approval;
      const remove = port.storage.removeItem.bind(port.storage);
      const removal = vi.spyOn(port.storage, "removeItem").mockImplementation((key) => {
        if (fails && port.storage.getItem(key)) throw new Error("storage unavailable");
        remove(key);
      });
      const write = Storage.prototype.setItem;
      let refused!: { id: string; rampRef: string };
      const quota = vi.spyOn(Storage.prototype, "setItem");
      quota.mockImplementation(function (this: Storage, key, value) {
        if (key.startsWith(STORAGE_KEYS.localOfframpsPrefix)) {
          [refused] = JSON.parse(value);
          throw new DOMException("full", "QuotaExceededError");
        }
        write.call(this, key, value);
      });
      try {
        await confirmReview();
        await screen.findByText(fails ? "Peer error. Check status." : DEPOSIT_NOT_SENT, {}, WAIT);
        expect(send.mock.calls.map(([plan]) => plan.action)).toEqual(
          approval ? ["approve_usdc"] : [],
        );
        expect(port.maker.deposits).toBe(0);
        expect(port.storage.values.size).toBe(fails ? 1 : 0);
        expect(release).toHaveBeenCalledOnce();
        expect(listLocalOfframps(TEST_ACCOUNT)).toEqual([]);
        expect(screen.queryByLabelText(/^Transaction hash/)).toBeNull();
      } finally {
        removal.mockRestore();
        quota.mockRestore();
      }
      let atEntry: ReturnType<typeof listLocalOfframps> = [];
      send.mockImplementationOnce(async (plan) => {
        atEntry = listLocalOfframps(TEST_ACCOUNT);
        return original(plan);
      });
      fireEvent.click(screen.getByRole("button", { name: "Approve in wallet" }));
      await screen.findByText("Finding a buyer", {}, WAIT);
      expect(release).toHaveBeenCalledTimes(fails ? 2 : 1);
      expect(send).toHaveBeenCalledTimes(approval ? 2 : 1);
      expect(port.maker.deposits).toBe(1);
      expect(atEntry[0]).toMatchObject({
        id: refused.id,
        rampRef: refused.rampRef,
        stage: "deposit",
        pendingAction: "create_deposit",
      });
    },
  );

  it("releases a paused deposit without restoring its order after a tab reset", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.hasAllowance = true;
    const runtime = await port.runtime(TEST_ACCOUNT);
    const paused = Promise.withResolvers<void>();
    const persist = vi.fn(() => paused.promise);
    Object.assign(runtime, { persist });
    const send = vi.spyOn(port.wallet, "send");
    const release = vi.spyOn(runtime.provider, "recordWalletRejection");
    let show!: (active: boolean) => void;
    function Panel() {
      const [active, setActive] = useState(true);
      show = setActive;
      return (
        <OfframpPortContext value={port}>
          <PaymentAppSend active={active} />
        </OfframpPortContext>
      );
    }
    await renderTrade(<Panel />, { connected: true });
    await chooseRail();
    await confirmReview();
    await waitFor(() => expect(persist).toHaveBeenCalledOnce(), WAIT);
    await act(async () => show(false));
    await act(async () => show(true));
    await act(async () => paused.resolve());
    expect(send).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(port.storage.values.size).toBe(0);
    expect(listLocalOfframps(TEST_ACCOUNT)).toEqual([]);
    expect(screen.queryByRole("region", { name: "Cash-out order" })).toBeNull();
    expect(screen.queryByText(DEPOSIT_NOT_SENT)).toBeNull();
    expect(line()).toBeTruthy();
  });

  it("reopens the editor when interrupted during preparation before wallet handoff", async () => {
    const { port, runtime, send } = await review();
    const persist = vi.fn(() => new Promise<never>(() => {}));
    Object.assign(runtime, { persist });
    await confirmReview();
    await waitFor(() => expect(persist).toHaveBeenCalledOnce(), WAIT);
    port.reload();
    const { container } = await mount(port);
    await act(async () => {});
    expect(send).not.toHaveBeenCalled();
    expect(listLocalOfframps(TEST_ACCOUNT)).toEqual([]);
    expect(within(container).getByLabelText("USDC to cash out")).toBeTruthy();
  });

  it.each(["id", "rampRef", "pendingAction", "status", "amount", "currency", "rail", "unreadable"])(
    "blocks a bad read-back (%s) without removing the row",
    async (field) => {
      const { send, release } = await review();
      const read = Storage.prototype.getItem;
      const mismatch = vi.spyOn(Storage.prototype, "getItem");
      mismatch.mockImplementation(function (this: Storage, key) {
        const value = read.call(this, key);
        if (!key.startsWith(STORAGE_KEYS.localOfframpsPrefix) || !value) return value;
        if (field === "unreadable") throw new Error("offline");
        const [row] = JSON.parse(value);
        if (field === "amount") row.data.amount = "11000000";
        else if (field === "currency") row.data.currency = "EUR";
        else if (field === "rail") row.data.rail = "revolut";
        else delete row[field];
        return JSON.stringify([row]);
      });
      try {
        await confirmReview();
        await screen.findByText(DEPOSIT_NOT_SENT, {}, WAIT);
        expect(send).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledOnce();
      } finally {
        mismatch.mockRestore();
      }
      expect(listLocalOfframps(TEST_ACCOUNT)[0].pendingAction).toBe("create_deposit");
    },
  );
});

describe("wallet approvals and order progress", () => {
  it.each(["known", "lost"])(
    "keeps a %s approval in the same mounted panel without resending on return",
    async (reply) => {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      port.autoConfirm = false;
      if (reply === "lost") port.walletAnswer = "lost";
      let show!: (active: boolean) => void;
      function Panel() {
        const [active, setActive] = useState(true);
        show = setActive;
        return (
          <OfframpPortContext value={port}>
            <PaymentAppSend active={active} />
          </OfframpPortContext>
        );
      }
      await renderTrade(<Panel />, { connected: true });
      await chooseRail();
      await confirmReview();
      await screen.findByText(
        reply === "lost" ? "Approval unconfirmed" : "Hash saved. Check status.",
        {},
        WAIT,
      );
      await act(async () => show(false));
      port.maker.confirm(port.lastHash!, "approve_usdc");
      await act(async () => show(true));
      if (reply === "lost") {
        expect(screen.queryByLabelText(/^Transaction hash/)).toBeNull();
        expect(screen.queryByLabelText("USDC to cash out")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Resume approval" }));
        const form = within(screen.getByRole("form", { name: "Attach transaction" }));
        fireEvent.change(form.getByLabelText(/^Transaction hash/), {
          target: { value: port.lastHash },
        });
        fireEvent.click(form.getByRole("button", { name: "Attach and check" }));
      } else fireEvent.click(screen.getByRole("button", { name: "Check status" }));
      await screen.findByRole("button", { name: "Deposit in wallet" }, WAIT);
      expect(port.signed).toHaveLength(1);
      expect(port.maker.depositPlans).toBe(0);
    },
  );
  it("keeps a pending pasted approval read-only through rechecks and drops private context on reload", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.walletAnswer = "lost";
    port.autoConfirm = false;
    await mount(port);
    await chooseRail();
    await confirmReview();
    const form = within(await screen.findByRole("form", { name: "Attach transaction" }, WAIT));
    fireEvent.change(form.getByLabelText(/^Transaction hash/), {
      target: { value: port.lastHash },
    });
    fireEvent.click(form.getByRole("button", { name: "Attach and check" }));
    await screen.findByText("Hash saved. Check status.", {}, WAIT);
    expect(screen.queryByRole("form", { name: "Attach transaction" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check status" }));
    await waitFor(
      () =>
        expect(
          screen.getByRole<HTMLButtonElement>("button", { name: "Check status" }).disabled,
        ).toBe(false),
      WAIT,
    );
    expect(listLocalOfframps(TEST_ACCOUNT)).toEqual([]);
    expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage })).not.toContain(
      port.lastHash,
    );
    expect(port.storage.values.size).toBe(0);
    cleanup();
    port.reload();
    await mount(port);
    await screen.findByLabelText("USDC to cash out", {}, WAIT);
    expect(port.signed).toHaveLength(1);
    expect(port.maker.depositPlans).toBe(0);
  });
  it("never asks for another approval if allowance disappeared before manual continuation", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.walletAnswer = "lost";
    await mount(port);
    await chooseRail();
    await confirmReview();
    const form = within(await screen.findByRole("form", { name: "Attach transaction" }, WAIT));
    fireEvent.change(form.getByLabelText(/^Transaction hash/), {
      target: { value: port.lastHash },
    });
    fireEvent.click(form.getByRole("button", { name: "Attach and check" }));
    const button = await screen.findByRole("button", { name: "Deposit in wallet" }, WAIT);
    port.maker.hasAllowance = false;
    port.walletAnswer = "approve";
    fireEvent.click(button);
    await screen.findByText("Not deposited", {}, WAIT);
    expect(port.signed).toHaveLength(1);
    expect(port.maker.depositPlans).toBe(0);
  });
  it.each(["saved", "lost", "immediate"])(
    "requires review after recovery of a %s smart wallet approval",
    async (mode) => {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      port.walletAnswer = mode === "lost" ? "lost" : "approve";
      const original = port.maker.reconcile.bind(port.maker);
      const io: PeerMakerIO = port.maker;
      io.prepareApproval = async () => approvalFixture(TEST_ACCOUNT, "0xab").plan;
      let available = mode !== "saved";
      io.reconcile = async (...args) => {
        if (args[1] !== "approve_usdc") return original(args[0]);
        if (!available) return { state: "pending" };
        return approvalFixture(TEST_ACCOUNT, port.lastHash!, port.now()).reads.reconcile(...args);
      };
      await mount(port);
      await chooseRail();
      await confirmReview();
      if (mode !== "immediate") await screen.findByText("Approval unconfirmed", {}, WAIT);
      port.walletAnswer = "approve";
      available = true;
      if (mode === "saved") {
        expect(screen.queryByRole("form", { name: "Attach transaction" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Check status" }));
      } else if (mode === "lost") {
        const form = within(screen.getByRole("form", { name: "Attach transaction" }));
        const attach = (value: string) => {
          fireEvent.change(form.getByLabelText(/^Transaction hash/), { target: { value } });
          fireEvent.click(form.getByRole("button", { name: "Attach and check" }));
        };
        attach("0xdead");
        await screen.findByText("Paste the full 0x hash", {}, WAIT);
        attach(port.lastHash!);
      }
      const button = await screen.findByRole("button", { name: "Deposit in wallet" }, WAIT);
      expect(port.signed).toHaveLength(1);
      expect(port.maker.depositPlans).toBe(0);
      fireEvent.click(button);
      fireEvent.click(button);
      await screen.findByText("Finding a buyer", {}, WAIT);
      expect(port.signed.map((s) => s.action)).toEqual(["approve_usdc", "create_deposit"]);
      expect(port.maker.depositPlans).toBe(1);
    },
  );
  it("ends an order Peer refuses before its deposit, with no word of one", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    vi.spyOn(port.maker, "prepareDeposit").mockRejectedValue(new Error("provider_declined"));
    await mount(port);
    await chooseRail();
    await confirmReview();
    await approveInWallet(port, 1);
    await screen.findByText("Not deposited", {}, WAIT);
    const order = screen.getByRole("region", { name: "Cash-out order" });
    expect(order.textContent).not.toMatch(/unconfirmed|deposit again/i);
    screen.getByRole("button", { name: "New cash-out" });
    expect(screen.queryByRole("button", { name: "Check status" })).toBeNull();
    expect(port.signed.map(({ action }) => action)).toEqual(["approve_usdc"]);
  });

  it("asks the wallet once per step on its own after the hold, then follows the order", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail();
    await confirmReview();
    // Approval, then deposit: each prompt opens by itself, one after the other.
    await approveInWallet(port, 2);
    expect(port.signed[0]).toMatchObject({ action: "approve_usdc", account: TEST_ACCOUNT });
    expect(port.signed[1]).toMatchObject({ action: "create_deposit", to: port.escrow() });
    await screen.findByText("Finding a buyer", {}, WAIT);
    // The deposit is shareable while it waits for a buyer, not only after payout.
    const depositReceipt = screen.getByRole("link", { name: /^View transaction/ });
    expect(depositReceipt.getAttribute("href")).toMatch(
      /^https:\/\/basescan\.org\/tx\/0x[0-9a-f]{64}$/,
    );
    expect(port.maker.registeredAccounts).toEqual([PAYEE]);

    port.maker.facts.activeIntents = 1;
    await check();
    await screen.findByText("Buyer is paying you", {}, WAIT);

    Object.assign(port.maker.facts, {
      remaining: "15000000",
      unmatched: "10000000",
      filled: "10000000",
      deliveredFiat: { asset: { kind: "fiat", currency: "USD", decimals: 2 }, atomic: "992" },
    });
    await check();
    await screen.findByText("10 of 25 paid · 10 to withdraw", {}, WAIT);
    const bar = screen.getByRole("progressbar", { name: "Cash out" });
    expect(bar.getAttribute("aria-valuetext")).toBe("Step 3 of 4: 10 of 25 paid · 10 to withdraw");

    Object.assign(port.maker.facts, {
      remaining: "0",
      unmatched: "0",
      filled: "25000000",
      activeIntents: 0,
      closed: true,
    });
    await check();
    await screen.findByText("Paid", {}, WAIT);
    expect(screen.getByRole("button", { name: "New cash-out" })).toBeTruthy();
    expect(port.maker.deposits).toBe(1);
    const activity = screen.getByRole("region", { name: "Cash-outs" }).textContent ?? "";
    expect(activity).toMatch(/to your Wise \(USD\).*Paid out/);
  });

  it("goes on through a lapsed estimate with unchanged terms, asking nothing more", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail();
    // The approval's receipt outlasts the estimate's window.
    port.afterSend = (action) => {
      if (action === "approve_usdc") port.maker.clock.t = Date.now() + 60_000;
    };
    await confirmReview();
    await approveInWallet(port, 2);
    expect(port.signed.map((c) => c.action)).toEqual(["approve_usdc", "create_deposit"]);
    await screen.findByText("Finding a buyer", {}, WAIT);
    expect(screen.queryByRole("button", { name: "Confirm new estimate" })).toBeNull();
    expect(screen.queryByText(/expired|New cash-out/i)).toBeNull();
  });

  it("shows changed terms once, then one click continues to the wallet", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail();
    port.afterSend = (action) => {
      if (action !== "approve_usdc") return;
      port.maker.clock.t = Date.now() + 60_000;
      port.maker.rate = { numerator: "97", denominator: "100" };
    };
    await confirmReview();
    const order = screen.getByRole("region", { name: "Cash-out order" });
    await within(order).findByText("Estimate changed", {}, WAIT);
    expect(order.textContent).toContain("Now ≈ 24.25 USD. Nothing sent.");
    // Not a failure: no dead end, no second message, and nothing signed meanwhile.
    expect(screen.queryByText(/Step failed|New cash-out|Peer error/)).toBeNull();
    expect(port.signed).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Confirm new estimate" }));
    await waitFor(() => expect(port.signed).toHaveLength(2), WAIT);
    expect(port.signed[1].action).toBe("create_deposit");
    await screen.findByText("Finding a buyer", {}, WAIT);
    expect(order.textContent).toContain("≈ 24.25 USD");
  });

  it("records a declined prompt and lets the user approve again", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.hasAllowance = true;
    await mount(port);
    await chooseRail();
    port.walletAnswer = "reject";
    await confirmReview();
    // The automatic prompt was declined: the next one waits for a click.
    await screen.findByText(/Declined in wallet. Nothing sent./, {}, WAIT);
    await screen.findByRole("button", { name: "Approve in wallet" }, WAIT);
    expect(port.signed).toEqual([]);
    port.walletAnswer = "approve";
    await approveInWallet(port, 1);
    expect(port.signed[0].action).toBe("create_deposit");
    await screen.findByText("Finding a buyer", {}, WAIT);
    expect(port.maker.depositPlans).toBe(2);
    expect(port.maker.deposits).toBe(1);
  });

  it("asks for a switch to Base as its own step", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.chain = 1;
    await mount(port);
    await chooseRail();
    enterPayee();
    fireEvent.click(screen.getByRole("button", { name: "Hold to cash out" }));
    const button = await screen.findByRole("button", { name: "Switch to Base" }, WAIT);
    await waitFor(() => expect(button).toHaveProperty("disabled", false), WAIT);
    expect(port.signed).toEqual([]);
    fireEvent.click(button);
    // On Base, the held steps prompt on their own.
    await waitFor(() => expect(port.signed).toHaveLength(2), WAIT);
  });
});

describe("withdrawal", () => {
  it("keeps the mixed result in Activity after reload", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await deposited(port);
    Object.assign(port.maker.facts, {
      remaining: "10000000",
      unmatched: "10000000",
      filled: "15000000",
    });
    await check();
    const form = within(screen.getByRole("form", { name: "Withdraw unmatched USDC" }));
    fireEvent.change(form.getByLabelText(/^USDC to withdraw/), { target: { value: "10" } });
    fireEvent.click(form.getByRole("button", { name: "Withdraw" }));
    await screen.findByText("Withdraw in wallet", {}, WAIT);
    await approveInWallet(port, 3);
    Object.assign(port.maker.facts, {
      remaining: "0",
      unmatched: "0",
      withdrawn: "10000000",
      closed: true,
    });
    await check();
    const activity = () => screen.getByRole("region", { name: "Cash-outs" });
    expect(activity().textContent).toContain("15 USDC cashed out; 10 USDC returned");
    expect(activity().textContent).not.toContain("Returned to wallet");
    const order = screen.getByRole("region", { name: "Cash-out order" });
    expect(order.textContent).toContain("15 USDC cashed out; 10 USDC returned");
    expect(order.textContent).not.toContain("fiat payment for all of your USDC");
    cleanup();
    port.reload();
    await mount(port);
    expect(activity().textContent).toContain("15 USDC cashed out; 10 USDC returned");
    expect(port.signed).toHaveLength(3);
    expect(listLocalOfframps(TEST_ACCOUNT)[0].status).toBe("mixed");
  });
  it("leaves a last 0.1 USDC to withdraw, and says it was returned only once it was", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await deposited(port);
    // Peer keeps the emptied deposit open (`retainOnEmpty`): `closed` stays false throughout.
    Object.assign(port.maker.facts, {
      remaining: "100000",
      unmatched: "100000",
      filled: "24900000",
    });
    await check();
    const order = () => screen.getByRole("region", { name: "Cash-out order" }).textContent;
    await screen.findByText("24.9 of 25 paid · 0.1 to withdraw", {}, WAIT);
    expect(order()).not.toContain("returned");
    const form = within(screen.getByRole("form", { name: "Withdraw unmatched USDC" }));
    expect(form.getByLabelText(/^USDC to withdraw/)).toHaveProperty("value", "0.1");
    fireEvent.click(form.getByRole("button", { name: "Withdraw" }));
    await screen.findByText("Withdraw in wallet", {}, WAIT);
    expect(port.maker.withdrawalPlans).toEqual([{ amount: "100000", full: true }]);
    await approveInWallet(port, 3);
    Object.assign(port.maker.facts, { remaining: "0", unmatched: "0", withdrawn: "100000" });
    await check();
    await waitFor(() => expect(order()).toContain("Partly paid, rest returned"), WAIT);
    expect(order()).toContain("24.9 USDC cashed out; 0.1 USDC returned");
  });

  it.each([
    ["sold whole", { filled: "25000000" }, "Paid"],
    ["whose leftover Peer kept", { filled: "24900000", swept: "100000" }, "24.9 of 25 paid"],
    [
      "part withdrawn, whose leftover Peer kept",
      { filled: "14950000", withdrawn: "10000000", swept: "50000" },
      "14.95 of 25 paid",
    ],
  ])("ends an order %s without a return", async (_, facts, label) => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await deposited(port);
    Object.assign(port.maker.facts, { remaining: "0", unmatched: "0", ...facts });
    await check();
    await screen.findByText(label, {}, WAIT);
    const order = screen.getByRole("region", { name: "Cash-out order" });
    expect(order.textContent).not.toContain("returned");
    expect(screen.getByRole("button", { name: "New cash-out" })).toBeTruthy();
    expect(listLocalOfframps(TEST_ACCOUNT)[0].status).toBe("delivered");
    cleanup();
    port.reload();
    await mount(port);
    // Saved as finished: a reload opens a new cash-out, not this order.
    await screen.findByLabelText("USDC to cash out", {}, WAIT);
  });

  it("finishes a row left open by an older version on its next read", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await deposited(port);
    expect(listLocalOfframps(TEST_ACCOUNT)[0].status).toBe("open");
    Object.assign(port.maker.facts, {
      remaining: "0",
      unmatched: "0",
      filled: "24900000",
      swept: "100000",
    });
    cleanup();
    port.reload();
    await mount(port);
    await screen.findByText("24.9 of 25 paid", {}, WAIT);
    expect(listLocalOfframps(TEST_ACCOUNT)[0].status).toBe("delivered");
    cleanup();
    port.reload();
    await mount(port);
    await screen.findByLabelText("USDC to cash out", {}, WAIT);
  });

  it("withdraws only unmatched USDC through a separate wallet approval", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await deposited(port);
    Object.assign(port.maker.facts, { unmatched: "15000000", activeIntents: 1 });
    await check();
    await screen.findByText("Buyer is paying you", {}, WAIT);

    const form = within(screen.getByRole("form", { name: "Withdraw unmatched USDC" }));
    fireEvent.change(form.getByLabelText(/^USDC to withdraw/), { target: { value: "25" } });
    fireEvent.click(form.getByRole("button", { name: "Withdraw" }));
    await screen.findByText(/Up to the unmatched USDC/, {}, WAIT);
    expect(port.maker.withdrawalPlans).toEqual([]);

    const again = within(screen.getByRole("form", { name: "Withdraw unmatched USDC" }));
    fireEvent.change(again.getByLabelText(/^USDC to withdraw/), { target: { value: "15" } });
    fireEvent.click(again.getByRole("button", { name: "Withdraw" }));
    await screen.findByText("Withdraw in wallet", {}, WAIT);
    expect(port.maker.withdrawalPlans).toEqual([{ amount: "15000000", full: false }]);
    expect(port.signed).toHaveLength(2);

    await approveInWallet(port, 3);
    expect(port.signed[2].action).toBe("withdraw_unmatched");
    // The buyer's reserved part is later released, and the rest withdrawn too.
    Object.assign(port.maker.facts, {
      remaining: "0",
      unmatched: "0",
      withdrawn: "25000000",
      activeIntents: 0,
      closed: true,
    });
    await check();
    await screen.findByText(/25 USDC back in wallet/, {}, WAIT);
    expect(screen.getByRole("region", { name: "Cash-outs" }).textContent).toMatch(
      /Returned to wallet/,
    );
  });
});

describe("reload", () => {
  it.each(["legacy paste", "wallet"])(
    "observes a wrapped %s after reload without authorizing the order",
    async (source) => {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      port.maker.hasAllowance = true;
      const io: PeerMakerIO = port.maker;
      const pasted = source === "legacy paste";
      if (pasted) port.walletAnswer = "lost";
      const original = depositFixture(TEST_ACCOUNT, pad("0xaa"), port.now());
      io.prepareDeposit = async () => {
        port.maker.preparedAmount = "25000000";
        return original.plan;
      };
      io.registerOwnPayee = async () => original.payee;
      const fixture = () =>
        depositFixture(
          TEST_ACCOUNT,
          port.lastHash!,
          port.now(),
          undefined,
          "USD",
          pasted ? { payee: pad("0xdd") } : {},
        );
      let available = false;
      io.reconcile = async (...args) =>
        available ? fixture().reads.reconcile(...args) : { state: "pending" };
      io.rebuild = async (...args) =>
        available ? fixture().rebuild(...args) : { state: "pending" };
      await mount(port);
      await chooseRail();
      await confirmReview();
      await screen.findByText("Deposit unconfirmed", {}, WAIT);
      const row = listLocalOfframps(TEST_ACCOUNT)[0];
      const mappings = new ProtectedMakerMappings(port.storage, TEST_ACCOUNT, original.escrow);
      available = true;
      if (pasted) {
        const { provider } = await port.runtime(TEST_ACCOUNT);
        await expect(
          provider.recordSubmission(row.id, "create_deposit", port.lastHash!, "attachment"),
        ).rejects.toThrow("peer_in_doubt");
        // Older versions persisted an attached reference without first proving the plan.
        mappings.put({ ...mappings.get(row.id)!, creationTxHash: port.lastHash! });
      }
      const before = mappings.get(row.id)!;
      expect(before.depositId).toBeNull();
      for (let i = 0; i < 2; i++) {
        cleanup();
        port.reload();
        await mount(port);
        const { provider } = await port.runtime(TEST_ACCOUNT);
        const { snapshot } = await provider.orderStatus(row.id);
        const context = {
          expected_revision: snapshot.revision,
          idempotency_key: crypto.randomUUID(),
        };
        await expect(provider.prepareWithdrawal(row.id, "25000000", context)).rejects.toThrow();
        expect(snapshot.allowed_actions).toEqual(["check_status"]);
        await expect(provider.takeUnsignedPlan(row.id)).rejects.toThrow();
        await expect(provider.recover(row.id, "requote", context)).rejects.toThrow();
        await provider.recordSubmission(row.id, "create_deposit", port.lastHash!);
        await screen.findByText("Escrow deposit observed", {}, WAIT);
        await check();
        expect(screen.getByText(/Order and payout unverified/)).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: /Withdraw|New cash-out|Deposit in wallet/ }),
        ).toBeNull();
        expect(mappings.get(row.id)).toEqual(before);
        expect(listLocalOfframps(TEST_ACCOUNT)).toEqual([row]);
        available = false;
        await check();
        expect(screen.queryByText("Escrow deposit observed")).toBeNull();
        expect(mappings.get(row.id)).toEqual(before);
        expect(listLocalOfframps(TEST_ACCOUNT)).toEqual([row]);
        available = true;
      }
      expect(port.signed).toHaveLength(1);
      expect(port.maker.withdrawalPlans).toEqual([]);
    },
  );
  it.each(["check", "reload", "repeat", "lost", "missing", "resume", "conflict"])(
    "recovers a wrapped deposit without another request on %s",
    async (mode) => {
      const port = memoryOfframpPort({ account: TEST_ACCOUNT });
      port.maker.hasAllowance = true;
      const io: PeerMakerIO = port.maker;
      const lost = mode === "lost" || mode === "missing";
      if (lost) port.walletAnswer = "lost";
      const fixture = () => depositFixture(TEST_ACCOUNT, port.lastHash ?? "0x12", port.now());
      io.prepareDeposit = async () => {
        port.maker.depositPlans++;
        port.maker.preparedAmount = "25000000";
        return fixture().plan;
      };
      io.registerOwnPayee = async () => fixture().payee;
      let available = false;
      io.reconcile = async (...args) =>
        available ? fixture().reads.reconcile(...args) : { state: "pending" };
      io.rebuild = async (...args) =>
        available ? fixture().rebuild(...args) : { state: "pending" };
      await mount(port);
      await chooseRail();
      await confirmReview();
      await screen.findByText("Deposit unconfirmed", {}, WAIT);
      const row = listLocalOfframps(TEST_ACCOUNT)[0];
      expect(row.pendingAction).toBe("create_deposit");
      expect(port.signed.map((s) => s.action)).toEqual(["create_deposit"]);
      expect(!!screen.queryByRole("form", { name: "Attach transaction" })).toBe(lost);
      expect(port.maker.withdrawalPlans).toEqual([]);
      if (mode !== "check" && mode !== "lost") {
        cleanup();
        port.reload();
        if (mode === "resume") available = true;
        await mount(port);
        if (mode === "resume") await screen.findByText("Escrow deposit observed", {}, WAIT);
        else await screen.findByText("Deposit unconfirmed", {}, WAIT);
        expect(!!screen.queryByRole("form", { name: "Attach transaction" })).toBe(lost);
      }
      if (mode === "conflict") {
        const { provider } = await port.runtime(TEST_ACCOUNT);
        await expect(
          provider.recordSubmission(row.id, "create_deposit", "0x" + "cd".repeat(32)),
        ).rejects.toThrow("session_conflict");
      }
      if (mode === "repeat") {
        const { provider } = await port.runtime(TEST_ACCOUNT);
        await provider.recordSubmission(row.id, "create_deposit", port.lastHash!);
      }
      available = true;
      if (lost) {
        const form = within(screen.getByRole("form", { name: "Attach transaction" }));
        fireEvent.change(form.getByLabelText(/^Transaction hash/), {
          target: { value: port.lastHash },
        });
        fireEvent.click(form.getByRole("button", { name: "Attach and check" }));
        if (mode === "missing") {
          await screen.findByText("Can’t verify this hash.", {}, WAIT);
          await check();
          expect(screen.getByText("Deposit unconfirmed")).toBeTruthy();
        } else await screen.findByText("Finding a buyer", {}, WAIT);
      } else if (mode !== "resume") await check();
      const live = mode === "check" || mode === "lost";
      expect(!!screen.queryByText("Finding a buyer")).toBe(live);
      expect(!!screen.queryByText("Escrow deposit observed")).toBe(!live && mode !== "missing");
      expect(port.maker.withdrawalPlans).toEqual([]);
      expect(listLocalOfframps(TEST_ACCOUNT)).toHaveLength(1);
      expect(listLocalOfframps(TEST_ACCOUNT)[0].id).toBe(row.id);
      expect(port.signed).toHaveLength(1);
      expect(port.maker.depositPlans).toBe(1);
    },
  );

  it("resumes the open order from the protected mapping and never deposits again", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await deposited(port);
    cleanup();
    port.reload();
    await mount(port);
    await screen.findByText("Finding a buyer", {}, WAIT);
    expect(screen.queryByLabelText("USDC to cash out")).toBeNull();
    expect(port.maker.depositPlans).toBe(1);
    expect(port.maker.deposits).toBe(1);
    port.maker.facts.activeIntents = 1;
    await check();
    await screen.findByText("Buyer is paying you", {}, WAIT);
    expect(port.signed).toHaveLength(2);
  });

  it.each([
    ["2475", "24.75"],
    ["2480", "24.80"],
    ["2500", "25"],
  ])("keeps a EUR order's currency and paid amount: %s cents", async (atomic, paid) => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port, undefined, "EUR");
    await chooseRail();
    await confirmReview();
    await approveInWallet(port, 2);
    await screen.findByText("Finding a buyer", {}, WAIT);
    cleanup();
    port.reload();
    Object.assign(port.maker.facts, {
      remaining: "0",
      unmatched: "0",
      filled: "25000000",
      closed: true,
      deliveredFiat: { asset: { kind: "fiat", currency: "EUR", decimals: 2 }, atomic },
    });
    await mount(port);
    await screen.findByText(`${paid} EUR paid`, {}, WAIT);
  });

  it("shows no paid figure for USDC released by hand, and offers the rest back", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await deposited(port);
    const { facts } = port.maker;
    // Peer has no fiat amount for a release by hand (liveReads.test.ts).
    Object.assign(facts, { remaining: "15000000", unmatched: "15000000", filled: "10000000" });
    await check();
    await screen.findByText("10 of 25 paid · 15 to withdraw", {}, WAIT);
    screen.getByText("Withdraw rest");
    const order = screen.getByRole("region", { name: "Cash-out order" });
    expect(order.textContent).toContain("≈ 24.75 USD");
    expect(order.textContent).not.toMatch(/USD paid|unconfirmed/);
    Object.assign(facts, { remaining: "0", unmatched: "0", filled: "25000000", closed: true });
    await check();
    await screen.findByText("Paid", {}, WAIT);
    expect(order.textContent).toContain("≈ 24.75 USD");
    expect(order.textContent).not.toMatch(/USD paid|unconfirmed/);
    screen.getByRole("button", { name: "New cash-out" });
  });

  it("reconciles a deposit whose hash the page lost, only from the pasted hash", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    port.maker.hasAllowance = true;
    await mount(port);
    await chooseRail();
    port.walletAnswer = "lost";
    await confirmReview();
    await screen.findByText(
      /Unconfirmed\. If your wallet sent it, paste the hash\. Nothing is resent\./,
      {},
      WAIT,
    );
    cleanup();
    port.reload();
    port.walletAnswer = "approve";
    await mount(port);
    await screen.findByText("Deposit unconfirmed", {}, WAIT);
    expect(screen.queryByRole("button", { name: "Approve in wallet" })).toBeNull();

    const form = within(screen.getByRole("form", { name: "Attach transaction" }));
    fireEvent.change(form.getByLabelText(/^Transaction hash/), {
      target: { value: port.lastHash },
    });
    fireEvent.click(form.getByRole("button", { name: "Attach and check" }));
    await screen.findByText("Finding a buyer", {}, WAIT);
    expect(port.maker.depositPlans).toBe(1);
    expect(port.signed).toHaveLength(1);
  });

  it("keeps an order that never reached its deposit step in memory only", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await mount(port);
    await chooseRail();
    await confirmReview();
    expect(listLocalOfframps(TEST_ACCOUNT)).toEqual([]);
    cleanup();
    port.reload();
    await mount(port);
    await screen.findByLabelText("USDC to cash out", {}, WAIT);
    expect(screen.queryByRole("region", { name: "Cash-outs" })?.textContent ?? "").not.toMatch(
      /Not started/,
    );
    expect(listLocalOfframps(TEST_ACCOUNT)).toEqual([]);
  });
});

describe("secret boundary", () => {
  it("keeps the payee and deposit handles out of every public store", async () => {
    const port = memoryOfframpPort({ account: TEST_ACCOUNT });
    await deposited(port);
    const everything = [
      JSON.stringify({ ...window.localStorage }),
      JSON.stringify(listLocalOfframps(TEST_ACCOUNT)),
      document.body.textContent ?? "",
    ].join("\n");
    for (const secret of [
      PAYEE,
      "synthetic_payee_hash",
      SYNTHETIC_DEPOSIT_ID,
      ...port.signed.map((s) => s.data),
    ])
      expect(everything).not.toContain(secret);
    for (const value of port.storage.values.values())
      expect(Object.keys(JSON.parse(value)[0]).sort()).toEqual([
        "creationTxHash",
        "depositId",
        "escrowAddress",
        "legRevision",
        "operationRef",
      ]);
    expect(Object.keys(listLocalOfframps(TEST_ACCOUNT)[0]).sort()).toEqual([
      "data",
      "id",
      "phase",
      // The frame-minted host reference (opaque, non-authorizing).
      "rampRef",
      "stage",
      "status",
      "timestamp",
      "type",
    ]);
  });
});
