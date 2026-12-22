// @vitest-environment jsdom

import { beforeEach, expect, it } from "vitest";
import { STORAGE_KEYS } from "../constants.js";
import { clearSent, isSent, markSent } from "./stealthSent.js";

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => localStorage.clear());

it("remembers a sent row until cleared, storing no row id", () => {
  expect(isSent("held:8453:0xabc:0xdef")).toBe(false);
  expect(markSent("held:8453:0xabc:0xdef")).toBe(true);
  expect(isSent("held:8453:0xabc:0xdef")).toBe(true);
  expect(isSent("held:8453:0xabc:0x123")).toBe(false);
  expect(localStorage.getItem(STORAGE_KEYS.stealthSent)).not.toContain("0xabc");
  clearSent("held:8453:0xabc:0xdef");
  expect(isSent("held:8453:0xabc:0xdef")).toBe(false);
});

it("forgets a mark after 7 days", () => {
  markSent("row", 0);
  expect(isSent("row", 7 * DAY - 1)).toBe(true);
  expect(isSent("row", 7 * DAY)).toBe(false);
});

it("ignores a damaged store", () => {
  localStorage.setItem(STORAGE_KEYS.stealthSent, "{not json");
  expect(isSent("row")).toBe(false);
  expect(markSent("row")).toBe(true);
  expect(isSent("row")).toBe(true);
});
