/**
 * Rate-limit keys for client addresses.
 *
 * An IPv4 address (also IPv4-mapped IPv6, `::ffff:a.b.c.d`) is its own key.
 * An IPv6 address is keyed on its /64: one subscriber usually holds a whole
 * /64, so per-address budgets would let one host mint unlimited budgets.
 * Anything that is not an IP address is refused (`null`), so a malformed proxy
 * header never becomes a fresh budget.
 */

import { isIPv4, isIPv6 } from "node:net";

/** Expand an IPv6 address (no zone) to its eight 16-bit groups. */
function ipv6Groups(address: string): number[] | null {
  let text = address;
  // A trailing dotted quad (`::ffff:1.2.3.4`) becomes two hex groups.
  const lastColon = text.lastIndexOf(":");
  const quad = text.slice(lastColon + 1);
  if (quad.includes(".")) {
    if (!isIPv4(quad)) return null;
    const [a, b, c, d] = quad.split(".").map(Number) as [number, number, number, number];
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] =>
    part === "" ? [] : part.split(":").map((group) => Number.parseInt(group, 16));
  const head = parse(halves[0] ?? "");
  const rest = halves.length === 2 ? parse(halves[1] ?? "") : [];
  const zeros = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (zeros < 0) return null;
  const groups = [...head, ...Array<number>(zeros).fill(0), ...rest];
  if (groups.length !== 8 || groups.some((group) => Number.isNaN(group) || group > 0xffff)) {
    return null;
  }
  return groups;
}

/** The rate-limit key for `address`, or `null` when it is not an IP address. */
export function clientKey(address: string): string | null {
  const trimmed = address.trim();
  if (isIPv4(trimmed)) return trimmed;
  const bare = trimmed.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  if (!isIPv6(bare)) return null;
  const groups = ipv6Groups(bare.toLowerCase());
  if (groups === null) return null;
  const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (mapped) {
    const [hi, lo] = [groups[6] as number, groups[7] as number];
    return `${String(hi >> 8)}.${String(hi & 0xff)}.${String(lo >> 8)}.${String(lo & 0xff)}`;
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}

/**
 * The network prefix of a client key, for budgets one subscriber's wider
 * allocation shares: an IPv6 key (its /64) becomes its /48, an IPv4 address
 * its /24.
 */
export function prefixKey(key: string): string {
  if (key.endsWith("::/64")) {
    return `${key.slice(0, -"::/64".length).split(":").slice(0, 3).join(":")}::/48`;
  }
  const octets = key.split(".");
  if (octets.length === 4) return `${octets.slice(0, 3).join(".")}.0/24`;
  return key;
}
