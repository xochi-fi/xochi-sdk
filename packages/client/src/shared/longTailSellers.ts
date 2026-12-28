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
 * Keyed by venue, then by DEPLOYMENT (the venue's API origin, e.g.
 * `https://riddler.axol.io`), then by ORIGIN chain (the chain the pull runs
 * on). Each deployment holds its own seller wallets and may share an origin
 * chain with another deployment, so a seller pinned for one deployment is no
 * authorization on another, and a seller legitimate on one chain is none on
 * another. A window is `[valid_from, valid_until]` in integer Unix seconds,
 * both inclusive, exactly as the venue publishes it. Size `valid_until` to
 * cover the quote expiry plus the venue's `pull_deadline_buffer_seconds`
 * (Riddler default 300): the Permit2 deadline must fall inside the window.
 *
 * An unlisted deployment or chain trusts no seller, so firm long-tail stays off
 * there. An entry is added only from values the venue's operator provided out
 * of band and the owner reviewed, never copied from a discovery response.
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

/** Seller pins by deployment origin (`https://host[:port]`, lowercase, no path). */
export type LongTailDeploymentPins = Readonly<Record<string, LongTailSellerPinMap>>;

export const TRUSTED_LONG_TAIL_SELLERS: Readonly<Record<LongTailVenue, LongTailDeploymentPins>> =
  Object.freeze({
    riddler: Object.freeze({
      "https://riddler.axol.io": Object.freeze({
        // Arbitrum AtomicSeller (item 546). Deploy tx
        // 0x3012fab3eac7af7b5233764f319504dfb8e7d6070832b2c258c34af30ffac4ff,
        // block 535003286 (timestamp 1797751773 = valid_from); runtime codehash
        // 0xcf2c8ee22f733316af2452d677aa470361b83f020be7c076b69d36ed97221f9b.
        // No rotation is planned, so valid_until is the largest bound the window
        // shape admits (Number.MAX_SAFE_INTEGER): every Permit2 deadline
        // (expires_at + pull_deadline_buffer_seconds) a validator accepts, and
        // every window the venue may advertise, ends at or before it.
        42161: Object.freeze([
          Object.freeze({
            seller: "0x8Cb3C058Ba992e0A0E1e3Ea2AeE821aE1979206D",
            valid_from: 1797751773,
            valid_until: Number.MAX_SAFE_INTEGER,
          }),
        ]),
      }),
    }),
  });

const NO_PINS: LongTailSellerPinMap = Object.freeze({});

/**
 * The deployment key for a venue base URL: its https origin, or null for
 * anything else (a path, credentials, another scheme), which pins nothing.
 */
export function longTailDeploymentKey(baseUrl: string | null | undefined): string | null {
  if (!baseUrl) return null;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  return url.origin;
}

/**
 * The seller pins for one deployment of a venue. An unknown, missing or
 * malformed deployment gets none, so it can admit nothing.
 */
export function longTailSellerPinsFor(
  baseUrl: string | null | undefined,
  venue: LongTailVenue = "riddler",
  trusted: Readonly<Record<LongTailVenue, LongTailDeploymentPins>> = TRUSTED_LONG_TAIL_SELLERS,
): LongTailSellerPinMap {
  const key = longTailDeploymentKey(baseUrl);
  if (key === null) return NO_PINS;
  const deployments = trusted[venue];
  return Object.prototype.hasOwnProperty.call(deployments, key)
    ? (deployments[key] ?? NO_PINS)
    : NO_PINS;
}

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
  pins: LongTailSellerPinMap,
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
 * A venue's advertised seller windows for `chainId` when they may admit a firm
 * long-tail quote, else null: at least one is advertised, and EVERY advertised
 * window is pinned. One unpinned window refuses the chain, since the venue may
 * pick any advertised seller for the next quote.
 */
export function pinnedAdvertisedSellers(
  advertised: unknown,
  chainId: number,
  pins: LongTailSellerPinMap,
): readonly LongTailSellerWindow[] | null {
  if (typeof advertised !== "object" || advertised === null) return null;
  const windows: unknown = (advertised as Record<string, unknown>)[String(chainId)];
  return Array.isArray(windows) &&
    windows.length > 0 &&
    windows.every(
      (window): window is LongTailSellerWindow =>
        isLongTailSellerWindowShape(window) && isPinnedLongTailSellerWindow(window, chainId, pins),
    )
    ? windows
    : null;
}

/** Whether `pinnedAdvertisedSellers` admits the chain. */
export function advertisedLongTailSellersPinned(
  advertised: unknown,
  chainId: number,
  pins: LongTailSellerPinMap,
): boolean {
  return pinnedAdvertisedSellers(advertised, chainId, pins) !== null;
}

/**
 * The pinned window that authorizes `spender` to pull on `chainId` from `now`
 * until the Permit2 `deadline`, or null. Independent of discovery.
 */
export function pinnedLongTailSeller(
  spender: unknown,
  deadline: unknown,
  chainId: number,
  pins: LongTailSellerPinMap,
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
 * narrowing", so the allowlist itself applies; an untyped caller's null pins none.
 */
export function trustedLongTailSellerPins(
  callerPins: LongTailSellerPinMap | undefined,
  pins: LongTailSellerPinMap,
): LongTailSellerPinMap {
  if (callerPins === undefined) return pins;
  const out: Record<number, readonly LongTailSellerWindow[]> = {};
  for (const [key, windows] of Object.entries(callerPins ?? {})) {
    const chainId = Number(key);
    if (!Number.isSafeInteger(chainId) || !Array.isArray(windows)) continue;
    const kept = windows.filter((window) => isPinnedLongTailSellerWindow(window, chainId, pins));
    if (kept.length > 0) out[chainId] = kept;
  }
  return out;
}
