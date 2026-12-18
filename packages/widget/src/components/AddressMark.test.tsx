// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { AddressMark, addressHue, addressMarkBackground } from "./AddressMark.js";

const ALICE = "0xF1C3a1b2c3d4e5f60718293a4b5c6d7e8f90096d";
const BOB = "0x1091aBcDeF0123456789aBcDeF0123456789B4c8";

afterEach(cleanup);

describe("AddressMark", () => {
  it("derives one stable hue per address, in [0, 360)", () => {
    expect(addressHue(ALICE)).toBe(addressHue(ALICE));
    expect(addressHue(ALICE)).not.toBe(addressHue(BOB));
    for (const value of [ALICE, BOB, "", "alice.eth"]) {
      expect(addressHue(value)).toBeGreaterThanOrEqual(0);
      expect(addressHue(value)).toBeLessThan(360);
    }
  });

  it("paints the identicon itself, not a placeholder glyph", () => {
    const { container } = render(
      <AddressMark value={ALICE} className="wallet-overview__account-mark" shape="square" />,
    );
    const mark = container.querySelector<HTMLElement>(".wallet-overview__account-mark");
    expect(mark).not.toBeNull();
    expect(mark!.getAttribute("aria-hidden")).toBe("true");
    expect(mark!.style.background).toContain("conic-gradient");
    expect(addressMarkBackground(ALICE, "square")).not.toBe(addressMarkBackground(BOB, "square"));
  });

  it("keeps a square mark's quadrants on the axes and turns a round one by hue", () => {
    expect(addressMarkBackground(ALICE, "square")).toContain("from 0deg");
    expect(addressMarkBackground(ALICE, "round")).toContain(`from ${addressHue(ALICE)}deg`);
  });
});
