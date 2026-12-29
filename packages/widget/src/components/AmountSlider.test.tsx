// @vitest-environment jsdom

/**
 * The slider's own rules: where a press lands, what a drag brackets, which
 * pointer counts, and what never rewrites an amount. The reads a drag must not make are the caller's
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
const cancelled = vi.fn<(text: string) => void>();
const dragged = vi.fn<(dragging: boolean) => void>();

function Field({
  start,
  text = String(start ?? ""),
  high = 100,
  disabled,
}: {
  start?: number;
  text?: string;
  high?: number;
  disabled?: boolean;
}) {
  const [amount, setAmount] = useState(start === undefined ? undefined : usdc(start));
  return (
    <AmountSlider
      low={usdc(1)}
      high={usdc(high)}
      text={text}
      amount={amount}
      format={(value) => String(Number(value) / 1e6)}
      symbol="USDC"
      disabled={disabled}
      onAmount={(value) => {
        setAmount(value);
        picked(String(Number(value) / 1e6));
      }}
      onCancel={cancelled}
      onDrag={dragged}
    />
  );
}

const slider = () => screen.getByRole<HTMLInputElement>("slider");
/** What the browser does to the control under a pointer or a key. */
const reaches = (value: number) =>
  fireEvent.change(slider(), { target: { value: String(value - 1) } });
const press = (value: number, pointerId = 1, button = 0) =>
  fireEvent.pointerDown(slider(), { clientX: x(value), pointerId, button });
const moveTo = (value: number, pointerId = 1) => {
  fireEvent.pointerMove(window, { clientX: x(value), pointerId });
  reaches(value);
};
const lift = (value: number, pointerId = 1) =>
  fireEvent.pointerUp(window, { clientX: x(value), pointerId });

beforeEach(() => {
  picked.mockClear();
  cancelled.mockClear();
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
    [30, 25],
    [92, 100],
    [6, 1],
  ])("lands a press at %d on %d", (at, lands) => {
    render(<Field start={63} />);
    press(at);
    reaches(at);
    expect(picked).not.toHaveBeenCalled();
    lift(at);
    expect(picked.mock.calls).toEqual([[String(lands)]]);
    // Even one that picks as it ends is a press its caller sees.
    expect(dragged.mock.calls).toEqual([[true], [false]]);
  });

  it.each([42, 45, 47, 49])("picks nothing from a press on the thumb, at %d", (at) => {
    render(<Field start={45.37} />);
    press(at);
    reaches(at);
    // Within the slop.
    moveTo(at + 2);
    lift(at + 2);
    expect(picked).not.toHaveBeenCalled();
    expect(dragged).not.toHaveBeenCalled();
    expect(slider().value).toBe("44");
  });

  it("keeps a press away from every dot and end where it is", () => {
    render(<Field start={90} high={1000} />);
    // 1 to 1000 in 100 stops of 10, 4 px each: 130 is 48 px from 250 and more from the end.
    vi.spyOn(HTMLInputElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 420, 44),
    );
    fireEvent.pointerDown(slider(), { clientX: 62, pointerId: 1, button: 0 });
    fireEvent.pointerUp(window, { clientX: 62, pointerId: 1 });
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

  it.each<[string, number | undefined, number, number, string]>([
    ["no amount", undefined, 1, 100, "1"],
    ["an amount under the low end", 0.5, 1, 100, "1"],
    ["an amount over the high end", 500, 100, 100, "100"],
    // Nothing round between the ends: the thumb stands at the far one.
    ["an amount with no stop of its own", 1.002, 100, 1.005, "1.005"],
  ])("takes a tap or a key on a thumb parked for %s", (_, start, at, high, end) => {
    const parked = () => render(<Field start={start} high={high} />);
    const { unmount } = parked();
    press(at);
    lift(at);
    expect(picked.mock.calls).toEqual([[end]]);
    unmount();
    picked.mockClear();
    parked();
    fireEvent.keyDown(slider(), { key: at === 1 ? "Home" : "End" });
    expect(picked.mock.calls).toEqual([[end]]);
  });

  it("does nothing for a finger that scrolls the page", () => {
    render(<Field start={63} />);
    press(27);
    reaches(27);
    fireEvent.pointerCancel(window, { pointerId: 1 });
    expect(picked).not.toHaveBeenCalled();
    expect(cancelled).not.toHaveBeenCalled();
    expect(dragged).not.toHaveBeenCalled();
  });

  it.each(["0,5", "25.00", ""])("puts %j back when a drag turns out to scroll", (text) => {
    render(<Field text={text} />);
    press(27);
    moveTo(35);
    fireEvent.pointerCancel(window, { pointerId: 1 });
    expect(picked.mock.calls).toEqual([["35"]]);
    expect(cancelled.mock.calls).toEqual([[text]]);
    expect(dragged.mock.calls).toEqual([[true], [false]]);
  });

  it("follows one finger, whatever a second one does", () => {
    render(<Field start={63} />);
    press(63);
    press(20, 2);
    lift(20, 2);
    expect(picked).not.toHaveBeenCalled();
    moveTo(40);
    press(20, 2);
    lift(20, 2);
    fireEvent.pointerCancel(window, { pointerId: 2 });
    expect(picked.mock.calls).toEqual([["40"]]);
    expect(dragged.mock.calls).toEqual([[true]]);
    lift(40);
    expect(dragged.mock.calls).toEqual([[true], [false]]);
  });

  it("takes the same pointer's next press when a release was never seen", () => {
    render(<Field start={63} />);
    press(63);
    press(27);
    lift(27);
    expect(picked.mock.calls).toEqual([["25"]]);
  });

  it.each<[string, () => void]>([
    [
      "the browser lets the pointer go",
      () => fireEvent.lostPointerCapture(window, { pointerId: 1 }),
    ],
    [
      "a new first finger lands anywhere",
      () =>
        fireEvent.pointerDown(document.body, {
          pointerId: 2,
          pointerType: "touch",
          isPrimary: true,
        }),
    ],
  ])("ends a drag whose release was never seen when %s", (_, then) => {
    render(<Field start={63} />);
    fireEvent.pointerDown(slider(), {
      clientX: x(63),
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
    });
    moveTo(40);
    expect(dragged.mock.calls).toEqual([[true]]);
    then();
    expect(dragged.mock.calls).toEqual([[true], [false]]);
    // What was picked stays, and the next finger is followed.
    expect(cancelled).not.toHaveBeenCalled();
    press(27, 2);
    lift(27, 2);
    expect(picked.mock.calls).toEqual([["40"], ["25"]]);
  });

  it("leaves other mouse buttons alone", () => {
    render(<Field start={63} />);
    press(27, 1, 2);
    lift(27);
    expect(picked).not.toHaveBeenCalled();
  });

  it("keeps its ends through a drag, whatever the balance does", () => {
    const { rerender } = render(<Field start={63} />);
    press(63);
    moveTo(40);
    rerender(<Field start={63} high={60.5} />);
    expect(slider().value).toBe("39");
    moveTo(45);
    expect(picked.mock.calls.at(-1)).toEqual(["45"]);
    lift(45);
    fireEvent.change(slider(), { target: { value: slider().max } });
    expect(picked.mock.calls.at(-1)).toEqual(["60.5"]);
  });

  it("ends its drag when it goes away", () => {
    const { unmount } = render(<Field start={63} />);
    press(63);
    moveTo(40);
    unmount();
    expect(dragged.mock.calls).toEqual([[true], [false]]);
  });

  it("is off with its thumb at the left while its ends are equal", () => {
    render(<Field start={63} high={1} />);
    expect(slider().disabled).toBe(true);
    expect(slider().value).toBe("0");
    expect(slider().closest("span")?.style.getPropertyValue("--at")).toBe("0");
    press(27);
    lift(27);
    fireEvent.keyDown(slider(), { key: "End" });
    expect(picked).not.toHaveBeenCalled();
  });

  it("finishes a drag whose balance went away under it, then turns off", () => {
    const { rerender } = render(<Field start={63} />);
    press(63);
    moveTo(40);
    rerender(<Field start={63} high={1} />);
    expect(slider().disabled).toBe(false);
    moveTo(45);
    lift(45);
    expect(picked.mock.calls.at(-1)).toEqual(["45"]);
    expect(dragged.mock.calls).toEqual([[true], [false]]);
    expect(slider().disabled).toBe(true);
  });

  it("picks nothing while disabled", () => {
    render(<Field start={63} disabled />);
    expect(slider().disabled).toBe(true);
    press(27);
    lift(27);
    expect(picked).not.toHaveBeenCalled();
  });
});
