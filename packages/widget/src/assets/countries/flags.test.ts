import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PREFERENCE_COUNTRIES } from "@xochi/widget-lib";

const files = readdirSync(fileURLToPath(new URL(".", import.meta.url))).filter((f) =>
  f.endsWith(".svg"),
);

describe("country flags", () => {
  it("has a flag for every listed country, and nothing else", () => {
    expect(files.map((f) => f.slice(0, -4).toUpperCase()).sort()).toEqual(
      [...PREFERENCE_COUNTRIES].sort(),
    );
  });
});
