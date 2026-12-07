// Types for `redistribution-lib.mjs` (its test imports it from TypeScript).
export interface AssetEntry {
  path: string;
  sha256?: string;
  sha256s?: Record<string, string>;
}
export const ASSET_EXTENSIONS: ReadonlySet<string>;
export function listFiles(dir: string, base: string): Promise<string[]>;
export function isAsset(path: string): boolean;
export function pathMatches(pattern: string, path: string): boolean;
export function unlistedAssets(files: readonly string[], assets: readonly AssetEntry[]): string[];
export function recordedHash(asset: AssetEntry, file: string): string | undefined;
export function hashMismatches(
  files: readonly string[],
  assets: readonly AssetEntry[],
  hashOf: (file: string) => string,
): string[];
