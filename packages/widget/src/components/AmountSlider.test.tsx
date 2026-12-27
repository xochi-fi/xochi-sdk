// @vitest-environment jsdom

/**
 * The slider's own rules: where a press lands, what a drag brackets, and what
 * never rewrites an amount. The reads a drag must not make are the caller's
 * (ramp/offramp/paymentAppSend.test.tsx).
 */

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AmountSlider } from "./AmountSlider.js";

/** 1 to 100 USDC in stops of 1, on a 198 px track: 2 px a stop, stop n is n + 1 USDC. */
const TRACK = 198;
const usdc = (value: number) => BigInt(Math.round(value * 1e6));
const x = (value: number) => 10 + (value - 1) * 2;

const picked = vi.fn<(amount: string) => void>();
const dragged = vi.fn<(dragging: boolean) => void>();

function Field({
  start,
  high = 100,
  disabled,
}: {
  start?: number;
  high?: number;
  disabled?: boolean;
}) {
  const [amount, setAmount] = useState(start === undefined ? undefined : usdc(start));
  return (
    <AmountSlider
      low={usdc(1)}
      high={usdc(high)}
      amount={amount}
      format={(value) => String(Number(value) / 1e6)}
      symbol="USDC"
      disabled={disabled}
      onAmount={(value) => {
        setAmount(value);
        picked(value === undefined ? "" : String(Number(value) / 1e6));
      }}
      onDrag={dragged}
    />
  );
}

const slider = () => screen.getByRole<HTMLInputElement>("slider");
/** What the browser does to the control under a pointer or a key. */
const reaches = (value: number) =>
  fireEvent.change(slider(), { target: { value: String(value - 1) } });
const press = (value: number) => fireEvent.pointerDown(slider(), { clientX: x(value), button: 0 });
const moveTo = (value: number) => {
  fireEvent.pointerMove(window, { clientX: x(value) });
  reaches(value);
};
const lift = (value: number) => fireEvent.pointerUp(window, { clientX: x(value) });

beforeEach(() => {
  picked.mockClear();
  dragged.mockClear();
  vi.spyOn(HTMLInputElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, TRACK + 20, 44),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AmountSlider", () => {
  it("says the amount and its token, never a percentage", () => {
    render(<Field start={25.5} />);
    expect(slider().getAttribute("aria-valuetext")).toBe("25.5 USDC");
  });

  it.each([
    [40, 50],
    [60, 50],
    [30, 25],
    [92, 100],
    [6, 1],
  ])("lands a press at %d on %d", (at, lands) => {
    render(<Field start={63} />);
    press(at);
    reaches(at);
    lift(at);
    expect(picked.mock.calls).toEqual([[String(lands)]]);
  });

  it("keeps a press away from every dot and end where it is", () => {
    render(<Field start={90} high={1000} />);
    // 1 to 1000 in 100 stops of 10, 4 px each: 130 is 48 px from 250 and more from the end.
    vi.spyOn(HTMLInputElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 420, 44),
    );
    press(90);
    fireEvent.change(slider(), { target: { value: "13" } });
    expect(picked.mock.calls).toEqual([["130"]]);
  });

  it("drags past the dots in round steps, and reports one drag", () => {
    render(<Field start={63} />);
    press(63);
    expect(dragged).not.toHaveBeenCalled();
    for (const at of [58, 52, 51, 48]) moveTo(at);
    expect(picked.mock.calls.flat()).toEqual(["58", "52", "51", "48"]);
    expect(dragged.mock.calls).toEqual([[true]]);
    lift(48);
    expect(dragged.mock.calls).toEqual([[true], [false]]);
  });

  it("gives the exact right end, cents included", () => {
    render(<Field start={25} high={137.42} />);
    fireEvent.change(slider(), { target: { value: slider().max } });
    expect(picked.mock.calls).toEqual([["137.42"]]);
  });

  it("is no drag from the keyboard", () => {
    render(<Field start={25} />);
    reaches(26);
    expect(picked.mock.calls).toEqual([["26"]]);
    expect(dragged).not.toHaveBeenCalled();
  });

  it("parks at the end an amount is past, and leaves the amount", () => {
    render(<Field start={500} />);
    expect(slider().value).toBe(slider().max);
    expect(slider().getAttribute("aria-valuetext")).toBe("500 USDC");
    expect(picked).not.toHaveBeenCalled();
    // The browser sees the thumb already at its end: the key still picks it.
    fireEvent.keyDown(slider(), { key: "End" });
    expect(picked.mock.calls).toEqual([["100"]]);
  });

  it("counts a tap the browser moved no thumb for, but not one on the thumb", () => {
    render(<Field start={63} />);
    press(63);
    lift(63);
    expect(picked).not.toHaveBeenCalled();
    press(27);
    lift(27);
    expect(picked.mock.calls).toEqual([["25"]]);
  });

  it.each([
    [63, "63"],
    [undefined, ""],
  ])("puts %s back when the finger turns out to scroll", (start, back) => {
    render(<Field start={start} />);
    press(27);
    reaches(27);
    fireEvent.pointerCancel(window);
    expect(picked.mock.calls).toEqual([["25"], [back]]);
    expect(dragged.mock.calls).toEqual([[true], [false]]);
  });

  it("ends its drag when it goes away", () => {
    const { unmount } = render(<Field start={63} />);
    press(63);
    moveTo(40);
    unmount();
    expect(dragged.mock.calls).toEqual([[true], [false]]);
  });

  it("picks nothing while disabled", () => {
    render(<Field start={63} disabled />);
    expect(slider().disabled).toBe(true);
    press(27);
    lift(27);
    expect(picked).not.toHaveBeenCalled();
  });
});
