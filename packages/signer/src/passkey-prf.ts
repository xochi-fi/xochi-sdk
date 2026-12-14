// WebAuthn PRF output intake shared by the passkey modules (`passkey-recipient.ts`,
// `stealth-seed-store.ts`). Internal: not re-exported from the package root.
//
// `getClientExtensionResults().prf.results.*` is an `ArrayBuffer` in practice, but a caller may
// pass any view of one, possibly from another realm (an iframe or a worker). Each output is
// copied once so the caller's buffer is never written and the copy can be zeroed after use.

// The `ArrayBuffer.prototype.byteLength` getter throws on anything without an ArrayBuffer's
// internal slot, whatever its prototype or `Symbol.toStringTag` claims; it holds across realms
// (an iframe's or a worker's buffers), where `instanceof` would not. A SharedArrayBuffer fails it.
const arrayBufferByteLength = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength",
)!.get!;
function isArrayBuffer(value: unknown): value is ArrayBuffer {
  try {
    Reflect.apply(arrayBufferByteLength, value, []);
    return true;
  } catch {
    // The brand check's answer is the throw itself: not an ArrayBuffer.
    return false;
  }
}

/**
 * A private copy of one PRF output of exactly `length` bytes. A detached buffer (transferred
 * away) refuses like a missing output; a TypedArray, DataView or ArrayBuffer of another realm is
 * read like one of this realm. `refuse` receives a detail that never carries an input byte.
 */
export function copyPrfOutput(
  value: unknown,
  length: number,
  refuse: (detail: string) => never,
): Uint8Array {
  if (!ArrayBuffer.isView(value) && !isArrayBuffer(value)) {
    const kind = value === null ? "null" : Array.isArray(value) ? "an array" : `a ${typeof value}`;
    return refuse(`expected an ArrayBuffer or a view of one, got ${kind}`);
  }
  let bytes: Uint8Array;
  try {
    bytes = ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : new Uint8Array(value);
  } catch (e) {
    // Reading a detached buffer or view throws a TypeError (possibly another realm's).
    if (!(e instanceof Error) || e.name !== "TypeError") throw e;
    return refuse("the buffer is detached");
  }
  if (bytes.length !== length) refuse(`expected ${length} bytes, got ${bytes.length}`);
  return bytes.slice();
}
