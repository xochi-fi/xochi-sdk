// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InfoTip } from "./InfoTip.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const setup = () => {
  const onOuterEscape = vi.fn();
  render(
    <div
      onKeyDown={(event) => {
        if (event.key === "Escape") onOuterEscape();
      }}
    >
      <button type="button">Before</button>
      <InfoTip label="About it">
        <p>The note</p>
      </InfoTip>
      <button type="button">After</button>
    </div>,
  );
  const icon = screen.getByRole("button", { name: "About it" });
  const note = () => document.querySelector<HTMLElement>(".cd-info-note");
  return { icon, note, onOuterEscape };
};

describe("InfoTip (WCAG 1.4.13)", () => {
  it("names the note only while it is open", () => {
    const { icon, note } = setup();
    expect(icon.getAttribute("aria-controls")).toBeNull();
    expect(icon.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(icon);
    expect(icon.getAttribute("aria-expanded")).toBe("true");
    expect(icon.getAttribute("aria-controls")).toBe(note()?.id);
    expect(icon.getAttribute("aria-describedby")).toBe(note()?.id);
  });

  it("closes on Escape from anywhere, and the Escape stops there", () => {
    const { icon, note, onOuterEscape } = setup();
    fireEvent.click(icon);
    // Focus elsewhere (or a click that never focused the icon, as Safari).
    screen.getByRole("button", { name: "Before" }).focus();
    fireEvent.keyDown(screen.getByRole("button", { name: "Before" }), { key: "Escape" });
    expect(note()).toBeNull();
    expect(onOuterEscape).not.toHaveBeenCalled();
    // Closed, Escape is the page's again.
    fireEvent.keyDown(icon, { key: "Escape" });
    expect(onOuterEscape).toHaveBeenCalledTimes(1);
  });

  it("closes when focus leaves the icon and the note, and on window blur", () => {
    const { icon, note } = setup();
    icon.focus();
    fireEvent.click(icon);
    fireEvent.focusOut(icon, { relatedTarget: screen.getByRole("button", { name: "After" }) });
    expect(note()).toBeNull();
    fireEvent.click(icon);
    expect(note()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(note()).toBeNull();
  });

  it("stays open when its own text is pressed, so the text can be selected", () => {
    const { icon, note } = setup();
    icon.focus();
    fireEvent.click(icon);
    const text = note()?.querySelector("p");
    if (!text) throw new Error("no note");
    // Chromium: a press on plain text moves focus from the (i) to nothing.
    fireEvent.pointerDown(text);
    fireEvent.focusOut(icon, { relatedTarget: null });
    expect(note()).not.toBeNull();
    // A later press elsewhere still closes it.
    fireEvent.pointerDown(screen.getByRole("button", { name: "After" }));
    expect(note()).toBeNull();
  });

  it("opens on a moving pointer, never on one resting where it appears", () => {
    const { icon, note } = setup();
    fireEvent.pointerEnter(icon, { pointerType: "mouse" });
    expect(note()).toBeNull();
    fireEvent.pointerMove(icon, { pointerType: "mouse" });
    expect(note()).not.toBeNull();
  });

  it("stays while the pointer moves onto the note, and closes after it leaves both", () => {
    vi.useFakeTimers();
    const { icon, note } = setup();
    fireEvent.pointerMove(icon, { pointerType: "mouse" });
    fireEvent.pointerLeave(icon, { pointerType: "mouse" });
    fireEvent.pointerEnter(note()!, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(note()).not.toBeNull();
    fireEvent.pointerLeave(note()!, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(note()).toBeNull();
  });
});
