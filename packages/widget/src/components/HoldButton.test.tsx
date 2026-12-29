// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HOLD_MS, HoldButton } from "./HoldButton.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup(props: Partial<Parameters<typeof HoldButton>[0]> = {}) {
  const onConfirm = vi.fn();
  render(<HoldButton label="Hold to buy" onConfirm={onConfirm} {...props} />);
  return { onConfirm, button: screen.getByRole("button", { name: "Hold to buy" }) };
}

it("confirms once a pointer is held for the whole hold, never on a tap", () => {
  const { onConfirm, button } = setup();
  fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(HOLD_MS - 1));
  fireEvent.pointerUp(button, { pointerId: 1 });
  fireEvent.click(button);
  expect(onConfirm).not.toHaveBeenCalled();

  fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
  expect(button.textContent).toBe("Keep holding…");
  act(() => vi.advanceTimersByTime(HOLD_MS));
  expect(onConfirm).toHaveBeenCalledOnce();
  fireEvent.pointerUp(button, { pointerId: 1 });
  fireEvent.click(button);
  expect(onConfirm).toHaveBeenCalledOnce();
});

it("never confirms a pointer's tap with a key tapped during it", () => {
  const { onConfirm, button } = setup();
  fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
  fireEvent.keyDown(button, { key: "Enter" });
  fireEvent.keyUp(button, { key: "Enter" });
  fireEvent.pointerUp(button, { pointerId: 1 });
  fireEvent.click(button);
  expect(onConfirm).not.toHaveBeenCalled();
});

it("holds with Space or Enter and cancels on an early release", () => {
  const { onConfirm, button } = setup();
  for (const key of [" ", "Enter"]) {
    fireEvent.keyDown(button, { key });
    act(() => vi.advanceTimersByTime(HOLD_MS / 2));
    fireEvent.keyUp(button, { key });
    act(() => vi.advanceTimersByTime(HOLD_MS));
    expect(onConfirm).not.toHaveBeenCalled();
  }
  fireEvent.keyDown(button, { key: " " });
  // A held key repeats: the hold still counts from its first press.
  fireEvent.keyDown(button, { key: " ", repeat: true });
  act(() => vi.advanceTimersByTime(HOLD_MS));
  expect(onConfirm).toHaveBeenCalledOnce();
});

it("confirms a click no key or pointer started (assistive technology), and says how", () => {
  const { onConfirm, button } = setup({ describedBy: "terms" });
  fireEvent.click(button);
  expect(onConfirm).toHaveBeenCalledOnce();
  const described = button.getAttribute("aria-describedby")!.split(" ");
  expect(described).toContain("terms");
  expect(document.getElementById(described[0])?.textContent).toBe(
    "Press and hold for one second to confirm.",
  );
});

it("never confirms a press that began while inactive, however long it lasts", () => {
  const onConfirm = vi.fn();
  const view = (disabled: boolean) => (
    <HoldButton label="Hold to buy" disabled={disabled} onConfirm={onConfirm} />
  );
  const { rerender } = render(view(true));
  const button = screen.getByRole("button");
  fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
  rerender(view(false));
  act(() => vi.advanceTimersByTime(HOLD_MS));
  fireEvent.pointerUp(button, { pointerId: 1 });
  fireEvent.click(button);
  expect(onConfirm).not.toHaveBeenCalled();
  // Assistive technology still confirms, also after a press the browser cancelled.
  fireEvent.click(button);
  expect(onConfirm).toHaveBeenCalledTimes(1);
  rerender(view(true));
  fireEvent.pointerDown(button, { button: 0, pointerId: 2 });
  fireEvent.pointerCancel(button, { pointerId: 2 });
  rerender(view(false));
  fireEvent.click(button);
  expect(onConfirm).toHaveBeenCalledTimes(2);
});

it("does nothing while disabled or busy, and stops a hold that becomes busy", () => {
  const disabled = setup({ disabled: true });
  fireEvent.click(disabled.button);
  fireEvent.pointerDown(disabled.button, { button: 0, pointerId: 1 });
  act(() => vi.advanceTimersByTime(HOLD_MS));
  expect(disabled.onConfirm).not.toHaveBeenCalled();
  expect(disabled.button.getAttribute("aria-disabled")).toBe("true");
  cleanup();

  const onConfirm = vi.fn();
  const { rerender } = render(<HoldButton label="Hold to buy" onConfirm={onConfirm} />);
  const button = screen.getByRole("button", { name: "Hold to buy" });
  fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
  rerender(<HoldButton label="Hold to buy" busy busyLabel="Buying…" onConfirm={onConfirm} />);
  act(() => vi.advanceTimersByTime(HOLD_MS));
  expect(onConfirm).not.toHaveBeenCalled();
  expect(screen.getByRole("button").textContent).toBe("Buying…");
});
