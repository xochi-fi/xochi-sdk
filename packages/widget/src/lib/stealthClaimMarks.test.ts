// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "../constants.js";

const DESTINATION = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const OTHER = "0x2222222222222222222222222222222222222222";
const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-11-30T12:00:00Z");

/** A fresh module graph: what a page reload produces, over the same storage. */
const reload = async () => {
  vi.resetModules();
  return import("./stealthClaimMarks.js");
};

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("stealth claim marks", () => {
  it("remembers a claim destination across a reload", async () => {
    (await reload()).markStealthClaim(DESTINATION, T0);
    const after = await reload();
    expect(after.hasStealthClaim(DESTINATION.toLowerCase(), T0 + DAY_MS)).toBe(true);
    expect(after.hasStealthClaim(OTHER, T0 + DAY_MS)).toBe(false);
  });

  it("forgets a claim after 90 days and purges it from storage", async () => {
    const { markStealthClaim, hasStealthClaim } = await reload();
    markStealthClaim(DESTINATION, T0);
    expect(hasStealthClaim(DESTINATION, T0 + 89 * DAY_MS)).toBe(true);
    expect(hasStealthClaim(DESTINATION, T0 + 91 * DAY_MS)).toBe(false);
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEYS.stealthClaimMarks)!);
    expect(stored.marks).toEqual({});
  });

  it("reports nothing and never throws when storage is unavailable", async () => {
    const { markStealthClaim, hasStealthClaim } = await reload();
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(markStealthClaim(DESTINATION, T0)).toBe(false);
    expect(hasStealthClaim(DESTINATION, T0)).toBe(false);
  });

  it("survives storage that refuses writes", async () => {
    const { markStealthClaim, hasStealthClaim } = await reload();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(markStealthClaim(DESTINATION, T0)).toBe(false);
    expect(hasStealthClaim(DESTINATION, T0)).toBe(false);
  });

  it("stores only a salt and salted hashes with a day, never an address", async () => {
    const { markStealthClaim } = await reload();
    markStealthClaim(DESTINATION, T0);
    markStealthClaim(OTHER, T0);
    const raw = window.localStorage.getItem(STORAGE_KEYS.stealthClaimMarks)!;
    for (const address of [DESTINATION, OTHER])
      expect(raw.toLowerCase()).not.toContain(address.slice(2).toLowerCase());
    const stored = JSON.parse(raw);
    expect(Object.keys(stored).sort()).toEqual(["marks", "salt", "v"]);
    expect(stored.salt).toMatch(/^0x[0-9a-f]{64}$/);
    expect(Object.values(stored.marks)).toEqual(["2026-11-30", "2026-11-30"]);
    for (const hash of Object.keys(stored.marks)) expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(Object.keys(window.localStorage)).toEqual([STORAGE_KEYS.stealthClaimMarks]);
  });

  it("uses a different salt per install", async () => {
    (await reload()).markStealthClaim(DESTINATION, T0);
    const first = JSON.parse(window.localStorage.getItem(STORAGE_KEYS.stealthClaimMarks)!);
    window.localStorage.clear();
    (await reload()).markStealthClaim(DESTINATION, T0);
    const second = JSON.parse(window.localStorage.getItem(STORAGE_KEYS.stealthClaimMarks)!);
    expect(second.salt).not.toBe(first.salt);
    expect(Object.keys(second.marks)).not.toEqual(Object.keys(first.marks));
  });
});
