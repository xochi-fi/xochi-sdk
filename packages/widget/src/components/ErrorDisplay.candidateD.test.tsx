// @vitest-environment jsdom

/**
 * Candidate D's message for a failed quote: "Try again" is on the button, so no
 * line repeats it; the retry is the main button's or the box's, never both; a
 * screen reader hears the failure and its wait once, not each second.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { LookContext } from "../hooks/useLook.js";
import { ErrorDisplay } from "./ErrorDisplay.js";

const NOW = 1_800_000_000;
beforeEach(() => void vi.useFakeTimers({ now: NOW * 1000 }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const box = (props: ComponentProps<typeof ErrorDisplay>, look = "candidate-d") => (
  <LookContext value={look as "candidate-d"}>
    <ErrorDisplay onRetry={() => {}} quoteFailure {...props} />
  </LookContext>
);
const said = () => screen.getByRole("status").textContent;
const shown = () => document.querySelector(".error-text")?.textContent;
const wait = { code: 429, message: "slow down", retryAfter: NOW + 12 };

describe("Candidate D's failure message", () => {
  it.each([
    [{ code: 500, message: "x" }, "Server error"],
    ["Failed to fetch", "Connection problem"],
    ["Solver temporarily unavailable", "Temporarily busy"],
    ["quote expired", "Quote expired"],
  ])("leaves the retry to the button: %j", (error, title) => {
    render(box({ error }));
    expect(shown()).toBe(title);
    expect(screen.getByRole("button").textContent).toBe("Retry");
    cleanup();
    render(box({ error }, "classic"));
    expect(shown()).not.toBe(title);
  });

  it("still says to sign in again, which the button does not", () => {
    render(box({ error: { code: 401, message: "x" } }));
    expect(shown()).toBe("Authorization failedSign in again.");
  });

  it("says what an unsupported route takes, without a title over it", () => {
    render(box({ error: "unsupported_chain: x", originTokens: ["USDC"] }));
    expect(shown()).not.toContain("Route not supported");
    expect(shown()).toContain("USDC");
  });

  it("draws no retry or wait where the main button has them", () => {
    render(box({ error: wait, retryBelow: true }));
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("timer")).toBeNull();
    expect(said()).toBe("Too many requests Retry in 12s");
  });

  it("says the failure and its wait once, then the retry", () => {
    const view = render(box({ error: null }));
    // There before the failure, or a screen reader misses it.
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    const heard: string[] = [];
    const watch = new MutationObserver(() => heard.push(region.textContent ?? ""));
    watch.observe(region, { childList: true, characterData: true, subtree: true });
    view.rerender(box({ error: wait }));
    expect(screen.getByRole("status")).toBe(region);
    expect(region.contains(screen.getByRole("timer"))).toBe(false);
    for (let second = 0; second < 13; second += 1) {
      act(() => vi.advanceTimersByTime(1000));
      const text = region.textContent ?? "";
      if (heard.at(-1) !== text) heard.push(text);
    }
    watch.disconnect();
    expect([...new Set(heard)]).toEqual(["Too many requests Retry in 12s", "Retry"]);
    expect(screen.getByRole<HTMLButtonElement>("button").disabled).toBe(false);
  });
});
