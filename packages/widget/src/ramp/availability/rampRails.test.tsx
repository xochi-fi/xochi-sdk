// @vitest-environment jsdom

/**
 * Live rail cards for Buy (onramp) and Send/payment_app (offramp), over S2's
 * real discovery and the recorded Peer response (src/test/rampPort.ts).
 *
 * What must stay true:
 *   - the critical facts are on screen before any rail can be chosen;
 *   - only fresh `available` offers are choice buttons; every other rail stays
 *     readable with its state, reason and next step as text;
 *   - an offer past `valid_until` stops being selectable without a reload;
 *   - an amount change refetches, and a stale response never repaints;
 *   - nothing reads Peer while hidden or without a wallet and an amount;
 *   - expiring results re-read in the background while visible (and, with a
 *     rail selected, while someone is here): one read in flight, spaced reads,
 *     no loop after a failure.
 */

import { expandUnavailableApps, openRampPicker } from "../../test/openRampPicker.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { RampRails } from "./RampRails.js";
import { userPresent } from "../../lib/userPresence.js";
import { PreferencesContext } from "../../hooks/usePreferences.js";
import { BuyOnramp } from "../peer/BuyOnramp.js";
import { buyerHarness } from "../../test/buyerPort.js";
import { readPeerBuyHandoff } from "../peer/buyHandoff.js";
import {
  AUTO_REFRESH_MIN_INTERVAL_MS,
  RampDiscoveryContext,
  type RampDiscoveryPort,
} from "./useRampDiscovery.js";
import type { PeerDiscoveryResult } from "../peer/index.js";
import { peerConfiguration } from "../peer/index.js";
import { RECORDED_AT, recordedPort, recordedReads, type Clock } from "../../test/rampPort.js";
import recorded from "../peer/fixtures/usd-best-by-platform.json";

vi.mock("../../lib/userPresence.js", { spy: true });

const ACCOUNT = "0x1111111111111111111111111111111111111111";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(userPresent).mockReset();
  window.history.replaceState(null, "", "/");
});

function renderRails(port: RampDiscoveryPort, node: ReactNode) {
  return render(<RampDiscoveryContext value={port}>{node}</RampDiscoveryContext>);
}

const amountInput = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>(/USDC to/);
const typeAmount = (value: string): void => {
  fireEvent.change(amountInput(), { target: { value } });
};
const choices = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("[role=dialog] button.ramp-tile"));
const choiceNames = (): string[] => {
  const picker = screen.getByRole("button", { name: /^Payment app/ });
  if (picker.getAttribute("aria-expanded") !== "true") fireEvent.click(picker);
  return choices().map((r) => r.getAttribute("aria-label") ?? "");
};
const blockedList = (): HTMLElement => {
  const list = document.querySelector<HTMLElement>("ul.ramp-unavailable");
  if (!list) throw new Error("no unavailable apps");
  return list;
};
const blockedCard = (name: string): HTMLElement => {
  expandUnavailableApps(screen.getByRole("dialog", { name: "Payment app" }));
  // The visible reason, then the logos it holds back.
  const card = Array.from(blockedList().querySelectorAll("li")).find((row) =>
    within(row).queryByRole("img", { name }),
  );
  if (!card) throw new Error(`no blocked card for ${name}`);
  return card;
};

describe("Buy rails", () => {
  it("restores the draft on reload and selects the app only after fresh discovery", async () => {
    window.history.replaceState(
      null,
      "",
      "/embed?initialTab=trade&initialMode=onramp#peer-buy?amount=25&currency=USD&rail=wise",
    );
    const port = recordedPort({ account: ACCOUNT, clock: { t: RECORDED_AT } });
    const review = vi.fn(() => null);
    const mount = () =>
      renderRails(
        port,
        <RampRails
          direction="onramp"
          account={ACCOUNT}
          active
          draft={readPeerBuyHandoff()}
          renderSelected={review}
        />,
      );
    const first = mount();
    expect(amountInput().value).toBe("25");
    expect(review).not.toHaveBeenCalled();
    await screen.findByRole("button", { name: /Payment app Wise/ });
    await openRampPicker("Payment app");
    expect(screen.getByRole("button", { name: "Wise" }).getAttribute("aria-pressed")).toBe("true");
    first.unmount();
    review.mockClear();
    mount();
    expect(amountInput().value).toBe("25");
    expect(review).not.toHaveBeenCalled();
    await screen.findByRole("button", { name: /Payment app Wise/ });
    await openRampPicker("Payment app");
    expect(screen.getByRole("button", { name: "Wise" }).getAttribute("aria-pressed")).toBe("true");
    expect(port.calls).toEqual(["25000000", "25000000"]);
  });

  it("keeps an all-unavailable Peer response in Buy with a discovery retry", async () => {
    const options = { account: ACCOUNT, clock: { t: RECORDED_AT } };
    const port = recordedPort(options, {
      ...recordedReads(options),
      bestByPlatform: async () => ({
        ...recorded,
        responseObject: {
          ...recorded.responseObject,
          platformQuotes: recorded.responseObject.platformQuotes.map(({ platform, supported }) => ({
            platform,
            supported,
            available: false,
          })),
        },
      }),
    });
    const renderSelected = vi.fn();
    renderRails(
      port,
      <RampRails direction="onramp" account={ACCOUNT} active renderSelected={renderSelected} />,
    );
    typeAmount("25");
    await screen.findByText("No payment apps for this amount");
    expect(choices()).toHaveLength(0);
    expect(renderSelected).not.toHaveBeenCalled();
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(port.calls).toEqual(["25000000", "25000000"]));
  });

  it("shows the critical facts before anything can be chosen", () => {
    const clock: Clock = { t: RECORDED_AT };
    const port = recordedPort({ account: ACCOUNT, clock });
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    const facts = screen.getByRole("region", { name: "Disclosures" });
    expect(within(facts).getByText("Your name is tied to this wallet")).toBeTruthy();
    const info = within(facts).getByRole("button", { name: "Buy disclosures" });
    expect(info.getAttribute("aria-expanded")).toBe("false");
    expect(within(facts).queryByRole("list")).toBeNull();
    fireEvent.click(info);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    expect(within(facts).getAllByRole("listitem")).toHaveLength(5);
    expect(facts.textContent).toMatch(/Transfers, amounts and addresses are public\./);
    expect(facts.textContent).toMatch(/sees your name and payment info/);
    expect(facts.textContent).toMatch(/Peer handles your payment data\./);
    expect(facts.textContent).toMatch(/No refund for expired or unverifiable payments\./);
    expect(choices()).toHaveLength(0);
    expect(port.calls).toEqual([]);
  });

  it("offers live rails on mobile web before any setup", async () => {
    const port = recordedPort({ account: ACCOUNT, clock: { t: RECORDED_AT } });
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone");
    try {
      renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
      expect(screen.queryByText(/desktop Chrome or Brave/)).toBeNull();
      typeAmount("25");
      await openRampPicker("Payment app");
      expect(choiceNames()).toContain("Wise");
      expect(port.calls).toEqual(["25000000"]);
    } finally {
      ua.mockRestore();
    }
  });

  it("summarizes the catalog without offering guest selection", () => {
    const port = recordedPort({ account: ACCOUNT, clock: { t: RECORDED_AT } });
    const connect = vi.fn();
    renderRails(
      port,
      <RampRails direction="onramp" account={undefined} active onConnectRequest={connect} />,
    );
    expect(screen.getByRole("img", { name: /Venmo.*Alipay/ })).toBeTruthy();
    expect(screen.getByText("+8")).toBeTruthy();
    expect(screen.queryByText("Venmo")).toBeNull();
    expect(screen.queryByText("Connect a wallet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(connect).toHaveBeenCalledOnce();
    expect(port.calls).toEqual([]);
  });

  it("offers only fresh available rails and explains every other one", async () => {
    const clock: Clock = { t: RECORDED_AT };
    const port = recordedPort({ account: ACCOUNT, clock, stakeRails: ["revolut"] });
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await openRampPicker("Payment app");
    expect(port.calls).toEqual(["25000000"]);

    expect(choiceNames()).toContain("Wise");
    expect(choiceNames()).not.toContain("Revolut");
    expect(choices().every((choice) => choice.type === "button")).toBe(true);

    expect(blockedCard("Venmo").textContent).toMatch(/No offer right now/);
    expect(blockedCard("Monzo").textContent).toMatch(/Not for this amount/);
    const revolut = blockedCard("Revolut").textContent ?? "";
    expect(revolut).toMatch(/Needs Peer stake, or payout can be held 14 days/);
    // Unavailable cards are text, never a control.
    expect(blockedList().querySelectorAll("input, button, select, a")).toHaveLength(0);

    fireEvent.click(
      within(screen.getByRole("group", { name: "Payment app" })).getByRole("button", {
        name: "Wise",
      }),
    );
    expect(screen.getByRole("note").textContent).toMatch(/Wise selected.*Not charged yet/);
    const trigger = screen.getByRole("button", { name: /^Payment app Wise/ });
    expect(document.activeElement).toBe(trigger);
    await openRampPicker("Payment app");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("browses choices with arrows and commits only on explicit activation", async () => {
    const port = recordedPort({ account: ACCOUNT, clock: { t: RECORDED_AT } });
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await openRampPicker("Payment app");
    const [first, second] = choices();
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(document.activeElement).toBe(second);
    expect(second.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(second);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: `Payment app ${second.getAttribute("aria-label")}` }),
    );
  });

  it("stops offering a rail once its offer passes valid_until, without a reload", async () => {
    vi.mocked(userPresent).mockReturnValue(false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const port = recordedPort({ account: ACCOUNT, clock });
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(choiceNames()).toContain("Wise");
    expect(blockedCard("Venmo").textContent).toMatch(/No offer right now/);
    fireEvent.click(
      within(screen.getByRole("group", { name: "Payment app" })).getByRole("button", {
        name: "Wise",
      }),
    );

    clock.t += 21_000;
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    expect(choices()).toHaveLength(0);
    // Expiry is said once: one status line, one retry, no per-row "Expired".
    expect(screen.getByRole("status").textContent).toBe("Offers expired");
    expect(screen.queryByRole("region", { name: "Unavailable apps" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Payment app" })).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryAllByText(/Expired|No payment apps/)).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
    expect(screen.queryByText(/App unavailable/)).toBeNull();
    expect(port.calls).toHaveLength(1);
  });

  it("refuses a click after expiry even before the picker has repainted", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const port = recordedPort({ account: ACCOUNT, clock });
    const renderSelected = vi.fn(() => null);
    renderRails(
      port,
      <RampRails direction="onramp" account={ACCOUNT} active renderSelected={renderSelected} />,
    );
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    // The best app is preselected and its review rendered (a read only).
    expect(renderSelected).toHaveBeenCalled();
    const trigger = screen.getByRole("button", { name: /^Payment app/ });
    fireEvent.click(trigger);
    const wise = screen.getByRole("button", { name: "Wise" });

    clock.t += 21_000;
    renderSelected.mockClear();
    fireEvent.click(wise);
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    // Lapsed: neither the click nor the preselection keeps an expired offer.
    expect(renderSelected).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Wise" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("shows only the purchase once it is locked, even after discovery expires", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const port = recordedPort({ account: ACCOUNT, clock });
    renderRails(
      port,
      <RampRails
        direction="onramp"
        account={ACCOUNT}
        active
        renderSelected={(_intent, offer, lock) => (
          <button type="button" onClick={() => lock()}>
            {`Quote via ${offer.rail.id}`}
          </button>
        )}
      />,
    );
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    choiceNames();
    fireEvent.click(screen.getByRole("button", { name: "Wise" }));
    fireEvent.click(screen.getByRole("button", { name: "Quote via wise" }));

    clock.t += 60_000;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByRole("button", { name: "Quote via wise" })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryByRole("group", { name: "Payment app" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(screen.queryAllByText(/Expired|No payment apps/)).toHaveLength(0);
    expect(amountInput().disabled).toBe(true);
    expect(port.calls).toHaveLength(1);
  });

  it("drops Check again once an app is chosen: its quote renews on its own", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const port = recordedPort({ account: ACCOUNT, clock });
    renderRails(
      port,
      <RampRails
        direction="onramp"
        account={ACCOUNT}
        active
        renderSelected={(_intent, offer) => <p>{`Quote via ${offer.rail.id}`}</p>}
      />,
    );
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText(/^Quote via /)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();

    // The chosen offer lapses with no one here: no choice left, so it is back.
    vi.mocked(userPresent).mockReturnValue(false);
    clock.t += 21_000;
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    expect(screen.queryByText(/^Quote via /)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
  });

  it("unlocks a lapsed, unsent purchase for a fresh read of the same app", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const port = recordedPort({ account: ACCOUNT, clock });
    renderRails(
      port,
      <RampRails
        direction="onramp"
        account={ACCOUNT}
        active
        renderSelected={(_intent, offer, lock, renew) => (
          <>
            <button type="button" onClick={() => lock()}>
              {`Quote via ${offer.rail.id}`}
            </button>
            <button type="button" onClick={renew}>
              Renew
            </button>
          </>
        )}
      />,
    );
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole("button", { name: /^Quote via / }));
    expect(amountInput().disabled).toBe(true);
    const app = screen.getByRole("button", { name: /^Quote via / }).textContent;

    // The view says its offer lapsed with nothing sent: the rails read again.
    fireEvent.click(screen.getByRole("button", { name: "Renew" }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(amountInput().disabled).toBe(false);
    expect(port.calls).toHaveLength(2);
    expect(screen.getByRole("button", { name: /^Quote via / }).textContent).toBe(app);
  });

  it("refetches on an amount change and ignores the superseded response", async () => {
    const pending: ((r: PeerDiscoveryResult) => void)[] = [];
    const calls: string[] = [];
    const settlement = peerConfiguration().settlement;
    const port: RampDiscoveryPort = {
      discover: (intent) =>
        new Promise((resolve) => {
          calls.push(intent.exact.money.atomic);
          pending.push(resolve);
        }),
      settlement: () => settlement,
      now: () => RECORDED_AT,
      debounceMs: 0,
    };
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("2");
    await waitFor(() => expect(calls).toEqual(["2000000"]));
    typeAmount("3");
    await waitFor(() => expect(calls).toEqual(["2000000", "3000000"]));

    await act(async () =>
      pending[1]({
        estimates: [],
        offers: [],
        availability: { state: "not_supported", reason_code: "capability_unavailable" },
      }),
    );
    await act(async () =>
      pending[0]({
        estimates: [],
        offers: [],
        availability: { state: "temporarily_unavailable", reason_code: "capability_unavailable" },
      }),
    );
    const note = screen.getByRole("status").textContent;
    expect(note).toMatch(/Unsupported for this amount/);
    expect(note).not.toMatch(/Unavailable/);
  });

  it("explains a result with no rails, such as a setup requirement", async () => {
    const settlement = peerConfiguration().settlement;
    const port: RampDiscoveryPort = {
      discover: async () => ({
        estimates: [],
        offers: [],
        availability: {
          state: "setup_required",
          requirement_codes: ["peer_desktop_extension_or_app"],
        },
      }),
      settlement: () => settlement,
      now: () => RECORDED_AT,
      debounceMs: 0,
    };
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    expect(await screen.findByText(/Buy on desktop/)).toBeTruthy();
    expect(choices()).toHaveLength(0);
  });

  it("shows when to retry a temporarily unavailable Peer", async () => {
    const settlement = peerConfiguration().settlement;
    const port: RampDiscoveryPort = {
      discover: async () => ({
        estimates: [],
        offers: [],
        availability: {
          state: "temporarily_unavailable",
          reason_code: "capabilities_unavailable",
          retry_after: "2026-11-16T13:00:00.000Z",
        },
      }),
      settlement: () => settlement,
      now: () => RECORDED_AT,
      debounceMs: 0,
    };
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    expect(await screen.findByText(/Lookup failed. Retry after/)).toBeTruthy();
  });

  it.each(
    ["EUR", "GBP", "MXN", "USD"].flatMap((currency) =>
      [undefined, ACCOUNT].map((account) => ({ currency, account })),
    ),
  )("opens Buy for a host passing $currency as for one passing none (wallet: $account)", (row) => {
    const port = recordedPort({ account: ACCOUNT, clock: { t: RECORDED_AT } });
    const html = (fiatCurrency?: string) => {
      const { container, unmount } = renderRails(
        port,
        <RampRails
          direction="onramp"
          account={row.account}
          fiatCurrency={fiatCurrency}
          active
          onConnectRequest={() => undefined}
        />,
      );
      const seen = container.innerHTML.replace(/_r_[0-9a-z]+_/g, "id");
      expect(screen.queryByLabelText("Pay in")).toBeNull();
      expect(screen.queryByText("USD only")).toBeNull();
      unmount();
      return seen;
    };
    expect(html(row.currency)).toBe(html());
  });

  it.each(["EUR", "GBP", "CHF"] as const)(
    "opens Buy in USD while amounts show in %s",
    (currency) => {
      const port = recordedPort({ account: ACCOUNT, clock: { t: RECORDED_AT } });
      const html = (shown: "USD" | typeof currency) => {
        const { container, unmount } = renderRails(
          port,
          <PreferencesContext
            value={{ preferences: { country: "US", locale: "en-US", currency: shown }, lang: "en" }}
          >
            <RampRails direction="onramp" account={ACCOUNT} active />
          </PreferencesContext>,
        );
        const seen = container.innerHTML.replace(/_r_[0-9a-z]+_/g, "id");
        expect(screen.queryByLabelText("Pay in")).toBeNull();
        unmount();
        return seen;
      };
      expect(html(currency)).toBe(html("USD"));
    },
  );

  it("distinguishes no offers and a failed lookup, in USD whatever the host's currency", async () => {
    const discover = vi
      .fn<RampDiscoveryPort["discover"]>()
      .mockResolvedValueOnce({
        offers: [],
        estimates: [],
        availability: { state: "temporarily_unavailable", reason_code: "capability_unavailable" },
      })
      .mockRejectedValueOnce(new Error("lookup failed"));
    renderRails(
      { discover, settlement: () => peerConfiguration().settlement, now: Date.now, debounceMs: 0 },
      <RampRails direction="onramp" account={ACCOUNT} fiatCurrency="EUR" active />,
    );
    typeAmount("5");
    expect(await screen.findByText("No offers for this amount")).toBeTruthy();
    typeAmount("55");
    expect((await screen.findByText("Couldn’t reach Peer")).textContent).toMatch(
      /Couldn’t reach Peer/,
    );
    expect(screen.getAllByText(/Check again/)).toHaveLength(1);
    expect(discover.mock.calls.map(([intent]) => intent.exact.money.atomic)).toEqual([
      "5000000",
      "55000000",
    ]);
    expect(discover.mock.calls.map(([intent]) => intent.fiat.currency)).toEqual(["USD", "USD"]);
  });

  it("keeps the selected app and amount while overall results take precedence on retry", async () => {
    const port = recordedPort({ account: ACCOUNT, clock: { t: RECORDED_AT } });
    const empty = { offers: [], estimates: [] };
    const discover = vi
      .fn<RampDiscoveryPort["discover"]>()
      .mockImplementationOnce(port.discover)
      .mockResolvedValueOnce({
        ...empty,
        availability: { state: "temporarily_unavailable", reason_code: "capability_unavailable" },
      })
      .mockResolvedValueOnce({
        ...empty,
        availability: { state: "not_supported", reason_code: "capability_unavailable" },
      })
      .mockRejectedValueOnce(new Error("lookup failed"))
      .mockImplementationOnce(async (...args) => {
        const result = await port.discover(...args);
        return { ...result, offers: result.offers.filter((offer) => offer.rail.id !== "wise") };
      })
      .mockImplementationOnce(port.discover);

    renderRails({ ...port, discover }, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await openRampPicker("Payment app");
    fireEvent.click(screen.getByRole("button", { name: "Wise" }));

    const retry = screen.getByRole("button", { name: "Check again" });
    for (const status of [
      "No offers for this amount",
      "Unsupported for this amount",
      "Couldn’t reach Peer",
    ]) {
      fireEvent.click(retry);
      await waitFor(() => expect(screen.getByRole("status").textContent).toContain(status));
      expect(screen.queryByText(/App unavailable/)).toBeNull();
      expect(amountInput().value).toBe("25");
    }

    fireEvent.click(retry);
    await screen.findByText("App unavailable. Pick another.");
    await openRampPicker("Payment app");
    expect(screen.getByRole("button", { name: "Revolut" }).getAttribute("aria-pressed")).toBe(
      "false",
    );

    fireEvent.click(retry);
    await screen.findByRole("button", { name: /Payment app Wise/ });
    await openRampPicker("Payment app");
    expect(screen.getByRole("button", { name: "Wise" }).getAttribute("aria-pressed")).toBe("true");
    expect(discover.mock.calls.map(([intent]) => intent.exact.money.atomic)).toEqual(
      Array(6).fill("25000000"),
    );
  });

  it("keeps keyboard focus on the retry control during a fresh lookup", async () => {
    const next = Promise.withResolvers<PeerDiscoveryResult>();
    const discover = vi
      .fn<RampDiscoveryPort["discover"]>()
      .mockRejectedValueOnce(new Error("lookup failed"))
      .mockReturnValueOnce(next.promise);
    renderRails(
      { discover, settlement: () => peerConfiguration().settlement, now: Date.now, debounceMs: 0 },
      <RampRails direction="onramp" account={ACCOUNT} active />,
    );
    typeAmount("5");
    await screen.findByText("Couldn’t reach Peer");
    const retry = screen.getByRole("button", { name: "Check again" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    expect(discover).toHaveBeenCalledTimes(2);
    await act(async () =>
      next.resolve({
        offers: [],
        estimates: [],
        availability: { state: "temporarily_unavailable", reason_code: "capability_unavailable" },
      }),
    );
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("false");
  });

  it("expires an empty lookup without continuing to claim no offer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let now = RECORDED_AT;
    renderRails(
      {
        discover: async () => ({
          offers: [],
          estimates: [],
          availability: { state: "temporarily_unavailable", reason_code: "capability_unavailable" },
          offerStatusUntil: RECORDED_AT + 500,
        }),
        settlement: () => peerConfiguration().settlement,
        now: () => now,
        debounceMs: 0,
      },
      <RampRails direction="onramp" account={ACCOUNT} active />,
    );
    typeAmount("5");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole("status").textContent).toMatch(/No offers for this amount/);
    now += 501;
    await act(() => vi.advanceTimersByTimeAsync(501));
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Offers expired");
    expect(screen.getAllByText(/Check again/)).toHaveLength(1);
  });

  it("reads nothing while hidden, without a wallet, or with a bad amount", async () => {
    const clock: Clock = { t: RECORDED_AT };
    const port = recordedPort({ account: ACCOUNT, clock });
    const { rerender } = renderRails(
      port,
      <RampRails direction="onramp" account={ACCOUNT} active={false} />,
    );
    typeAmount("25");
    rerender(
      <RampDiscoveryContext value={port}>
        <RampRails direction="onramp" account={undefined} active />
      </RampDiscoveryContext>,
    );
    expect(screen.getByRole("status").textContent).toMatch(/Connect a wallet/);
    rerender(
      <RampDiscoveryContext value={port}>
        <RampRails direction="onramp" account={ACCOUNT} active />
      </RampDiscoveryContext>,
    );
    typeAmount("1.1234567");
    expect(amountInput().getAttribute("aria-invalid")).toBe("true");
    await act(async () => {});
    expect(port.calls).toEqual([]);
  });

  it("refuses a purchase over the canary cap before any Peer read", async () => {
    const clock: Clock = { t: RECORDED_AT };
    const port = { ...recordedPort({ account: ACCOUNT, clock }), onrampCanaryCap: () => "5000000" };
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await act(async () => {});
    expect(screen.getByRole("status").textContent).toMatch(/Limit: 5(\.0+)? USDC/);
    expect(choices()).toHaveLength(0);
    expect(port.calls).toEqual([]);
    typeAmount("5");
    await waitFor(() => expect(port.calls).toEqual(["5000000"]));
  });

  it("applies no cap when the setting is unset", async () => {
    const clock: Clock = { t: RECORDED_AT };
    const port = { ...recordedPort({ account: ACCOUNT, clock }), onrampCanaryCap: () => undefined };
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await openRampPicker("Payment app");
    expect(port.calls).toEqual(["25000000"]);
  });
});

describe("Buy rails auto-refresh", () => {
  /** Recorded reads whose Peer quote expiry tracks the clock, as live Peer does. */
  function livePort(clock: Clock, quoteTtlMs = 60_000) {
    const reads = recordedReads({ account: ACCOUNT, clock });
    return recordedPort(
      { account: ACCOUNT, clock },
      {
        ...reads,
        async bestByPlatform(request, signal) {
          const raw = (await reads.bestByPlatform(request, signal)) as typeof recorded;
          raw.responseObject.quoteExpiresAt = new Date(clock.t + quoteTtlMs).toISOString();
          return raw;
        },
      },
    );
  }
  /** Moves the clock and the fake timers together, one second at a time. */
  async function elapse(clock: Clock, ms: number) {
    for (let left = ms; left > 0; left -= 1_000) {
      const step = Math.min(1_000, left);
      clock.t += step;
      await act(() => vi.advanceTimersByTimeAsync(step));
    }
  }
  const expiredNote = () => screen.queryByText(/Offers expired|Expired/);
  function setVisibility(state: DocumentVisibilityState) {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  it("keeps the list fresh past 60 s without Check again, one read per window", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const port = livePort(clock);
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(choiceNames()).toContain("Wise");
    for (let second = 0; second < 95; second++) {
      await elapse(clock, 1_000);
      expect(choiceNames()).toContain("Wise");
      expect(expiredNote()).toBeNull();
    }
    // 30 s freshness, re-read 3 s early: 1 + one per 27 s.
    expect(port.calls).toHaveLength(4);
  });

  it("spaces reads when Peer expires the quote early", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const port = livePort(clock, 1_000);
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    await elapse(clock, 60_000);
    expect(port.calls.length).toBeLessThanOrEqual(1 + 60_000 / AUTO_REFRESH_MIN_INTERVAL_MS);
    expect(port.calls.length).toBeGreaterThan(1);
  });

  it("does not loop after a failed re-read and falls back to Check again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const ok = livePort(clock);
    let fail = false;
    const port: RampDiscoveryPort & { calls: string[] } = {
      ...ok,
      discover(intent, user, signal) {
        if (!fail) return ok.discover(intent, user, signal);
        ok.calls.push(intent.exact.money.atomic);
        return Promise.reject(new Error("peer down"));
      },
    };
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    fail = true;
    await elapse(clock, 120_000);
    expect(port.calls).toHaveLength(2);
    expect(choices()).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toMatch(/Couldn’t reach Peer/);
    expect(screen.getAllByText(/Check again/)).toHaveLength(1);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(choiceNames()).toContain("Wise");
    expect(port.calls).toHaveLength(3);
  });

  it("keeps one read in flight and aborts it on a tab change", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const ok = livePort(clock);
    const signals: (AbortSignal | undefined)[] = [];
    const port: RampDiscoveryPort & { calls: string[] } = {
      ...ok,
      discover(intent, user, signal) {
        if (!ok.calls.length) return ok.discover(intent, user, signal);
        ok.calls.push(intent.exact.money.atomic);
        signals.push(signal);
        return new Promise(() => {});
      },
    };
    const view = (active: boolean) => (
      <RampDiscoveryContext value={port}>
        <RampRails direction="onramp" account={ACCOUNT} active={active} />
      </RampDiscoveryContext>
    );
    const { rerender } = render(view(true));
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    await elapse(clock, 90_000);
    expect(port.calls).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(false);
    rerender(view(false));
    expect(signals[0]?.aborted).toBe(true);
    await elapse(clock, 60_000);
    expect(port.calls).toHaveLength(2);
  });

  it("pauses while the document is hidden and catches up when it shows", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const port = livePort(clock);
    renderRails(port, <RampRails direction="onramp" account={ACCOUNT} active />);
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    setVisibility("hidden");
    await elapse(clock, 90_000);
    expect(port.calls).toHaveLength(1);
    expect(choices()).toHaveLength(0);
    setVisibility("visible");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(port.calls).toHaveLength(2);
    expect(choiceNames()).toContain("Wise");
    expect(expiredNote()).toBeNull();
  });

  it("renews the offer under a selected app while someone is here, then lets it expire", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clock: Clock = { t: RECORDED_AT };
    const port = livePort(clock);
    const review = vi.fn((_intent: unknown, offer: { offer_id: string }) => offer.offer_id);
    renderRails(
      port,
      <RampRails direction="onramp" account={ACCOUNT} active renderSelected={review} />,
    );
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    choiceNames();
    fireEvent.click(screen.getByRole("button", { name: "Wise" }));
    const offer = review.mock.calls.at(-1)![1].offer_id;
    await elapse(clock, 60_000);
    expect(port.calls).toHaveLength(3);
    expect(new Set(review.mock.calls.map(([, o]) => o.offer_id))).toEqual(new Set([offer]));

    vi.mocked(userPresent).mockReturnValue(false);
    await elapse(clock, 60_000);
    expect(port.calls).toHaveLength(3);
    expect(screen.getByRole("status").textContent).toBe("Offers expired");
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("renews the quote in place past 30 s with the app still selected", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(RECORDED_AT);
    const clock: Clock = {
      get t() {
        return Date.now();
      },
    };
    const port = livePort(clock);
    const h = await buyerHarness(RECORDED_AT, ACCOUNT, 3_600_000);
    renderRails(
      port,
      <RampRails
        direction="onramp"
        account={ACCOUNT}
        active
        renderSelected={(intent, offer, lock, renew) => (
          <BuyOnramp
            key={offer.capability_revision}
            intent={intent}
            offer={offer}
            runtime={h.runtime}
            onSubmit={() => lock()}
            onStale={renew}
          />
        )}
      />,
    );
    typeAmount("25");
    await act(() => vi.advanceTimersByTimeAsync(0));
    const purchase = screen.getByRole("region", { name: "Peer purchase" });
    const app = screen.getByRole("button", { name: /^Payment app/ }).textContent;
    expect(h.quotes()).toBe(1);
    for (let second = 0; second < 95; second++) {
      h.clock.now += 1_000;
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      // Never remounted, never without its quote.
      expect(screen.getByRole("region", { name: "Peer purchase" })).toBe(purchase);
      expect(screen.getByText("You pay")).toBeTruthy();
      expect(expiredNote()).toBeNull();
    }
    expect(h.quotes()).toBeGreaterThan(3);
    expect(screen.getByRole("button", { name: /^Payment app/ }).textContent).toBe(app);
    expect(screen.getByRole("button", { name: "Hold to buy" }).getAttribute("aria-disabled")).toBe(
      "false",
    );
    expect(h.counts().signals).toBe(0);
    h.runtime.dispose();
  });
});

describe("Send to a payment app rails", () => {
  it("states own-account payout and estimates, and offers only proven rails", async () => {
    const clock: Clock = { t: RECORDED_AT };
    const port = recordedPort({ account: ACCOUNT, clock, makerRails: ["wise"] });
    renderRails(port, <RampRails direction="offramp" account={ACCOUNT} active />);
    const facts = screen.getByRole("region", { name: "Disclosures" }).textContent;
    expect(facts).toMatch(/The buyer sees your name and payment info/);
    expect(facts).toMatch(/Rates can change/);
    expect(facts).toMatch(/Transfers, amounts and addresses are public\./);

    typeAmount("25");
    await openRampPicker("Payment app");
    expect(choiceNames()).toEqual(["Wise"]);
    expect(blockedCard("Revolut").textContent).toMatch(/Not confirmed by Peer/);
    choiceNames();
    fireEvent.click(screen.getByRole("button", { name: "Wise" }));
    expect(screen.getByRole("note").textContent).toMatch(/Nothing sent yet/);
  });
});
