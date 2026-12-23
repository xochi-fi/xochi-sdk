/**
 * An address or hash the user checks: one line, first 10 and last 8 characters.
 * A tap shows it in full and the copy icon always copies it in full; screen
 * readers hear the full value either way. A refused clipboard shows the full
 * value selected instead.
 */

import { useRef, useState, type ReactNode } from "react";
import { TIMEOUTS } from "../config.js";
import { checkedAddress } from "../utils/format.js";
import { CheckIcon, CopyIcon, IconButton } from "./Icons.js";

type CopyState = "idle" | "copied" | "fallback";

export function AddressValue({
  value,
  label,
  short,
  copy = true,
  copyLabel,
  copyValue = value,
  copied = "Copied",
  boxed = false,
  children,
}: {
  value: string;
  /** Names the value: "Deposit address". */
  label: string;
  /** Another short form, where the address is not checked before sending. */
  short?: string;
  copy?: boolean;
  /** The copy icon's accessible name; default `Copy <label>`. */
  copyLabel?: string;
  /** Copied instead of the value, where the icon copies more than it. */
  copyValue?: string;
  /** What is announced after a copy. */
  copied?: string;
  boxed?: boolean;
  /** More icon buttons at the end of the line. */
  children?: ReactNode;
}) {
  const shortened = short ?? checkedAddress(value);
  const [full, setFull] = useState(false);
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const codeRef = useRef<HTMLElement>(null);

  const onCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(copyValue);
      setCopyState("copied");
      setTimeout(() => setCopyState("idle"), TIMEOUTS.clipboardFeedback);
    } catch {
      setCopyState("fallback");
      setFull(true);
      requestAnimationFrame(() => {
        if (codeRef.current) window.getSelection()?.selectAllChildren(codeRef.current);
      });
    }
  };

  return (
    <span className={`address-value${boxed ? " address-value--boxed" : ""}`}>
      {shortened === value ? (
        <span className="address-value__text">
          <code ref={codeRef}>{value}</code>
        </span>
      ) : (
        <button
          type="button"
          className="address-value__text"
          aria-expanded={full}
          aria-label={`${label} ${value}. ${full ? "Shorten" : "Show full address"}`}
          title={value}
          onClick={() => setFull((shown) => !shown)}
        >
          <code ref={codeRef}>{full ? value : shortened}</code>
        </button>
      )}
      {copy && (
        <IconButton
          className="address-value__copy"
          label={copyLabel ?? `Copy ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
          onClick={() => void onCopy()}
        >
          {copyState === "copied" ? <CheckIcon /> : <CopyIcon />}
        </IconButton>
      )}
      {children}
      <span className="sr-only" aria-live="polite">
        {copyState === "copied"
          ? copied
          : copyState === "fallback"
            ? "Copy failed. The full value is shown and selected."
            : ""}
      </span>
    </span>
  );
}
