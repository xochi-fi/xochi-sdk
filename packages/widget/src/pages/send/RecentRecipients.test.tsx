// @vitest-environment jsdom

/** The arrows of the recents' row: which show, what a click does, and that nothing focuses them. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { RecentRecipients } from "./RecentRecipients.js";

// A stored entry looks up no avatar (RecipientChip.test.tsx).
vi.mock("../../hooks/useNameAvatar.js", () => ({ useNameAvatar: () => [] }));

const CHIP = 200;
const ROW = 300;
let left = 0;
const picked = vi.fn();

/** Three 200 px chips in a 300 px row: jsdom lays nothing out. */
beforeEach(() => {
  left = 0;
  picked.mockClear();
  localStorage.setItem("xochi.swap.recentRecipients", JSON.stringify(["a.eth", "b.eth", "c.eth"]));
  const isRow = (element: Element) => element.classList.contains("recent-recipients__row");
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(ROW);
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(3 * CHIP);
  vi.spyOn(Element.prototype, "scrollLeft", "get").mockImplementation(() => left);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const index = Array.from(this.parentElement?.children ?? []).indexOf(this);
    return new DOMRect(isRow(this) ? 0 : index * CHIP - left, 0, CHIP, 44);
  });
  Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
    const to = typeof options === "object" ? (options.left ?? 0) : 0;
    left = Math.min(Math.max(to, 0), 3 * CHIP - ROW);
    fireEvent.scroll(this);
  } as typeof Element.prototype.scrollTo;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "scrollTo");
  localStorage.clear();
});

const arrow = (side: "start" | "end") =>
  document.querySelector<HTMLElement>(`.recent-recipients__more--${side}`)!;
const shown = () =>
  (["start", "end"] as const).filter(
    (side) => !arrow(side).hidden && arrow(side).dataset.spent === undefined,
  );

it("shows an arrow only on a side that has more, and moves the row by a chip", () => {
  render(<RecentRecipients onSelect={picked} />);
  expect(shown()).toEqual(["end"]);
  fireEvent.click(arrow("end"));
  // The second chip starts clear of the 24 px arrow over the row's start.
  expect(left).toBe(CHIP - 24);
  expect(shown()).toEqual(["start", "end"]);
  fireEvent.click(arrow("end"));
  expect(left).toBe(3 * CHIP - ROW);
  expect(shown()).toEqual(["start"]);
  fireEvent.click(arrow("start"));
  expect(left).toBe(CHIP - 24);
  fireEvent.click(arrow("start"));
  expect(left).toBe(0);
  expect(shown()).toEqual(["end"]);
  expect(picked).not.toHaveBeenCalled();
});

it("keeps a spent arrow under the pointer and half a second more, so no click picks a chip", () => {
  vi.useFakeTimers();
  try {
    render(<RecentRecipients onSelect={picked} />);
    fireEvent.click(arrow("end"));
    fireEvent.click(arrow("end"));
    expect(shown()).toEqual(["start"]);
    act(() => vi.advanceTimersByTime(5_000));
    expect(arrow("end").hidden).toBe(false);
    fireEvent.mouseLeave(arrow("end"));
    act(() => vi.advanceTimersByTime(400));
    expect(arrow("end").hidden).toBe(false);
    // Another tap holds it again.
    fireEvent.click(arrow("end"));
    fireEvent.mouseLeave(arrow("end"));
    act(() => vi.advanceTimersByTime(400));
    expect(arrow("end").hidden).toBe(false);
    act(() => vi.advanceTimersByTime(100));
    expect(arrow("end").hidden).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("shows no arrow where every chip fits", () => {
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(ROW);
  render(<RecentRecipients onSelect={picked} />);
  expect(shown()).toEqual([]);
});

it("gives an arrow no focus and no name", () => {
  render(<RecentRecipients onSelect={picked} />);
  expect(screen.getAllByRole("button")).toHaveLength(3);
  for (const side of ["start", "end"] as const) {
    expect(arrow(side).tabIndex).toBe(-1);
    expect(arrow(side).matches("button, a, [tabindex]")).toBe(false);
    expect(arrow(side).getAttribute("aria-hidden")).toBe("true");
    expect(arrow(side).textContent).toBe("");
    // A press leaves the focus where it was.
    const press = createEvent.mouseDown(arrow(side));
    fireEvent(arrow(side), press);
    expect(press.defaultPrevented).toBe(true);
  }
});
