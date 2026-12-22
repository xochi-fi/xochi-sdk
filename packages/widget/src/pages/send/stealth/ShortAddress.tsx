import { useState } from "react";

export const shorten = (value: string) =>
  value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;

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
      {full ? value : shorten(value)}
    </button>
  );
}
