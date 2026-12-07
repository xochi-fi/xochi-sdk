// The redistribution gate's rules (`check-redistribution.mjs`), as pure
// functions so `redistribution-lib.test.ts` can hold them to fixtures.
//
// Every shipped artwork, font or image file under `src/assets` needs an
// entry in `licenses/assets.json` (an exact path, or a `*` pattern within one
// directory), unless its directory documents its own sources in a
// `SOURCES.md` (the Simple Icons rails). Module code (`.ts`) and the
// `SOURCES.md` files themselves are not artwork.
import { readdir } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";

/** Every file under `dir`, as a path relative to `base` with `/` separators. */
export async function listFiles(dir, base) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? listFiles(join(dir, entry.name), base)
        : [relative(base, join(dir, entry.name)).split(sep).join("/")],
    ),
  );
  return nested.flat().sort();
}

/** `src/assets/fonts/*.woff2` matches one directory's files; anything else is exact. */
export function pathMatches(pattern, path) {
  if (!pattern.includes("*")) return pattern === path;
  if (posix.dirname(pattern) !== posix.dirname(path)) return false;
  const escaped = posix
    .basename(pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${escaped}$`).test(posix.basename(path));
}

/** Files that ship as artwork but have no `assets.json` entry and no `SOURCES.md`. */
export function unlistedAssets(files, assets) {
  const documented = new Set(
    files
      .filter((file) => posix.basename(file) === "SOURCES.md")
      .map((file) => posix.dirname(file)),
  );
  return files.filter(
    (file) =>
      !file.endsWith(".ts") &&
      posix.basename(file) !== "SOURCES.md" &&
      !documented.has(posix.dirname(file)) &&
      !assets.some((asset) => pathMatches(asset.path, file)),
  );
}
