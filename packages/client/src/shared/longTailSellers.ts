/**
 * Long-tail seller trust: the pinned allowlist a firm long-tail quote's seller
 * is checked against (SPEC 2.3, item 312).
 *
 * A firm long-tail quote asks the user to sign a Permit2 pull whose `spender`
 * is the venue's isolated seller wallet: whoever holds that key receives the
 * user's token. The venue advertises its seller windows in discovery
 * (`long_tail_sellers`), but an advertised window is the venue vouching for
 * itself. This list is the trust anchor it is checked against, in the same
 * shape of role as `TRUSTED_STEALTH_FACTORIES`: follow the venue's rotation,
 * but only into a seller and a time span this build already knows.
 *
 * Keyed by venue, then by ORIGIN chain (the chain the pull runs on), because a
 * seller legitimate on one chain is not authorization on another. A window is
 * `[valid_from, valid_until]` in integer Unix seconds, both inclusive, exactly
 * as the venue publishes it.
 *
 * EMPTY BY DEFAULT, so no firm long-tail quote is trusted and firm long-tail
 * stays off. An entry is added only from values the venue's operator provided
 * out of band and the owner reviewed, never copied from a discovery response.
 *
 * ROTATION: ship a build listing the next window beside the current one (they
 * may overlap), let the venue rotate, then drop the expired window. A window
 * the venue advertises past what is pinned here is refused, not trimmed.
 */

/** A venue that may sell a long-tail origin token. */
export type LongTailVenue = "riddler";

/** One seller window: the Permit2 spender on an origin chain, inclusive Unix seconds. */
export interface LongTailSellerWindow {
  seller: string;
  valid_from: number;
  valid_until: number;
}

/** Seller windows by origin chain id. Structurally `LongTailSellerPins` in `@xochi/signer`. */
export type LongTailSellerPinMap = Readonly<
  Partial<Record<number, readonly LongTailSellerWindow[]>>
>;

export const TRUSTED_LONG_TAIL_SELLERS: Readonly<Record<LongTailVenue, LongTailSellerPinMap>> =
  Object.freeze({
    riddler: Object.freeze({}),
  });

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** A well-formed window: non-zero EVM seller, safe-integer bounds, `from <= until`. */
export function isLongTailSellerWindowShape(value: unknown): value is LongTailSellerWindow {
  if (typeof value !== "object" || value === null) return false;
  const { seller, valid_from, valid_until } = value as Partial<LongTailSellerWindow>;
  return (
    typeof seller === "string" &&
    EVM_ADDRESS.test(seller) &&
    !/^0x0{40}$/i.test(seller) &&
    typeof valid_from === "number" &&
    Number.isSafeInteger(valid_from) &&
    valid_from >= 0 &&
    typeof valid_until === "number" &&
    Number.isSafeInteger(valid_until) &&
    valid_from <= valid_until
  );
}

function pinnedWindows(
  chainId: number,
  pins: LongTailSellerPinMap,
): readonly LongTailSellerWindow[] {
  const windows = pins[chainId];
  return Array.isArray(windows) ? windows.filter(isLongTailSellerWindowShape) : [];
}

/**
 * Whether one advertised window is inside a pinned window for the same seller
 * on `chainId`. Case-insensitive on the address; the advertised span must not
 * start earlier or end later than the pinned one.
 */
export function isPinnedLongTailSellerWindow(
  window: unknown,
  chainId: number,
  pins: LongTailSellerPinMap = TRUSTED_LONG_TAIL_SELLERS.riddler,
): boolean {
  if (!isLongTailSellerWindowShape(window)) return false;
  const seller = window.seller.toLowerCase();
  return pinnedWindows(chainId, pins).some(
    (pin) =>
      pin.seller.toLowerCase() === seller &&
      pin.valid_from <= window.valid_from &&
      window.valid_until <= pin.valid_until,
  );
}

/**
 * Whether a venue's advertised seller windows for `chainId` may admit a firm
 * long-tail quote: at least one is advertised, and EVERY advertised window is
 * pinned. One unpinned window refuses the chain, since the venue may pick any
 * advertised seller for the next quote.
 */
export function advertisedLongTailSellersPinned(
  advertised: unknown,
  chainId: number,
  pins: LongTailSellerPinMap = TRUSTED_LONG_TAIL_SELLERS.riddler,
): boolean {
  if (typeof advertised !== "object" || advertised === null) return false;
  const windows: unknown = (advertised as Record<string, unknown>)[String(chainId)];
  return (
    Array.isArray(windows) &&
    windows.length > 0 &&
    windows.every((window) => isPinnedLongTailSellerWindow(window, chainId, pins))
  );
}

/**
 * The pinned window that authorizes `spender` to pull on `chainId` from `now`
 * until the Permit2 `deadline`, or null. Independent of discovery.
 */
export function pinnedLongTailSeller(
  spender: unknown,
  deadline: unknown,
  chainId: number,
  pins: LongTailSellerPinMap = TRUSTED_LONG_TAIL_SELLERS.riddler,
  now = Math.floor(Date.now() / 1000),
): LongTailSellerWindow | null {
  if (typeof spender !== "string" || !EVM_ADDRESS.test(spender)) return null;
  const end =
    typeof deadline === "string" && /^[0-9]{1,16}$/.test(deadline)
      ? Number(deadline)
      : typeof deadline === "number" && Number.isSafeInteger(deadline)
        ? deadline
        : null;
  if (end === null || !Number.isSafeInteger(now) || end < now) return null;
  const who = spender.toLowerCase();
  return (
    pinnedWindows(chainId, pins).find(
      (pin) => pin.seller.toLowerCase() === who && pin.valid_from <= now && end <= pin.valid_until,
    ) ?? null
  );
}

/**
 * Narrow caller-supplied seller pins (a host's configuration) to the pinned
 * allowlist: a caller can drop windows, never add one. Undefined means "no
 * narrowing", so the allowlist itself applies.
 */
export function trustedLongTailSellerPins(
  callerPins: LongTailSellerPinMap | undefined,
  pins: LongTailSellerPinMap = TRUSTED_LONG_TAIL_SELLERS.riddler,
): LongTailSellerPinMap {
  if (callerPins === undefined) return pins;
  const out: Record<number, readonly LongTailSellerWindow[]> = {};
  for (const [key, windows] of Object.entries(callerPins)) {
    const chainId = Number(key);
    if (!Number.isSafeInteger(chainId) || !Array.isArray(windows)) continue;
    const kept = windows.filter((window) => isPinnedLongTailSellerWindow(window, chainId, pins));
    if (kept.length > 0) out[chainId] = kept;
  }
  return out;
}
