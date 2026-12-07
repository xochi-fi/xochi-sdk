// Types for `redistribution-lib.mjs` (its test imports it from TypeScript).
export function listFiles(dir: string, base: string): Promise<string[]>;
export function pathMatches(pattern: string, path: string): boolean;
export function unlistedAssets(
  files: readonly string[],
  assets: readonly { path: string }[],
): string[];
