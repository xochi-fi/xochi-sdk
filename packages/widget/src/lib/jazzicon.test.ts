import { describe, expect, it } from "vitest";
import recorded from "../test/fixtures/jazzicon-metamask.json";
import { jazzicon, jazziconSeed } from "./jazzicon.js";

// jazzicon-metamask.json is upstream @metamask/jazzicon 2.0.0 (with its
// mersenne-twister 1.1.0 and color 0.11.4) run in jsdom at diameter 100, seeded
// as MetaMask seeds an address. The paper's background is read back from the
// DOM, so jsdom reports it as rgb().
function rgb(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

describe("jazzicon", () => {
  it.each(recorded)("draws what MetaMask draws for $address", ({ address, background, shapes }) => {
    const icon = jazzicon(jazziconSeed(address));
    expect(rgb(icon.background)).toBe(background);
    expect(icon.shapes).toEqual(shapes);
  });

  it("seeds an address from its first four bytes, case-insensitively", () => {
    expect(jazziconSeed("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045")).toBe(0xd8da6bf2);
    expect(jazziconSeed("0xD8DA6BF2")).toBe(0xd8da6bf2);
  });

  it("seeds a non-address value from its whole text", () => {
    const meta = "st:eth:0x0378e5ded02b8d6dd3613cce1ae68138aeab4bb41da113e01fc92c5b6a735e7a61";
    expect(jazziconSeed(meta)).toBe(jazziconSeed(meta));
    expect(jazziconSeed(meta)).not.toBe(jazziconSeed(`${meta}0`));
    expect(jazziconSeed("@alice")).toBeGreaterThanOrEqual(0);
  });
});
