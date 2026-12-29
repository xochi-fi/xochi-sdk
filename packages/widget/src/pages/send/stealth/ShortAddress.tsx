import { useState } from "react";

export const shorten = (value: string) =>
  value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;

/** The tight form, 6 + 4 characters, for narrow space or large text (CSS picks one). */
export const shortenTight = (value: string) =>
  value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;

export function ShortAddress({ value }: { value: string }) {
  const [full, setFull] = useState(false);
  return (
    <button
      type="button"
      className={`stealth-addr${full ? " stealth-addr--full" : ""}`}
      aria-label={value}
      aria-expanded={full}
      onClick={() => setFull((open) => !open)}
    >
      {full ? (
        value
      ) : (
        <>
          <span className="stealth-addr__long" aria-hidden="true">
            {shorten(value)}
          </span>
          <span className="stealth-addr__tight" aria-hidden="true">
            {shortenTight(value)}
          </span>
        </>
      )}
    </button>
  );
}
