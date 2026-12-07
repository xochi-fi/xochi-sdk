// The redistribution gate's rules (`check-redistribution.mjs`), as pure
// functions so `src/redistribution.test.ts` can hold them to fixtures.
//
// `licenses/assets.json` is the explicit allowlist. Every file anywhere under
// `src` with an artwork, font or media extension (`ASSET_EXTENSIONS`) needs an
// entry there, by exact path or by a `*` pattern within one directory, and
// every entry carries the hash of the bytes it clears: `sha256` for a path,
// `sha256s` (by file name) for a pattern, so a replaced file fails. A
// directory's own notes (a `SOURCES.md`) exempt nothing.
import { readdir } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";

/** Extensions that ship as artwork, fonts or media; code and data are not listed. */
export const ASSET_EXTENSIONS = new Set([
  "apng",
  "avif",
  "bmp",
  "eot",
  "gif",
  "ico",
  "jpeg",
  "jpg",
  "mp3",
  "mp4",
  "ogg",
  "otf",
  "pdf",
  "png",
  "svg",
  "ttf",
  "wav",
  "webm",
  "webp",
  "woff",
  "woff2",
]);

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

/** Whether a path ships as an asset, by its extension. */
export function isAsset(path) {
  const extension = posix.extname(path).slice(1).toLowerCase();
  return ASSET_EXTENSIONS.has(extension);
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

/** Asset files with no `assets.json` entry. */
export function unlistedAssets(files, assets) {
  return files.filter(
    (file) => isAsset(file) && !assets.some((asset) => pathMatches(asset.path, file)),
  );
}

/** The hash an entry records for one file it covers, or undefined when it records none. */
export function recordedHash(asset, file) {
  return asset.path.includes("*") ? asset.sha256s?.[posix.basename(file)] : asset.sha256;
}

/**
 * Files whose bytes do not match the hash their entry records (or whose entry
 * records none), given `hashOf(file)`; a pattern's `sha256s` naming a file
 * that is not there counts too.
 */
export function hashMismatches(files, assets, hashOf) {
  const listed = files.filter(isAsset);
  const bad = [];
  for (const asset of assets) {
    const covered = listed.filter((file) => pathMatches(asset.path, file));
    if (!asset.path.includes("*") && covered.length === 0) bad.push(`${asset.path} (missing)`);
    for (const file of covered) {
      const expected = recordedHash(asset, file);
      if (expected === undefined) bad.push(`${file} (no sha256 recorded)`);
      else if (expected !== hashOf(file)) bad.push(`${file} (sha256 differs)`);
    }
    if (asset.path.includes("*")) {
      for (const name of Object.keys(asset.sha256s ?? {})) {
        if (!covered.some((file) => posix.basename(file) === name))
          bad.push(`${posix.join(posix.dirname(asset.path), name)} (missing)`);
      }
    }
  }
  return bad;
}
