// @vitest-environment jsdom

/** What a phone folds up from the last row of the From and To cards: only what has room. */

import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fromFold, toFold, useCardFold } from "./useCardFold.js";

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** Said of a wider frame's line only: its own test, below. */
const WORDLESS = / ?cd-field--wordless/;
/** Nor this one: the foot cannot hold all three. */
const FOOT_FULL = / ?cd-field--foot-full/;

/** A card of [left, width] boxes in a 280 px row, its token 156 px in. */
function card(boxes: Record<string, [number, number]>): Element {
  const all: Record<string, [number, number]> = {
    "cd-field__row": [0, 280],
    "cd-field__lead": [0, 14],
    "cd-token": [156, 124],
    ...boxes,
  };
  const field = document.createElement("div");
  for (const [name, [left, width]] of Object.entries(all)) {
    const box = document.createElement("i");
    box.className = name;
    box.getBoundingClientRect = () => new DOMRect(left, 0, width, 20);
    field.append(box);
  }
  const balance = document.createElement("span");
  balance.className = "cd-balance";
  const coin = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  coin.getBoundingClientRect = () => new DOMRect(0, 0, 12, 12);
  balance.append(coin);
  field.append(balance);
  document.body.append(field);
  return field;
}

// 4 px on each side of a 12 px coin, 4 px before the recipient; 6 px before the timer.
it.each([
  ["both fit", 86, 112, "cd-field--folds"],
  ["a digit would not", 87, 156, "cd-field--folds cd-field--balance-below"],
  // Then the balance makes room for the timer, and the dollar value stays up alone.
  ["the notes would reach the token", 86, 113, "cd-field--folds cd-field--balance-below"],
  ["neither fits", 87, 157, "cd-field--folds cd-field--balance-below cd-field--notes-below"],
])("folds the To card's last row: %s", (_, digits, usd, classes) => {
  const to = card({
    "cd-recipient-wrap": [124, 156],
    "cd-balance__digits": [0, digits],
    "cd-note--usd": [0, usd],
    "cd-note--timer": [0, 38],
  });
  expect(toFold(to).replace(WORDLESS, "").replace(FOOT_FULL, "")).toBe(classes);
});

// 280 px: the notes and their gap, 8 px, the coin, 4 px and the digits.
it.each([
  [86, 112, false],
  [87, 156, true],
])("says when a wide foot cannot hold balance, dollars and timer: %i", (digits, usd, full) => {
  const to = card({
    "cd-recipient-wrap": [124, 156],
    "cd-balance__digits": [0, digits],
    "cd-note--usd": [0, usd],
    "cd-note--timer": [0, 38],
  });
  expect(toFold(to).includes("cd-field--foot-full")).toBe(full);
});

it.each([
  ["both beside the flip button", 115, 126, ""],
  ["the note would reach it", 115, 127, "cd-field--tucks"],
  ["the balance would reach it", 116, 60, "cd-field--tucks cd-field--above-flip"],
  ["no room under the amount", 115, 157, "cd-field--above-flip"],
])("moves From's note up under the amount: %s", (_, digits, note, classes) => {
  const from = card({ "cd-balance__digits": [0, digits], "cd-note": [0, note] });
  expect(fromFold(from).replace(WORDLESS, "")).toBe(classes);
});

// To: 8 px, the coin and 4 px before the balance. Ten digits, so a letter is a tenth of them.
it.each([
  ["To, with room for it", toFold, 100, 16, false],
  ["To, without", toFold, 100, 17, true],
  ["From, with room for it", fromFold, 48, 30, false],
  ["From, without", fromFold, 49, 30, true],
])("drops the word Balance from a full line: %s", (_, fold, digits, usd, dropped) => {
  const field = card({
    "cd-recipient-wrap": [124, 156],
    "cd-balance__digits": [0, digits],
    "cd-note--usd": [0, usd],
    "cd-balance__word": [0, 1],
    "cd-balance__symbol": [0, 1],
  });
  const text = (name: string, value: string) => {
    const part = field.querySelector(`.${name}`);
    if (part) part.textContent = value;
  };
  text("cd-balance__digits", "1234567.89");
  text("cd-balance__word", "Balance: ");
  text("cd-balance__symbol", " USDC");
  expect(fold(field).includes("cd-field--wordless")).toBe(dropped);
});

it("folds again when the card's width changes", () => {
  const resized = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private then: () => void) {}
      observe(el: Element) {
        resized.set(el, this.then);
      }
      disconnect() {}
    },
  );
  let width = 344;
  function Card() {
    const { ref, className } = useCardFold(() => `at-${width}`);
    return <div ref={ref} className={className} />;
  }
  const { container } = render(<Card />);
  expect(container.firstElementChild?.className).toBe("at-344");
  width = 460;
  act(() => resized.get(container.firstElementChild!)?.());
  expect(container.firstElementChild?.className).toBe("at-460");
});
