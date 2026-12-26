// @vitest-environment jsdom

import { beforeEach, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "../constants.js";
import { clearSent, isDust, isSent, markDust, markSent, sentRecord } from "./stealthSent.js";

const DAY = 24 * 60 * 60 * 1000;
const ROW = "held:8453:0xabc:0xdef";

beforeEach(() => localStorage.clear());

it("remembers a sent row and what settles it, storing no row id", () => {
  expect(isSent(ROW)).toBe(false);
  expect(markSent(ROW, { until: 1_766_000_300 })).toBe(true);
  expect(sentRecord(ROW)).toEqual({ until: 1_766_000_300 });
  expect(isSent("held:8453:0xabc:0x123")).toBe(false);
  expect(localStorage.getItem(STORAGE_KEYS.stealthSent)).not.toContain("0xabc");
  clearSent(ROW);
  expect(isSent(ROW)).toBe(false);
});

it("keeps a native move's nonce and balance", () => {
  markSent(ROW, { nonce: "4", balance: "1000" });
  expect(sentRecord(ROW)).toEqual({ nonce: "4", balance: "1000" });
});

it("forgets a sent mark after 7 days at the outside", () => {
  markSent(ROW, {}, 0);
  expect(isSent(ROW, 7 * DAY - 1)).toBe(true);
  expect(isSent(ROW, 7 * DAY)).toBe(false);
});

it("keeps a cash-out's mark past 7 days: time alone proves nothing", () => {
  markSent(ROW, { sale: 5, until: 9 }, 0);
  expect(isSent(ROW, 30 * DAY)).toBe(true);
});

it("marks dust apart from sending, for a year", () => {
  markSent(ROW, { until: 1 }, 0);
  markDust(ROW, 0);
  expect(isSent(ROW, 0)).toBe(false);
  expect(isDust(ROW, 300 * DAY)).toBe(true);
  expect(isDust(ROW, 366 * DAY)).toBe(false);
});

it("remembers for the page when storage takes nothing", () => {
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  expect(markSent(ROW, { sale: 5 })).toBe(false);
  expect(sentRecord(ROW)).toEqual({ sale: 5 });
  full.mockRestore();
  clearSent(ROW);
  expect(isSent(ROW)).toBe(false);
});

it("ignores a damaged store", () => {
  localStorage.setItem(STORAGE_KEYS.stealthSent, "{not json");
  expect(isSent(ROW)).toBe(false);
  expect(markSent(ROW)).toBe(true);
  expect(isSent(ROW)).toBe(true);
});
