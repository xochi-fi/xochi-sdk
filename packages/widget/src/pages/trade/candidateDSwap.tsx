/**
 * The Candidate D swap card's own pieces (`look: "candidate-d"`, staging
 * only; artboard v2.1). SwapPanel renders them only in that look; every hook
 * and model stays SwapPanel's.
 *
 *     Pay                                 [0x7a3F…9c21] [x]
 *     1,250                                  (USDC) [on Base]
 *     /!\ Exceeds balance               Balance 1,000 USDC  All
 *
 * - The wallet chip: the connected account (opens the wallet's account sheet)
 *   and Disconnect, both read from wagmi; absent while disconnected or while
 *   the host owns the wallet UI.
 * - The card foot: one note on the left, the balance (and All, on Pay) on the
 *   right. Notes carry an icon and words, never colour alone: Outside limits
 *   (the order bounds), Exceeds balance (against a balance read), and New
 *   quote in Ns (on Receive, while a quote is held). D5's "Transfer possible"
 *   is not here: the route model never holds the same token on the same
 *   network (it repairs the pair once routes load), so the hint belongs where
 *   that choice is made, the token picker.
 * - The settlement choice is a radio group: arrows, Home and End move and
 *   choose, skipping options that are off; one tab stop.
 */

import { useAccountModal } from "@rainbow-me/rainbowkit";
import type { KeyboardEvent, ReactNode } from "react";
import { useAccount, useDisconnect } from "wagmi";
import { truncateAddress } from "../../utils/format.js";

export type CdNoteKind = "limits" | "balance" | "quote";

const ICONS: Record<CdNoteKind, ReactNode> = {
  // A warning triangle: Outside limits, Exceeds balance.
  limits: (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" className="cd-note__icon">
      <path d="M6 1.5 11 10.5H1Z" />
      <path d="M6 5v2.4" />
      <circle cx="6" cy="8.9" r="0.35" />
    </svg>
  ),
  balance: null,
  // A clock: the next quote.
  quote: (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" className="cd-note__icon">
      <circle cx="6" cy="6" r="4.9" />
      <path d="M6 3.4V6l1.8 1.2" />
    </svg>
  ),
};
ICONS.balance = ICONS.limits;

const WORDS: Record<Exclude<CdNoteKind, "quote">, string> = {
  limits: "Outside limits",
  balance: "Exceeds balance",
};

/** One note, icon and words. */
export function CdNote({
  kind,
  seconds,
}: {
  kind: CdNoteKind;
  /** Seconds to the next quote (kind "quote"). */
  seconds?: number;
}) {
  const text =
    kind === "quote"
      ? seconds === undefined || seconds <= 0
        ? "Updating the quote"
        : `New quote in ${String(seconds)}s`
      : WORDS[kind];
  return (
    <span className="cd-note" data-tone={kind === "quote" ? "quiet" : "warn"}>
      {ICONS[kind]}
      <span>{text}</span>
    </span>
  );
}

/**
 * The card foot: `note` on the left (its live part in `live`, always
 * mounted so a change is announced), `end` (balance, All) on the right.
 */
export function CdCardFoot({
  note,
  live,
  end,
}: {
  note?: ReactNode;
  live?: string;
  end?: ReactNode;
}) {
  return (
    <div className="cd-card-foot">
      <span className="cd-card-foot__note">
        {note}
        <span className="sr-only" role="status">
          {live ?? ""}
        </span>
      </span>
      {end}
    </div>
  );
}

/** The From card's wallet chip: the account, and Disconnect. */
export function CdWalletChip() {
  const { address, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const { openAccountModal } = useAccountModal();
  if (!isConnected || address === undefined) return null;
  const short = truncateAddress(address);
  return (
    <span className="cd-wallet">
      <button
        type="button"
        className="cd-wallet__chip"
        onClick={openAccountModal}
        aria-label={`Wallet ${short}`}
        disabled={openAccountModal === undefined}
      >
        {short}
      </button>
      <button
        type="button"
        className="cd-wallet__off"
        onClick={() => disconnect()}
        aria-label="Disconnect wallet"
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M3 3l6 6M9 3l-6 6" />
        </svg>
      </button>
    </span>
  );
}

export interface CdRadioOption {
  checked: boolean;
  disabled: boolean;
  select: () => void;
}

/**
 * Radio-group attributes for option `index` in the Candidate D look, and
 * classic's toggle-button attribute otherwise, so classic's markup is as it was.
 */
export function radioProps(
  candidateD: boolean,
  options: readonly CdRadioOption[],
  index: number,
): Record<string, unknown> {
  const option = options[index];
  if (option === undefined) return {};
  if (!candidateD) return { "aria-pressed": option.checked };
  const anyChecked = options.some((candidate) => candidate.checked && !candidate.disabled);
  const stop = option.checked || (!anyChecked && index === options.findIndex((o) => !o.disabled));
  return { role: "radio", "aria-checked": option.checked, tabIndex: stop ? 0 : -1 };
}

/** Arrow keys, Home and End over the enabled options: choose and focus. */
export function radioKeyDown(
  event: KeyboardEvent<HTMLElement>,
  options: readonly CdRadioOption[],
): void {
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'));
  const current = buttons.indexOf(event.target as HTMLElement);
  if (current < 0) return;
  const enabled = options.flatMap((option, index) => (option.disabled ? [] : [index]));
  if (enabled.length === 0) return;
  const at = enabled.indexOf(current);
  let next: number | undefined;
  switch (event.key) {
    case "ArrowRight":
    case "ArrowDown":
      next = enabled[(at + 1) % enabled.length];
      break;
    case "ArrowLeft":
    case "ArrowUp":
      next = enabled[(at - 1 + enabled.length) % enabled.length];
      break;
    case "Home":
      next = enabled[0];
      break;
    case "End":
      next = enabled[enabled.length - 1];
      break;
    default:
      return;
  }
  event.preventDefault();
  if (next === undefined || next === current) return;
  buttons[next]?.focus();
  if (!options[next]?.checked) options[next]?.select();
}
