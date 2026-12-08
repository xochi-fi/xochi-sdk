/**
 * The redistribution gate (`scripts/check-redistribution.mjs`):
 * `licenses/assets.json` is an explicit allowlist with a hash per file. An
 * artwork, font or media file anywhere in `src` without an entry blocks
 * publication, a directory's own `SOURCES.md` exempts nothing, and a file
 * whose bytes differ from the recorded sha256 fails. Fixtures for the rules,
 * and the real tree against the real manifest.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  hashMismatches,
  isAsset,
  listFiles,
  pathMatches,
  unlistedAssets,
  type AssetEntry,
} from "../scripts/redistribution-lib.mjs";

describe("redistribution gate", () => {
  it("fails a file missing from assets.json", () => {
    const files = ["src/assets/tokens/usdc.png", "src/assets/tokens/new.png"];
    expect(unlistedAssets(files, [{ path: "src/assets/tokens/usdc.png" }])).toEqual([
      "src/assets/tokens/new.png",
    ]);
  });

  it("lets no SOURCES.md exempt its directory", () => {
    const files = ["src/assets/evil/SOURCES.md", "src/assets/evil/new.png"];
    expect(unlistedAssets(files, [])).toEqual(["src/assets/evil/new.png"]);
  });

  it("scans all of src, not only src/assets", () => {
    const files = ["src/components/hero.webp", "src/pages/Trade.tsx", "src/data/list.json"];
    expect(unlistedAssets(files, [])).toEqual(["src/components/hero.webp"]);
    expect(isAsset("src/x/Font.WOFF2")).toBe(true);
    expect(isAsset("src/x/index.ts")).toBe(false);
  });

  it("matches a pattern within its own directory only", () => {
    expect(pathMatches("src/assets/fonts/*.woff2", "src/assets/fonts/A.woff2")).toBe(true);
    expect(pathMatches("src/assets/fonts/*.woff2", "src/assets/fonts/sub/A.woff2")).toBe(false);
    expect(pathMatches("src/assets/fonts/*.woff2", "src/assets/fonts/A.woff")).toBe(false);
  });

  it("fails a replaced file, a missing hash and a file an entry names but the tree lacks", () => {
    const files = ["src/a.png", "src/fonts/A.woff2", "src/fonts/B.woff2", "src/b.svg"];
    const hashOf = (file: string) => (file === "src/a.png" ? "new" : `h:${file}`);
    const assets: AssetEntry[] = [
      { path: "src/a.png", sha256: "old" },
      { path: "src/b.svg" },
      {
        path: "src/fonts/*.woff2",
        sha256s: { "A.woff2": "h:src/fonts/A.woff2", "C.woff2": "x" },
      },
      { path: "src/gone.png", sha256: "x" },
    ];
    expect(hashMismatches(files, assets, hashOf)).toEqual([
      "src/a.png (sha256 differs)",
      "src/b.svg (no sha256 recorded)",
      "src/fonts/B.woff2 (no sha256 recorded)",
      "src/fonts/C.woff2 (missing)",
      "src/gone.png (missing)",
    ]);
  });

  it("lists and hashes every shipped asset in the real manifest", async () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const { assets } = JSON.parse(
      await readFile(new URL("../licenses/assets.json", import.meta.url), "utf8"),
    ) as { assets: AssetEntry[] };
    const files = await listFiles(`${root}src`, root);
    expect(unlistedAssets(files, assets)).toEqual([]);
    const hashOf = (file: string) =>
      createHash("sha256")
        .update(readFileSync(`${root}${file}`))
        .digest("hex");
    expect(hashMismatches(files, assets, hashOf)).toEqual([]);
  });
});
