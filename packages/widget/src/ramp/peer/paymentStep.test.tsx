// @vitest-environment jsdom
/**
 * Buy's payment step: Peer's rules in one line with the full list one tap
 * away (no checkbox), the rail's payment link where it has one, and an
 * in-widget cancel of an unpaid intent.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BuyOnramp } from "./BuyOnramp.js";
import { STATUS_CHECK_MS } from "./OnrampSteps.js";
import { buyerHarness } from "../../test/buyerPort.js";
import { READINESS_FRESH_MS, type PeerOnrampRuntime } from "./onramp.js";
import { peerPayable, peerPaymentGuide } from "./paymentGuide.js";
import type { XochiWidgetEvent } from "@xochi/widget-lib";
import { createRampEmitter } from "../../lib/rampLifecycle.js";
import { getRampSummary } from "../recovery/summaries.js";
import { formatUnits } from "viem";

const runtimes: PeerOnrampRuntime[] = [];
afterEach(() => {
  cleanup();
  for (const runtime of runtimes.splice(0)) runtime.dispose();
});

/** What the host heard: ramp events and failure reports. */
let events: XochiWidgetEvent[] = [];

async function atPaymentStep(rail?: string) {
  const h = await buyerHarness(Date.now(), undefined, undefined, rail);
  runtimes.push(h.runtime);
  events = [];
  const makeEmitter: typeof createRampEmitter = (direction) =>
    createRampEmitter(direction, { emit: (event) => void events.push(event) });
  render(
    <BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} makeEmitter={makeEmitter} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Hold to buy" }));
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  return h;
}

describe("Peer payment guide", () => {
  const guideFor = (rail: string, pay: string, handle: string) => {
    const guide = peerPaymentGuide(rail, pay, handle);
    if (!guide) throw new Error(`no guide for ${pay}`);
    return guide;
  };

  it("names the amount to send, the currency and the rail's exclusions", () => {
    const guide = guideFor("revolut", "3.415765 USD", "mfdroo");
    expect([guide.amount, guide.currency]).toEqual(["3.42", "USD"]);
    const texts = guide.rules.map((rule) => rule.text);
    expect(texts).toContain("Exactly 3.42 USD, in one payment, in USD.");
    expect(texts).toContain("No currency conversion: Peer deducts 3%.");
    expect(texts).toContain("No Business, Kids & Teens, joint or shared account.");
    expect(guide.rules.filter((rule) => rule.kind === "dont").length).toBeGreaterThanOrEqual(4);
  });

  // revolut.me prefills its form from `amount` (minor units) and `currency`;
  // without them it opens in the payee's base currency (an SGD payee, live).
  it.each([
    ["3.09119 USD", "3.10", "https://revolut.me/mfdroo?amount=310&currency=USD"],
    ["4.2 SGD", "4.20", "https://revolut.me/mfdroo?amount=420&currency=SGD"],
    ["12.000001 CAD", "12.01", "https://revolut.me/mfdroo?amount=1201&currency=CAD"],
    ["25 EUR", "25.00", "https://revolut.me/mfdroo?amount=2500&currency=EUR"],
    ["500.5 JPY", "501", "https://revolut.me/mfdroo?amount=501&currency=JPY"],
  ])("prefills %s in the Revolut link as %s", (pay, amount, link) => {
    const guide = guideFor("revolut", pay, "mfdroo");
    expect(guide.amount).toBe(amount);
    expect(guide.currency).toBe(pay.slice(-3));
    expect(guide.link).toBe(link);
  });

  it("rounds up to the currency's minor unit, never down", () => {
    expect(peerPayable("3.09 USD")).toMatchObject({ amount: "3.09", minor: 309n });
    expect(peerPayable("3.090001 USD")).toMatchObject({ amount: "3.10", minor: 310n });
    expect(peerPayable("0.001 USD")).toMatchObject({ amount: "0.01", minor: 1n });
    expect(peerPayable("7 JPY")).toMatchObject({ amount: "7", minor: 7n, digits: 0 });
    expect(peerPayable("3.09 usd")).toBeUndefined();
    expect(peerPayable("-1 USD")).toBeUndefined();
    expect(peerPaymentGuide("revolut", "abc", "mfdroo")).toBeUndefined();
  });

  it("links only a plain Revolut handle, and no rail without a known link", () => {
    expect(guideFor("revolut", "1 USD", "a/b?c").link).toBeUndefined();
    expect(guideFor("wise", "1 USD", "someone").link).toBeUndefined();
    // Every rail keeps the shared rules.
    expect(guideFor("wise", "1 USD", "someone").rules.map((r) => r.text)).toContain(
      "Exactly 1.00 USD, in one payment, in USD.",
    );
    // Revolut's balance and currency-penalty rules stay Revolut's: Zelle has no balance.
    const zelle = guideFor("zelle", "1 USD", "a@b.c")
      .rules.map((r) => r.text)
      .join(" ");
    expect(zelle).not.toMatch(/balance|3%/);
  });
});

describe("Buy's payment step", () => {
  it("shows the rules in one line with the list behind its info button, and no checkbox", async () => {
    await atPaymentStep();
    // The currency and the no-refund warning stay visible, in one line.
    expect(screen.getByText("USD only. Late: no refund.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Payment rules" })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    // Wise has no confirmed payment link: none is offered.
    expect(screen.queryByRole("link", { name: /^Open in/ })).toBeNull();
  });

  it("shows the amount to send in its currency, with a copy button and the currency warning", async () => {
    const h = await atPaymentStep("revolut");
    const payable = peerPayable(`${formatUnits(BigInt(h.preview.pay.atomic), 6)} USD`)!;
    expect(screen.getByText(`${payable.amount} USD`)).toBeTruthy();
    expect(screen.getByRole("button", { name: `Copy amount ${payable.amount}` })).toBeTruthy();
    expect(screen.getByText("USD only. No card. Late: no refund.")).toBeTruthy();
    // The QR code is its own visible button beside the link.
    expect(screen.getByRole("button", { name: "Payment QR code" })).toBeTruthy();
    // The step names the same payable amount, never the provider's six decimals.
    expect(screen.getAllByText(`Pay exactly ${payable.amount} USD`).length).toBeGreaterThan(0);
    const link = screen.getByRole("link", { name: "Open in Revolut" }) as HTMLAnchorElement;
    expect(link.href).toBe(
      `https://revolut.me/${h.privateRecipient}?amount=${payable.minor}&currency=USD`,
    );
  });

  it("says why no payment matched, lets the buyer pick theirs, and links Peer support", async () => {
    const h = await atPaymentStep("revolut");
    fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
    const message = h.goodCapture();
    Object.assign(message.metadata[0], { currency: "SGD", amount: "-309", state: "COMPLETED" });
    act(() => h.extension.deliver(message));
    await screen.findByText("Pick your payment");
    expect(screen.getByText("Paid in SGD, not USD.")).toBeTruthy();
    const support = screen.getByRole("link", { name: "Email Peer support" }) as HTMLAnchorElement;
    expect(support.href).toMatch(/^mailto:support@peer\.xyz\?subject=/);
    expect(decodeURIComponent(support.href)).toContain(
      `https://app.peer.xyz/explorer/buy/${h.privateHash}`,
    );
    expect(decodeURIComponent(support.href)).toContain("Issue: Paid in SGD, not USD.");
    expect(screen.getByRole("button", { name: "Capture again" })).toBeTruthy();
    // The pick is the consent: confirming it in the wallet follows at once.
    fireEvent.click(screen.getByRole("button", { name: /^3\.09 SGD/ }));
    await waitFor(() => expect(h.counts().fulfills).toBe(1));
  });

  it("checks Peer again when its readiness went stale while the buyer paid", async () => {
    const h = await atPaymentStep("revolut");
    // Paying took a while: the last check is older than READINESS_FRESH_MS.
    h.clock.now += READINESS_FRESH_MS + 1;
    fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
    expect(h.extension.opens).toBe(0);
    await screen.findByText("Peer ready. Press Capture again.");
    fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
    expect(h.extension.opens).toBe(1);
    // While Peer is open, the step says where the buyer goes next.
    expect(await screen.findByText("Sign in to Revolut in the tab Peer opened.")).toBeTruthy();
  });

  it("says what the extension needs when the buyer comes back to the tab, and fixes it", async () => {
    const h = await atPaymentStep("revolut");
    h.extension.state = "needs_connection";
    // Coming back to the tab checks again, before the buyer presses anything.
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(await screen.findByText("Peer extension not connected. Connect it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
    expect(h.extension.opens).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Connect Peer extension" }));
    await screen.findByText("Peer ready.");
    expect(screen.queryByText("Peer extension not connected. Connect it.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
    expect(h.extension.opens).toBe(1);
  });

  it("ends a capture the extension could not run at once, with Capture again", async () => {
    const h = await atPaymentStep("revolut");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
      expect(h.extension.opens).toBe(1);
      // What PeerAuth sends when it cannot start (another request open, tab closed).
      act(() =>
        h.extension.deliver({
          platform: "revolut",
          requestId: "",
          expiresAt: Date.now(),
          metadata: [],
          errorMessage: "Another Peer request is in progress.",
        }),
      );
      expect(await screen.findByText("Peer couldn’t read Revolut.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Capture again" }));
      expect(h.extension.opens).toBe(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("never guesses a Revolut payment's place in the history", async () => {
    const h = await atPaymentStep("revolut");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
      // An older host's bridge dropped originalIndex: the row cannot be proved.
      const message = h.goodCapture();
      delete (message.metadata[0] as { originalIndex?: number }).originalIndex;
      act(() => h.extension.deliver(message));
      await waitFor(() =>
        expect(warn).toHaveBeenCalledWith(
          "[xochi-widget] Peer capture: no matching payment",
          expect.stringContaining('"no_index":1'),
        ),
      );
      expect(h.counts().fulfills).toBe(0);
      // Said at once, with the way to try again: never "no payment found".
      expect(await screen.findByText("This page can’t verify Revolut payments yet.")).toBeTruthy();
      expect(screen.queryByText(/No .* payment found/)).toBeNull();
      expect(screen.getByRole("button", { name: "Capture again" })).toBeTruthy();
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    ["finished in Peer's app", "paid", "25 USDC bought"],
    ["closed in Peer's app", "closed", "Cancelled or expired"],
  ] as const)(
    "settles an order %s on Check status, without the buyer paying here",
    async (_name, outcome, label) => {
      const h = await atPaymentStep("revolut");
      h.setPayout(outcome);
      fireEvent.click(screen.getByRole("button", { name: "Check status" }));
      expect((await screen.findAllByText(label)).length).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: "Capture payment in Peer" })).toBeNull();
      expect(h.counts().fulfills).toBe(0);
    },
  );

  it("settles an order finished in Peer's app while the page stays open, with no press", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const h = await atPaymentStep("revolut");
      h.setPayout("paid");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STATUS_CHECK_MS);
      });
      expect((await screen.findAllByText("25 USDC bought")).length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an order the buyer may have paid unconfirmed past its expiry, never expired", async () => {
    const h = await atPaymentStep("revolut");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // A capture was opened and found nothing: the buyer may have paid.
      fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
      act(() =>
        h.extension.deliver({
          platform: "revolut",
          requestId: "",
          expiresAt: Date.now(),
          metadata: [],
          errorMessage: "closed",
        }),
      );
      await screen.findByRole("button", { name: "Capture again" });
      h.clock.now += 24 * 3_600_000;
      fireEvent.click(screen.getByRole("button", { name: "Check status" }));
      expect((await screen.findAllByText("Payment unconfirmed")).length).toBeGreaterThan(0);
      expect(screen.queryByText("Cancelled or expired")).toBeNull();
      expect(screen.queryByRole("button", { name: /^Capture/ })).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it("ends an order still open past its expiry, never back to paying", async () => {
    const h = await atPaymentStep("revolut");
    h.clock.now += 24 * 3_600_000;
    fireEvent.click(screen.getByRole("button", { name: "Check status" }));
    expect((await screen.findAllByText("Cancelled or expired")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Capture payment in Peer" })).toBeNull();
  });

  it("never leaves the buyer stuck on Pick your payment: back to the payment details", async () => {
    const h = await atPaymentStep("revolut");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
      // Only older payments listed (the new one still pending in Revolut).
      const message = h.goodCapture();
      Object.assign(message.metadata[0], {
        recipient: "and7080",
        amount: "-342",
        state: "COMPLETED",
        date: new Date(h.clock.now - 86_400_000).toISOString(),
      });
      act(() => h.extension.deliver(message));
      expect(
        await screen.findByText(
          "No payment since this order. Pending in Revolut? Capture again once it’s done.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/Paid to another account/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Payment details" }));
      // The amount and account to pay, and Capture, are back.
      expect(await screen.findByRole("button", { name: "Capture payment in Peer" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Copy account" })).toBeTruthy();
      // The buyer may already have paid (pending in the app): never invite a second payment.
      expect(screen.getByText("Paid already? Don’t pay again. Capture it in Peer.")).toBeTruthy();
    } finally {
      warn.mockRestore();
    }
  });

  it("disarms an armed cancel when the buyer comes back from the payment app", async () => {
    await atPaymentStep();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(screen.getByRole("button", { name: "Yes, cancel" })).toBeTruthy();
    fireEvent(window, new Event("focus"));
    expect(await screen.findByRole("button", { name: "Cancel order" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes, cancel" })).toBeNull();
  });

  it("hides the payment instructions from the wallet prompt on, and restores them on a no", async () => {
    const h = await atPaymentStep();
    const prompt = h.holdCancel();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, cancel" }));
    expect(await screen.findByText("Cancel sent")).toBeTruthy();
    expect(screen.queryByText(/^Pay exactly/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Capture payment in Peer" })).toBeNull();
    prompt.refuse();
    await screen.findByText("Not cancelled.");
    expect(await screen.findByText(/^Pay exactly/)).toBeTruthy();
    expect(screen.queryByText("Cancel sent")).toBeNull();
    expect(h.cancels()).toBe(0);
  });

  it("cancels an unpaid intent from the widget, once, and closes the purchase", async () => {
    const h = await atPaymentStep();
    // First press only asks: nothing is sent.
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(h.cancels()).toBe(0);
    const confirm = screen.getByRole("button", { name: "Yes, cancel" });
    expect(confirm.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText("Only if you haven’t paid, in any currency.")).toBeTruthy();
    fireEvent.click(confirm);
    await screen.findByText("Order cancelled");
    expect(h.cancels()).toBe(1);
    expect(screen.queryByRole("button", { name: "Capture payment in Peer" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Cancel order|Yes, cancel/ })).toBeNull();
    expect(screen.queryByText(/^Pay exactly/)).toBeNull();
    // Closed for good: a status read does not revive it.
    const id = h.preview.operation_id;
    expect((await h.runtime.provider.status(id)).peer.state).toBe("failed");
    expect(h.runtime.cancelled(id)).toBe(true);
    expect(h.runtime.canCancel(id)).toBe(false);
    // The host hears a cancel, never a failure, and Activity says Cancelled.
    expect(events.at(-1)).toMatchObject({ name: "ramp:terminal", outcome: "cancelled" });
    expect(events.some((event) => event.name === "diag:failure")).toBe(false);
    expect(getRampSummary(id)).toMatchObject({ cancelled: true, terminal: true });
  });
});
