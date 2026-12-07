/**
 * The redistribution gate (`scripts/check-redistribution.mjs`): an artwork
 * file shipped under `src/assets` without a `licenses/assets.json` entry, or a
 * `SOURCES.md` beside it, blocks publication. Fixtures for the rules, and the
 * real tree against the real manifest.
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { listFiles, pathMatches, unlistedAssets } from "../scripts/redistribution-lib.mjs";

describe("redistribution gate", () => {
  it("fails a file missing from assets.json", () => {
    const files = ["src/assets/tokens/usdc.png", "src/assets/tokens/new.png"];
    expect(unlistedAssets(files, [{ path: "src/assets/tokens/usdc.png" }])).toEqual([
      "src/assets/tokens/new.png",
    ]);
  });

  it("passes code, a SOURCES.md directory and a one-directory pattern", () => {
    const files = [
      "src/assets/fonts/A.woff2",
      "src/assets/fonts/B.woff2",
      "src/assets/rails/SOURCES.md",
      "src/assets/rails/wise.svg",
      "src/assets/tokens/index.ts",
    ];
    expect(unlistedAssets(files, [{ path: "src/assets/fonts/*.woff2" }])).toEqual([]);
  });

  it("matches a pattern within its own directory only", () => {
    expect(pathMatches("src/assets/fonts/*.woff2", "src/assets/fonts/A.woff2")).toBe(true);
    expect(pathMatches("src/assets/fonts/*.woff2", "src/assets/fonts/sub/A.woff2")).toBe(false);
    expect(pathMatches("src/assets/fonts/*.woff2", "src/assets/fonts/A.woff")).toBe(false);
  });

  it("lists every shipped artwork file in the real manifest", async () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const { assets } = JSON.parse(
      await readFile(new URL("../licenses/assets.json", import.meta.url), "utf8"),
    ) as { assets: { path: string }[] };
    expect(unlistedAssets(await listFiles(`${root}src/assets`, root), assets)).toEqual([]);
  });
});
