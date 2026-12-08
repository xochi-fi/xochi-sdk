// @vitest-environment jsdom

/**
 * The Candidate D swap card (`look: "candidate-d"`; `candidateDSwap.tsx`),
 * on the real SwapPanel: the settlement radio group (arrows, Home, End, one
 * tab stop, off options skipped), Market alone (D2), the wallet chip and
 * Disconnect, and the card foot's notes (icon and words, the warnings
 * announced) with Balance and All. Classic keeps its markup.
 * Layout and tap targets: candidateDSwap.browser.test.tsx.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { QuoteResponseSchema } from "@xochi/client";
import { quoteWire } from "../../test/intentHarness.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { CdNote, radioKeyDown, radioProps } from "./candidateDSwap.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/intent/quote": {
        body: QuoteResponseSchema.parse(quoteWire({ to_amount: "19900000", cost_bps: 22 })),
      },
    }),
  );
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

const payCard = (): HTMLElement => payAmount().closest(".input-group") as HTMLElement;

describe("Candidate D settlement radio group", () => {
  /** Three options, the middle one off, as the panel builds them. */
  function Group({ disabled = [false, true, false] }: { disabled?: boolean[] }) {
    const [chosen, setChosen] = useState(0);
    const options = ["Public", "Stealth", "Shielded"].map((_, index) => ({
      checked: chosen === index,
      disabled: disabled[index] ?? false,
      select: () => setChosen(index),
    }));
    return (
      <div role="radiogroup" aria-label="Settlement" onKeyDown={(e) => radioKeyDown(e, options)}>
        {["Public", "Stealth", "Shielded"].map((name, index) => (
          <button
            key={name}
            type="button"
            disabled={options[index]?.disabled}
            onClick={() => setChosen(index)}
            {...radioProps(true, options, index)}
          >
            {name}
          </button>
        ))}
      </div>
    );
  }

  const radio = (name: string) => screen.getByRole("radio", { name });
  const checked = () =>
    screen.getAllByRole("radio").find((r) => r.getAttribute("aria-checked") === "true")
      ?.textContent;

  it("moves and chooses with arrows, Home and End, skipping off options", () => {
    render(<Group />);
    expect(screen.getAllByRole("radio").map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    radio("Public").focus();
    fireEvent.keyDown(radio("Public"), { key: "ArrowRight" });
    expect(checked()).toBe("Shielded");
    expect(document.activeElement).toBe(radio("Shielded"));
    fireEvent.keyDown(radio("Shielded"), { key: "ArrowRight" });
    expect(checked()).toBe("Public");
    fireEvent.keyDown(radio("Public"), { key: "ArrowLeft" });
    expect(checked()).toBe("Shielded");
    fireEvent.keyDown(radio("Shielded"), { key: "Home" });
    expect(checked()).toBe("Public");
    fireEvent.keyDown(radio("Public"), { key: "End" });
    expect(checked()).toBe("Shielded");
    expect(screen.getAllByRole("radio").map((r) => r.tabIndex)).toEqual([-1, -1, 0]);
  });

  it("keeps classic's toggle buttons outside the look", () => {
    const options = [{ checked: true, disabled: false, select: () => undefined }];
    expect(radioProps(false, options, 0)).toEqual({ "aria-pressed": true });
  });
});

describe("Candidate D notes", () => {
  it("says each note in words beside its icon", () => {
    const { container } = render(
      <>
        <CdNote kind="limits" />
        <CdNote kind="balance" />
        <CdNote kind="quote" seconds={12} />
        <CdNote kind="quote" seconds={0} />
      </>,
    );
    const notes = Array.from(container.querySelectorAll(".cd-note"));
    expect(notes.map((n) => n.textContent)).toEqual([
      "Outside limits",
      "Exceeds balance",
      "New quote in 12s",
      "Updating the quote",
    ]);
    for (const note of notes) expect(note.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  });
});

describe("Candidate D swap card", () => {
  it("makes settlement a radio group with one tab stop, and shows Market alone", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />);
    const group = screen.getByRole("radiogroup", { name: "Settlement privacy" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.textContent?.trim())).toEqual(["Public", "Stealth", "Shielded"]);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(radios.filter((r) => r.tabIndex === 0)).toHaveLength(1);
    // Arrows only ever land on an option that is on.
    radios[0]?.focus();
    fireEvent.keyDown(radios[0] as HTMLElement, { key: "ArrowLeft" });
    const focused = document.activeElement as HTMLButtonElement;
    expect(focused.getAttribute("role")).toBe("radio");
    expect(focused.disabled).toBe(false);

    const order = screen.getByRole("group", { name: "Order" });
    expect(order.textContent).toBe("Market");
    expect(screen.queryByText(/limit/i)).toBeNull();
  });

  it("shows the wallet in Pay, and Disconnect disconnects", async () => {
    await renderTrade(<SwapPanel look="candidate-d" walletChip />, { connected: true });
    const card = within(payCard());
    expect(card.getByRole("button", { name: /^Wallet 0x/ })).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Disconnect wallet" }));
    await waitFor(
      () => expect(screen.queryByRole("button", { name: "Disconnect wallet" })).toBeNull(),
      WAIT,
    );
  });

  it("leaves the wallet out when the host owns it", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true });
    expect(screen.queryByRole("button", { name: "Disconnect wallet" })).toBeNull();
  });

  it("notes Exceeds balance in words, announced, beside Balance and All", async () => {
    await renderTrade(<SwapPanel look="candidate-d" />, {
      connected: true,
      tokenBalance: 2_619_999n,
    });
    const foot = payCard().querySelector(".cd-card-foot") as HTMLElement;
    expect(within(foot).getByRole("status").textContent).toBe("");
    fireEvent.change(payAmount(), { target: { value: "20" } });
    await waitFor(
      () => expect(within(foot).getByRole("status").textContent).toBe("Exceeds balance"),
      WAIT,
    );
    const note = foot.querySelector(".cd-note") as HTMLElement;
    expect(note.textContent).toBe("Exceeds balance");
    expect(note.dataset.tone).toBe("warn");
    expect(note.querySelector("svg")).not.toBeNull();
    expect(foot.querySelector(".cd-balance")?.textContent).toBe("Balance 2.61 USDC");
    const all = within(foot).getByRole("button", { name: "Use entire balance: 2.61 USDC" });
    expect(all.textContent).toBe("All");
    // One balance per card: the header keeps none in this look.
    expect(payCard().querySelectorAll(".balance-display")).toHaveLength(1);
    fireEvent.click(all);
    await waitFor(() => expect(payAmount().value).toBe("2.619999"), WAIT);
    await waitFor(() => expect(within(foot).getByRole("status").textContent).toBe(""), WAIT);
  });

  it("keeps classic's markup without the look", async () => {
    await renderTrade(<SwapPanel walletChip />, {
      connected: true,
      tokenBalance: 2_619_999n,
    });
    expect(screen.queryByRole("radiogroup")).toBeNull();
    const group = screen.getByRole("group", { name: "Settlement privacy" });
    expect(within(group).getByRole("button", { name: "Public" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.queryByRole("group", { name: "Order" })).toBeNull();
    expect(document.querySelector(".cd-card-foot, .cd-wallet, .cd-note")).toBeNull();
    await waitFor(
      () =>
        expect(document.querySelector(".balance-display")?.textContent).toMatch(
          /^Balance: 2\.61 USDC\s*Max$/,
        ),
      WAIT,
    );
  });
});
