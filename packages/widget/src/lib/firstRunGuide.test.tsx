// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FirstRunGuide } from "../components/FirstRunGuide.js";
import { FIRST_RUN_GUIDE_PREFIX, guideHidden, guideSteps, hideGuide } from "./firstRunGuide.js";

const WALLET_A = "0x1111111111111111111111111111111111111111";
const WALLET_B = "0x2222222222222222222222222222222222222222";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("first-run guide progress", () => {
  it("derives its count and next step without storing progress", () => {
    expect(guideSteps({ connected: true, proven: false, swapped: true, received: true })).toEqual({
      done: 3,
      next: "prove",
      steps: [
        { id: "connect", done: true },
        { id: "prove", done: false },
        { id: "swap", done: true },
        { id: "receive", done: true },
      ],
    });
    expect(window.localStorage.length).toBe(0);
  });

  it("persists only one hidden flag per wallet and isolates another wallet", () => {
    expect(hideGuide(WALLET_A)).toBe(true);
    expect(guideHidden(WALLET_A.toUpperCase())).toBe(true);
    expect(guideHidden(WALLET_B)).toBe(false);
    expect(Object.keys(window.localStorage)).toEqual([
      `${FIRST_RUN_GUIDE_PREFIX}${WALLET_A.toLowerCase()}`,
    ]);
  });

  it("does not create an unscoped flag before a wallet connects", () => {
    expect(hideGuide(undefined)).toBe(false);
    expect(guideHidden(undefined)).toBe(false);
    expect(window.localStorage.length).toBe(0);
  });

  it("shows the guide and never crashes when storage is unavailable", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(guideHidden(WALLET_A)).toBe(false);
    expect(hideGuide(WALLET_A)).toBe(false);
  });
});

describe("FirstRunGuide", () => {
  const progress = { connected: true, proven: false, swapped: false, received: false };

  it("shows a compact help trigger only once a wallet supplies the persistence scope", () => {
    const disconnected = render(
      <FirstRunGuide
        address={undefined}
        progress={{ ...progress, connected: false }}
        stealth={false}
      />,
    );
    expect(disconnected.container.innerHTML).toBe("");
    disconnected.rerender(<FirstRunGuide address={WALLET_A} progress={progress} stealth={false} />);
    const trigger = screen.getByRole("button", {
      name: "First swap guide, 1 of 4 complete",
    });
    expect(trigger.textContent).toBe("");
    expect(trigger.querySelector(".first-run-guide__icon")).toBeTruthy();
  });

  it("uses the approved concise copy and opens Trust from its optional step", () => {
    const onOpenTrust = vi.fn();
    render(
      <FirstRunGuide address={WALLET_A} progress={progress} stealth onOpenTrust={onOpenTrust} />,
    );
    const trigger = screen.getByRole("button", {
      name: "First swap guide, 1 of 4 complete",
    });
    fireEvent.click(trigger);
    expect(screen.getByRole("heading", { name: "First swap" })).toBeTruthy();
    expect(screen.getByText("1 of 4 complete")).toBeTruthy();
    expect(screen.getByText("lower fee, 24h")).toBeTruthy();
    expect(screen.getByText("wallet asks 2 times")).toBeTruthy();
    expect(screen.getByText("claim it in Claim")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Prove trust/ }));
    expect(onOpenTrust).toHaveBeenCalledOnce();
    expect(screen.queryByRole("heading", { name: "First swap" })).toBeNull();
  });

  it("closes on Escape, returns focus, and does not persist a mere dismissal", () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    render(<FirstRunGuide address={WALLET_A} progress={progress} stealth={false} />);
    const trigger = screen.getByRole("button", { name: /First swap guide/ });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("heading", { name: "First swap" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(guideHidden(WALLET_A)).toBe(false);
  });

  it("hides after completion while keeping Done 4/4 for the current visit", () => {
    const complete = { connected: true, proven: true, swapped: true, received: true };
    const first = render(<FirstRunGuide address={WALLET_A} progress={complete} stealth={false} />);
    expect(
      screen.getByRole("button", { name: "First swap guide, 4 of 4 complete" }).textContent,
    ).toBe("");
    expect(guideHidden(WALLET_A)).toBe(true);
    first.unmount();
    const hidden = render(<FirstRunGuide address={WALLET_A} progress={complete} stealth={false} />);
    expect(hidden.container.innerHTML).toBe("");
    expect(screen.queryByRole("button", { name: /First swap guide/ })).toBeNull();
  });

  it("Hide guide persists immediately", () => {
    render(<FirstRunGuide address={WALLET_A} progress={progress} stealth={false} />);
    fireEvent.click(screen.getByRole("button", { name: /First swap guide/ }));
    fireEvent.click(screen.getByRole("button", { name: "Hide guide" }));
    expect(screen.queryByRole("button", { name: /First swap guide/ })).toBeNull();
    expect(guideHidden(WALLET_A)).toBe(true);
  });
});
