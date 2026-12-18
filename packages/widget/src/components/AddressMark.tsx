/**
 * AddressMark
 *
 * A deterministic identicon for an address-like value: one hue derived from
 * the string, drawn as a four-quadrant conic gradient. Decorative only (the
 * address or name always sits beside it as text), so it is aria-hidden. Shape
 * and size come from the caller's class: round in Send, a square in the
 * Candidate D wallet overview. A square mark keeps its quadrants on the axes
 * (a 2x2 block): rotated quadrants in a square read as a crossed box, the
 * placeholder glyph this replaced.
 *
 * Not a look-alike check: the hue is a 360-value hash of the string, so many
 * addresses share a mark and an address-poisoning look-alike can be ground to
 * match one. Never offer it as a way to confirm an address; the full text is
 * what identifies it.
 */

export type AddressMarkShape = "round" | "square";

export function addressHue(value: string): number {
  return [...value].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 0);
}

export function addressMarkBackground(value: string, shape: AddressMarkShape): string {
  const hue = addressHue(value);
  const accent = (hue + 100) % 360;
  const start = shape === "square" ? 0 : hue;
  return `conic-gradient(from ${start}deg, hsl(${hue} 60% 45%) 25%, hsl(${accent} 65% 68%) 0 50%, hsl(${hue} 60% 45%) 0 75%, hsl(${accent} 65% 68%) 0)`;
}

export function AddressMark({
  value,
  className,
  shape,
}: {
  value: string;
  className: string;
  shape: AddressMarkShape;
}) {
  return (
    <span
      className={className}
      aria-hidden="true"
      style={{ background: addressMarkBackground(value, shape) }}
    />
  );
}
