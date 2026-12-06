import { describe, expect, it } from "vitest";

import { parseCredentialUnlocks } from "./unlocks.js";

describe("parseCredentialUnlocks", () => {
  it("reads labels at the envelope's top level", () => {
    expect(
      parseCredentialUnlocks({
        source: "live",
        erc8262: { unlocks: ["Private settlement", { label: "Verified fee" }] },
      }),
    ).toEqual(["Private settlement", "Verified fee"]);
  });

  it("reads them under features too", () => {
    expect(
      parseCredentialUnlocks({ features: { erc8262: { unlocks: ["Verified fee"] } } }),
    ).toEqual(["Verified fee"]);
  });

  it.each([
    ["no field", { source: "live" }],
    ["an empty list", { erc8262: { unlocks: [] } }],
    ["a list of junk", { erc8262: { unlocks: [1, null, { name: "x" }, "  "] } }],
    ["a string instead of a list", { erc8262: { unlocks: "Verified fee" } }],
    ["erc8262 as a list", { erc8262: ["Verified fee"] }],
    ["a body that is not an object", "oops"],
  ])("lists nothing for %s", (_, envelope) => {
    expect(parseCredentialUnlocks(envelope)).toBeNull();
  });

  it("trims, caps the label length and the count", () => {
    const long = "x".repeat(80);
    const listed = parseCredentialUnlocks({
      erc8262: { unlocks: [" a ", long, "c", "d", "e", "f", "g", "h"] },
    });
    expect(listed).toHaveLength(6);
    expect(listed?.[0]).toBe("a");
    expect(listed?.[1]).toBe(`${"x".repeat(45)}...`);
  });
});
