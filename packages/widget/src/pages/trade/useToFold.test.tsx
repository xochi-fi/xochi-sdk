// @vitest-environment jsdom

/** When a phone may fold the To card's last row up: only where all of it has room. */

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useToFold } from "./useToFold.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** [left, width] in a 280 px row: 4 px on each side of a 12 px coin, 4 px before the recipient. */
const boxes = (digits: number, notes: number): Record<string, [number, number]> => ({
  "cd-field__row": [0, 280],
  "cd-field__lead": [0, 14],
  "cd-recipient-wrap": [124, 156],
  "cd-balance__digits": [0, digits],
  "cd-field__notes": [0, notes],
  "cd-token": [168, 112],
});

function Card({ onFits }: { onFits: (fits: boolean) => void }) {
  const { ref, fits } = useToFold();
  onFits(fits);
  return (
    <div ref={ref}>
      {Object.keys(boxes(0, 0)).map((name) => (
        <i key={name} className={name} />
      ))}
      <span className="cd-balance">
        <svg />
      </span>
    </div>
  );
}

it.each([
  ["both fit", 86, 168, true],
  ["a digit would not", 87, 168, false],
  ["the notes would reach the token", 86, 169, false],
])("folds the To card's last row: %s", (_, digits, notes, folds) => {
  const at = boxes(digits, notes);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.tagName === "svg") return new DOMRect(0, 0, 12, 12);
    const [left, width] = at[this.className as string] ?? [0, 0];
    return new DOMRect(left, 0, width, 20);
  });
  let result: boolean | undefined;
  render(<Card onFits={(fits) => (result = fits)} />);
  expect(result).toBe(folds);
});
