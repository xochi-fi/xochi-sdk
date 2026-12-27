// @vitest-environment jsdom

/** What a phone folds up from the last row of the From and To cards: only what has room. */

import { afterEach, expect, it } from "vitest";
import { fromFold, toFold } from "./useCardFold.js";

afterEach(() => document.body.replaceChildren());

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
  ["the notes would reach the token", 86, 113, "cd-field--folds cd-field--notes-below"],
  ["neither fits", 87, 157, "cd-field--folds cd-field--balance-below cd-field--notes-below"],
])("folds the To card's last row: %s", (_, digits, usd, classes) => {
  const to = card({
    "cd-recipient-wrap": [124, 156],
    "cd-balance__digits": [0, digits],
    "cd-note--usd": [0, usd],
    "cd-note--timer": [0, 38],
  });
  expect(toFold(to)).toBe(classes);
});

it.each([
  ["both beside the flip button", 115, 126, ""],
  ["the note would reach it", 115, 127, "cd-field--tucks"],
  ["the balance would reach it", 116, 60, "cd-field--tucks cd-field--long-balance"],
  ["no room under the amount", 116, 157, ""],
])("moves From's note up under the amount: %s", (_, digits, note, classes) => {
  const from = card({ "cd-balance__digits": [0, digits], "cd-note": [0, note] });
  expect(fromFold(from)).toBe(classes);
});
