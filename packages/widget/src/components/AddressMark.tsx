/**
 * AddressMark
 *
 * An account's picture: the avatar its verified name publishes (ENS, GNS or
 * WNS; see lib/recipient/avatar.ts), drawn over the account's jazzicon, the
 * generated identicon MetaMask shows (lib/jazzicon.ts). The jazzicon paints
 * at once and stays underneath, so a slow or failed avatar never leaves a
 * gap: each source that fails to load is logged and the next one is tried,
 * and with none left the jazzicon is what shows.
 *
 * Decorative only (the name or address always sits beside it as text), so it
 * is aria-hidden. Size and shape come from the caller's class: round in Send,
 * a square in the Candidate D wallet overview.
 *
 * Not a look-alike check: 32 bits of the address choose the jazzicon, so an
 * address-poisoning look-alike can be ground to match it, and an avatar is
 * whatever image the name's owner chose. Never offer it as a way to confirm an
 * address; the full text is what identifies it.
 */
import { useEffect, useMemo, useState } from "react";

import { JAZZICON_SIZE, jazzicon, jazziconSeed } from "../lib/jazzicon.js";
import type { AvatarSources } from "../lib/recipient/avatar.js";

export type AddressMarkShape = "round" | "square";

const NO_SOURCES: AvatarSources = [];
/** A source still loading after this long is dropped for the next (some hosts hang, not fail). */
export const AVATAR_LOAD_TIMEOUT_MS = 4_000;

function Jazzicon({ value }: { value: string }) {
  const icon = useMemo(() => jazzicon(jazziconSeed(value)), [value]);
  return (
    <svg
      className="address-mark__jazzicon"
      viewBox={`0 0 ${JAZZICON_SIZE} ${JAZZICON_SIZE}`}
      preserveAspectRatio="xMidYMid slice"
      focusable="false"
    >
      <rect width={JAZZICON_SIZE} height={JAZZICON_SIZE} fill={icon.background} />
      {icon.shapes.map((shape, index) => (
        <rect
          key={index}
          width={JAZZICON_SIZE}
          height={JAZZICON_SIZE}
          transform={shape.transform}
          fill={shape.fill}
        />
      ))}
    </svg>
  );
}

function Avatar({ sources }: { sources: AvatarSources }) {
  // Failures are counted against this list; a new list starts again at its first source.
  const [failed, setFailed] = useState({ sources, count: 0 });
  const [loaded, setLoaded] = useState<string | null>(null);
  const count = failed.sources === sources ? failed.count : 0;
  const src = sources[count];
  const skip = (reason: string) => {
    console.warn(`Avatar source ${count + 1} of ${sources.length} ${reason}.`);
    setFailed({ sources, count: count + 1 });
  };
  useEffect(() => {
    if (!src || loaded === src) return;
    const timer = window.setTimeout(() => skip("timed out"), AVATAR_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
    // skip closes over the current source; the timer restarts only when it changes.
  }, [src, loaded]);
  if (!src) return null;
  // Hidden until it has loaded, so the jazzicon shows instead of an empty box.
  return (
    <img
      key={src}
      className={`address-mark__avatar${loaded === src ? " address-mark__avatar--loaded" : ""}`}
      src={src}
      alt=""
      decoding="async"
      // No cookies (anonymous CORS) and no Referer go to the image host. The
      // fixed hosts (ENS metadata, the gateways) send Access-Control-Allow-Origin: *.
      crossOrigin="anonymous"
      referrerPolicy="no-referrer"
      onLoad={() => setLoaded(src)}
      onError={() => skip("did not load")}
    />
  );
}

export function AddressMark({
  value,
  className,
  shape,
  sources = NO_SOURCES,
}: {
  value: string;
  className: string;
  shape: AddressMarkShape;
  /** Avatar image URLs, best first (useNameAvatar); empty draws the jazzicon alone. */
  sources?: AvatarSources;
}) {
  return (
    <span className={`address-mark address-mark--${shape} ${className}`} aria-hidden="true">
      <Jazzicon value={value} />
      <Avatar sources={sources} />
    </span>
  );
}
