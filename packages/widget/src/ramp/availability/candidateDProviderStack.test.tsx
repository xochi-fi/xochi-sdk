// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { configureWidget } from "../../config.js";
import { applyLook } from "../../look.js";
import { frameExtent } from "../../lib/frameExtent.js";
import { RailPicker } from "./RailTiles.js";
import type { RailCard } from "./model.js";
import { expandUnavailableApps } from "../../test/openRampPicker.js";
import { apiStub, renderTrade, TEST_ACCOUNT } from "../../pages/trade/harness.js";
import { memoryOfframpPort } from "../../test/offrampPort.js";
import { PaymentAppSend } from "../offramp/PaymentAppSend.js";
import { OfframpPortContext } from "../offramp/port.js";

configureWidget({
  apiUrl: "https://api.xochi.fi",
  peerEnvironment: "staging",
  look: "candidate-d",
  solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
  depositAttestationSigner: "",
});

afterEach(() => {
  cleanup();
  applyLook("classic");
});

const blocked = (
  id: string,
  name: string,
  state: "temporarily_unavailable" | "not_supported",
): RailCard => ({
  id,
  name,
  state,
  selectable: false,
  status: state === "temporarily_unavailable" ? "Unavailable" : "Not supported",
  reason: state === "temporarily_unavailable" ? "No liquidity right now" : "Not for this amount",
  next: "Try another amount",
  needs: [],
});

describe("Candidate D payment-provider stack", () => {
  it("reports and clears a route sheet extent in a narrow frame without losing focus", async () => {
    applyLook("candidate-d");
    const box = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        const height = this.classList.contains("prefs-overlay")
          ? 360
          : this.classList.contains("prefs-sheet")
            ? 448
            : this.classList.contains("prefs-header")
              ? 44
              : this.classList.contains("prefs-list")
                ? 360
                : 0;
        const top = this.classList.contains("prefs-sheet") ? 16 : 0;
        return new DOMRect(0, top, 440, height);
      });
    try {
      render(<RailPicker title="Payment app" guest unavailable={[]} />);
      const trigger = screen.getByRole("button", { name: /^Payment app:/ });
      trigger.focus();
      fireEvent.click(trigger);

      expect(frameExtent()).toBe(420);
      const close = screen.getByRole("button", { name: "Close" });
      await waitFor(() => expect(document.activeElement).toBe(close));

      fireEvent.click(close);
      await waitFor(() => expect(frameExtent()).toBe(0));
      expect(document.activeElement).toBe(trigger);
    } finally {
      box.mockRestore();
    }
  });

  it("reveals the concrete catalog on focus, hover, and click without offering a guest rail", () => {
    applyLook("candidate-d");
    render(<RailPicker title="Payment app" guest unavailable={[]} />);

    const trigger = screen.getByRole("button", { name: /^Payment app: Venmo, Revolut/ });
    fireEvent.focus(trigger);
    let preview = screen.getByRole("tooltip");
    expect(trigger.textContent).toContain("Connect first");
    expect(preview.textContent).toContain("14 supported");
    expect(preview.textContent).toMatch(/Venmo, Revolut, Wise/);
    expect(preview.textContent).toMatch(/Connect to check offers/);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.blur(trigger);
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });
    preview = screen.getByRole("tooltip");
    expect(preview.textContent).toContain("Alipay");

    fireEvent.click(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();
    const dialog = screen.getByRole("dialog", { name: "Payment app" });
    const catalog = within(dialog).getByRole("region", { name: "Supported apps" });
    expect(within(catalog).getAllByRole("listitem")).toHaveLength(14);
    expect(within(catalog).getByText("Venmo")).toBeTruthy();
    expect(within(catalog).queryByRole("button", { name: "Venmo" })).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(trigger);
  });

  it("names only the Cash out apps that pay the chosen currency before any is read", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(
      <OfframpPortContext value={memoryOfframpPort({ account: TEST_ACCOUNT })}>
        <PaymentAppSend active />
      </OfframpPortContext>,
      { connected: true },
    );
    const named = () =>
      screen
        .getByRole("button", { name: /^Payout app/ })
        .getAttribute("aria-label")!
        .split(/: |\./)[1];
    expect(named()).toBe("Venmo, Revolut, Wise, Zelle, Cash App, Chime, X Money");
    fireEvent.change(screen.getByLabelText("Receive in"), { target: { value: "EUR" } });
    expect(named()).toBe("Revolut, Wise");
    vi.unstubAllGlobals();
  });

  it("summarizes live no-offer cards and keeps their real reasons in the dialog", () => {
    applyLook("candidate-d");
    const cards = [
      blocked("venmo", "Venmo", "temporarily_unavailable"),
      blocked("upi", "UPI", "not_supported"),
    ];
    render(
      <RailPicker
        title="Payment app"
        cards={cards}
        availability="No payment apps for this amount"
        unavailable={cards}
      />,
    );

    const trigger = screen.getByRole("button", { name: /^Payment app: Venmo, UPI/ });
    fireEvent.focus(trigger);
    const preview = screen.getByRole("tooltip");
    expect(preview.textContent).toMatch(/No payment apps for this amount/);

    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Payment app" });
    expect(within(dialog).queryByRole("region", { name: "Supported apps" })).toBeNull();
    // Collapsed, so a long list never makes the sheet scroll.
    const group = dialog.querySelector<HTMLDetailsElement>(".ramp-picker__unavailable")!;
    expect(group.open).toBe(false);
    expect(group.querySelector("summary")?.textContent).toBe("Not available yet");
    // The row states its counts; no "+N" logo badge competes with them.
    expect(trigger.querySelector(".ramp-provider-stack__more")).toBeNull();
    expandUnavailableApps(dialog);
    const unavailable = dialog.querySelector<HTMLElement>(".ramp-unavailable")!;
    expect(within(unavailable).getByRole("img", { name: "Venmo" })).toBeTruthy();
    expect(within(unavailable).getByText("UPI")).toBeTruthy();
    // Readable without a pointer to hover: not a title, not screen-reader text.
    for (const reason of [/No liquidity right now/, /Not for this amount/])
      expect(within(unavailable).getByText(reason).className).toBe("ramp-unavailable__reason");
  });

  it("keeps an expired result distinct when there are no per-app rows to show", () => {
    applyLook("candidate-d");
    const expired: RailCard = {
      id: "wise",
      name: "Wise",
      state: "expired",
      selectable: false,
      status: "Expired",
      reason: "Offer expired",
      next: "Check again",
      needs: [],
    };
    render(
      <RailPicker
        title="Payment app"
        cards={[expired]}
        availability="Offers expired"
        unavailable={[]}
      />,
    );

    const trigger = screen.getByRole("button", { name: /^Payment app: Wise/ });
    fireEvent.click(trigger);
    const catalog = within(screen.getByRole("dialog", { name: "Payment app" })).getByRole(
      "region",
      { name: "Supported apps" },
    );
    expect(catalog.textContent).toMatch(/^Offers expired\./);
    expect(within(catalog).getAllByRole("listitem")).toHaveLength(14);
  });
});
