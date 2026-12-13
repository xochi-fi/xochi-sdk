/**
 * Round country flags for the Preferences picker: flag-icons 7.6.0 1x1 SVGs
 * (MIT; licenses/assets.json, licenses/flag-icons-MIT.txt), by ISO 3166-1
 * alpha-2. Emitted as files, never inlined; each loads only when its row is
 * on screen.
 */
const FILES = import.meta.glob<string>("./*.svg", {
  eager: true,
  import: "default",
  query: "?no-inline",
});

const FLAGS: ReadonlyMap<string, string> = new Map(
  Object.entries(FILES).map(([path, url]) => [path.slice(2, 4).toUpperCase(), url]),
);

/** The flag for `country`, or undefined (the picker then shows its code). */
export function flagFor(country: string): string | undefined {
  return FLAGS.get(country);
}
