// @vitest-environment jsdom
/**
 * Buy's payment step: Peer's rules in one line with the full list one tap
 * away (no checkbox), the rail's payment link where it has one, and an
 * in-widget cancel of an unpaid intent.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BuyOnramp } from "./BuyOnramp.js";
import { buyerHarness } from "../../test/buyerPort.js";
import type { PeerOnrampRuntime } from "./onramp.js";
import { peerPaymentGuide } from "./paymentGuide.js";

const runtimes: PeerOnrampRuntime[] = [];
afterEach(() => {
  cleanup();
  for (const runtime of runtimes.splice(0)) runtime.dispose();
});

async function atPaymentStep() {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  fireEvent.click(await screen.findByRole("button", { name: "Hold to buy" }));
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  return h;
}

describe("Peer payment guide", () => {
  it("names the exact amount, the currency and the rail's exclusions", () => {
    const guide = peerPaymentGuide("revolut", "3.415765 USD", "mfdroo");
    expect(guide.summary).toBe("Your own Revolut account, one payment, USD only.");
    const texts = guide.rules.map((rule) => rule.text);
    expect(texts).toContain("Send exactly 3.415765 USD in a single payment, in USD.");
    expect(texts).toContain(
      "Don't convert currency: a payment in another currency is penalized 3%.",
    );
    expect(texts).toContain("Don't pay from a Revolut Business account.");
    expect(texts).toContain("Don't pay from a joint or shared Revolut account.");
    expect(guide.rules.filter((rule) => rule.kind === "dont").length).toBeGreaterThanOrEqual(5);
    expect(guide.link).toBe("https://revolut.me/mfdroo");
  });

  it("links only a plain Revolut handle, and no rail without a known link", () => {
    expect(peerPaymentGuide("revolut", "1 USD", "a/b?c").link).toBeUndefined();
    expect(peerPaymentGuide("wise", "1 USD", "someone").link).toBeUndefined();
    // Every rail keeps the shared rules.
    expect(peerPaymentGuide("wise", "1 USD", "someone").rules.map((r) => r.text)).toContain(
      "Send exactly 1 USD in a single payment, in USD.",
    );
    // Revolut's balance and currency-penalty rules stay Revolut's: Zelle has no balance.
    const zelle = peerPaymentGuide("zelle", "1 USD", "a@b.c")
      .rules.map((r) => r.text)
      .join(" ");
    expect(zelle).not.toMatch(/balance|penaliz/);
  });
});

describe("Buy's payment step", () => {
  it("shows the rules in one line with the list behind its info button, and no checkbox", async () => {
    await atPaymentStep();
    expect(screen.getByText(/^Your own Wise account, one payment, USD only\./)).toBeTruthy();
    // The no-refund warning stays visible, not only behind the info button.
    expect(screen.getByText(/, or no refund\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Payment rules" })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    // Wise has no confirmed payment link: none is offered.
    expect(screen.queryByRole("link", { name: /^Open in/ })).toBeNull();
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
    expect(await screen.findByRole("heading", { name: "Cancelling" })).toBeTruthy();
    expect(screen.queryByText(/^Pay exactly/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Capture payment in Peer" })).toBeNull();
    prompt.refuse();
    await screen.findByText("Not cancelled.");
    expect(await screen.findByText(/^Pay exactly/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Pay" })).toBeTruthy();
    expect(h.cancels()).toBe(0);
  });

  it("cancels an unpaid intent from the widget, once, and closes the purchase", async () => {
    const h = await atPaymentStep();
    // First press only asks: nothing is sent.
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(h.cancels()).toBe(0);
    const confirm = screen.getByRole("button", { name: "Yes, cancel" });
    expect(confirm.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText("Only if you haven’t paid.")).toBeTruthy();
    fireEvent.click(confirm);
    await screen.findByText("Order cancelled. Don’t pay.");
    expect(h.cancels()).toBe(1);
    expect(screen.queryByRole("button", { name: "Capture payment in Peer" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Cancel order|Yes, cancel/ })).toBeNull();
    expect(screen.queryByText(/^Pay exactly/)).toBeNull();
    // Closed for good: a status read does not revive it.
    const id = h.preview.operation_id;
    expect((await h.runtime.provider.status(id)).peer.state).toBe("failed");
    expect(h.runtime.cancelled(id)).toBe(true);
    expect(h.runtime.canCancel(id)).toBe(false);
  });
});
