/**
 * The Candidate D swap card's own parts (`look: "candidate-d"`, staging only;
 * `look.ts`), drawn after Jan's artboard v2.1. SwapPanel renders these in
 * place of the classic markup only in that look, so classic is unchanged.
 * State and handlers stay SwapPanel's (useSwapPanel); nothing here decides.
 *
 * - SettlementSegments: Public / Stealth / Shielded as one WAI-ARIA radio
 *   group (roving tabindex; arrows, Home and End move and choose, skipping an
 *   option that is unavailable). Shielded is today's zk.money route (D8).
 * - WalletChip: the From card's wallet: nothing while disconnected (the
 *   coral main action is the page's one connect ask); once connected, the short address (opening the wallet's account sheet, or
 *   the network switcher on an unsupported network) and Disconnect, one tap
 *   with no confirmation for now (the wallet sheet, D6, comes in PR 4). A
 *   host that owns the wallet UI gets the address alone.
 * - FieldNote: one inline note, an icon and words (never colour alone):
 *   Outside limits, Exceeds balance and the
 *   quote's New quote in Ns (a timer, never announced per tick).
 * - BalanceLine: Balance with its coin icon.
 */

import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useAccount } from "wagmi";
import { WalletSheet, type WalletSheetStep } from "./WalletSheet.js";

export type SettlementOption = "public" | "stealth" | "shielded";

interface SegmentOption {
  id: SettlementOption;
  label: string;
  /** The option's own name for assistive tech: what it hides. */
  description: string;
  /** Short visible contrast between the three choices. */
  hint: string;
  icon: ReactNode;
  disabled: boolean;
  /** The reason an unavailable option says, or why it is described. */
  describedBy?: string;
  title?: string;
}

const EyeIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M1 6s1.8-3.5 5-3.5S11 6 11 6s-1.8 3.5-5 3.5S1 6 1 6Z" />
    <circle cx="6" cy="6" r="1.5" />
  </svg>
);

const StealthIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M2 11h20" />
    <path d="M5 11l1.6-6.2a1 1 0 0 1 1.2-.7L12 5l4.2-.9a1 1 0 0 1 1.2.7L19 11" />
    <circle cx="7" cy="17" r="3" />
    <circle cx="17" cy="17" r="3" />
    <path d="M10 17h4" />
  </svg>
);

const ShieldIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M6 1.1 2.1 2.6v3c0 2.5 1.6 4.3 3.9 5.3 2.3-1 3.9-2.8 3.9-5.3v-3Z" />
  </svg>
);

export const SETTLEMENT_ICONS: Record<SettlementOption, () => ReactNode> = {
  public: EyeIcon,
  stealth: StealthIcon,
  shielded: ShieldIcon,
};

export function SettlementSegments({
  options,
  selected,
  onChoose,
  describedBy,
}: {
  options: readonly SegmentOption[];
  selected: SettlementOption;
  onChoose: (option: SettlementOption) => void;
  describedBy?: string;
}) {
  const refs = useRef<Partial<Record<SettlementOption, HTMLButtonElement | null>>>({});
  const live = options.filter((option) => !option.disabled);
  // The chosen option takes the tab stop; if it cannot (unavailable), the
  // first available one does, so the group is always reachable.
  const tabStop = live.some((option) => option.id === selected) ? selected : live[0]?.id;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // From the radio that has focus, else the chosen one: a choice the panel
    // refused (it stays on the old option) must not hold focus in place.
    const focused =
      event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>("[data-option]")?.dataset.option
        : undefined;
    const from = live.some((option) => option.id === focused) ? focused : selected;
    const current = live.findIndex((option) => option.id === from);
    let next: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown")
      next = current < 0 ? 0 : (current + 1) % live.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
      next = current < 0 ? live.length - 1 : (current - 1 + live.length) % live.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = live.length - 1;
    if (next === null || live.length === 0) return;
    event.preventDefault();
    const option = live[next];
    if (option === undefined) return;
    refs.current[option.id]?.focus();
    if (option.id !== selected) onChoose(option.id);
  };

  return (
    <div
      className="cd-segments"
      role="radiogroup"
      aria-label="Settlement privacy"
      aria-describedby={describedBy}
      onKeyDown={onKeyDown}
    >
      {options.map((option) => {
        const checked = option.id === selected;
        return (
          <button
            key={option.id}
            ref={(element) => {
              refs.current[option.id] = element;
            }}
            type="button"
            role="radio"
            className="cd-segment"
            data-option={option.id}
            aria-checked={checked}
            aria-describedby={option.describedBy}
            disabled={option.disabled}
            tabIndex={option.id === tabStop ? 0 : -1}
            title={option.title}
            onClick={() => {
              if (!checked) onChoose(option.id);
            }}
          >
            {option.icon}
            <span className="cd-segment__copy">
              <span>{option.label}</span>
              <span className="cd-segment__hint" aria-hidden="true">
                {option.hint}
              </span>
            </span>
            <span className="sr-only">, {option.description}</span>
          </button>
        );
      })}
    </div>
  );
}

const WalletIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.1"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M2.9 3.1 8.2 1.7a.8.8 0 0 1 1 .8v.6" />
    <rect x="1.5" y="3.1" width="9" height="7.2" rx="1.2" />
    <path d="M10.5 5.6H8.6a1.1 1.1 0 0 0 0 2.2h1.9" />
  </svg>
);

const UnplugIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m19 5 3-3" />
    <path d="m2 22 3-3" />
    <path d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z" />
    <path d="M7.5 13.5 10 11" />
    <path d="M10.5 16.5 13 14" />
    <path d="m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z" />
  </svg>
);

/**
 * The From card's wallet: the address and Disconnect once connected. Empty
 * while disconnected: the coral main action is the one connect ask.
 */
export function WalletChip({
  address,
  hostOwnsWallet,
  balance = null,
  settings,
}: {
  address: string | undefined;
  /** The embedding page owns connect and disconnect: no Disconnect here. */
  hostOwnsWallet: boolean;
  /** The From token's balance as the card states it, for the wallet sheet. */
  balance?: string | null;
  /** Wallet-scoped settings for the sheet (the high-fee reset). */
  settings?: ReactNode;
}) {
  const { chain } = useAccount();
  const [sheet, setSheet] = useState<WalletSheetStep | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const detailsRef = useRef<HTMLButtonElement>(null);
  const disconnectRef = useRef<HTMLButtonElement>(null);
  if (address === undefined) return null;
  const short = `${address.slice(0, 6)}…${address.slice(-4)}`;
  // wagmi leaves `chain` unset on a network outside the config.
  const unsupported = chain === undefined;
  // A host-owned wallet with nothing to set is the address only.
  if (hostOwnsWallet && settings === undefined)
    return (
      <span className="cd-wallet cd-wallet--static">
        <WalletIcon />
        <span className="sr-only">Wallet </span>
        <span>{short}</span>
      </span>
    );
  const openSheet = (step: WalletSheetStep, from: HTMLButtonElement | null): void => {
    opener.current = from;
    setSheet(step);
  };
  return (
    <span className="cd-wallet-group" role="group" aria-label="Wallet">
      {/* The wallet sheet (D6): details, copy, network (or Switch network on
          one the app does not support), balance and Disconnect. */}
      <button
        ref={detailsRef}
        type="button"
        className="cd-wallet"
        onClick={() => openSheet("details", detailsRef.current)}
        aria-haspopup="dialog"
        aria-expanded={sheet === "details"}
        aria-label={
          unsupported
            ? `Wallet ${short} on an unsupported network, details`
            : `Wallet ${short}, details`
        }
      >
        <WalletIcon />
        <span>{short}</span>
      </button>
      {!hostOwnsWallet && (
        <button
          ref={disconnectRef}
          type="button"
          className="cd-wallet cd-wallet--disconnect"
          onClick={() => openSheet("confirm", disconnectRef.current)}
          aria-haspopup="dialog"
          aria-expanded={sheet === "confirm"}
          aria-label="Disconnect wallet"
          title="Disconnect"
        >
          <UnplugIcon />
        </button>
      )}
      <WalletSheet
        open={sheet !== null}
        step={sheet ?? "details"}
        balance={balance}
        hostOwnsWallet={hostOwnsWallet}
        settings={settings}
        onClose={() => {
          setSheet(null);
          // Back to the opener while it is still there (a disconnect removes it).
          requestAnimationFrame(() => {
            if (opener.current?.isConnected) opener.current.focus();
          });
        }}
        portalTarget={detailsRef.current}
      />
    </span>
  );
}

const WarnIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.3"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M6 1.5 11 10.5H1Z" />
    <path d="M6 5v2.4" />
    <circle cx="6" cy="8.9" r="0.35" fill="currentColor" />
  </svg>
);

/** The quote timer: a ring that empties toward the refresh. */
const TimerIcon = ({ fraction }: { fraction: number }) => (
  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
    <circle className="cd-timer__track" cx="6" cy="6" r="4.5" fill="none" strokeWidth="1.5" />
    <circle
      cx="6"
      cy="6"
      r="4.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeDasharray={`${(28.3 * Math.min(1, Math.max(0, fraction))).toFixed(2)} 28.3`}
      transform="rotate(-90 6 6)"
    />
  </svg>
);

export type FieldNoteKind = "limits" | "balance" | "timer";

export const FIELD_NOTE_TEXT: Record<Exclude<FieldNoteKind, "timer">, string> = {
  limits: "Outside limits",
  balance: "Exceeds balance",
};

/** An amount's value in dollars, under it (`≈ $99.78`); nothing when no live price. */
export function UsdNote({ value }: { value: number | null }) {
  if (value === null || !(value > 0)) return null;
  return (
    <span className="cd-note cd-note--usd">
      {`≈ $${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
    </span>
  );
}

/** One inline note: icon and words, never colour alone. */
export function FieldNote(
  props:
    | { kind: "limits" | "balance"; detail?: string | null }
    | { kind: "timer"; seconds: number; total: number; short?: boolean },
) {
  if (props.kind === "timer") {
    // Short beside the dollar value: the ring and the seconds (the name says it in full).
    const text =
      props.seconds > 0
        ? props.short === true
          ? `${props.seconds}s`
          : `New quote in ${props.seconds}s`
        : "Updating quote";
    const spoken =
      props.seconds > 0
        ? `New quote in ${props.seconds} ${props.seconds === 1 ? "second" : "seconds"}`
        : "Updating the quote";
    return (
      <span className="cd-note cd-note--timer" role="timer" aria-label={spoken}>
        <TimerIcon fraction={props.total > 0 ? props.seconds / props.total : 0} />
        <span aria-hidden="true">{text}</span>
      </span>
    );
  }
  return (
    <span className="cd-note cd-note--warn" title={props.detail ?? undefined}>
      <WarnIcon />
      <span>{FIELD_NOTE_TEXT[props.kind]}</span>
      {props.detail && <span className="sr-only">: {props.detail}</span>}
    </span>
  );
}

const CoinsIcon = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.1"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <ellipse cx="6" cy="3.4" rx="4" ry="1.6" />
    <path d="M2 3.4v5.2c0 .9 1.8 1.6 4 1.6s4-.7 4-1.6V3.4" />
    <path d="M2 6c0 .9 1.8 1.6 4 1.6s4-.7 4-1.6" />
  </svg>
);

/**
 * "Balance: X SYM", with its coin icon. `label`, when given, is what assistive
 * tech reads instead (e.g. which chain the balance is on).
 */
export function BalanceLine({ text, label }: { text: string; label?: string }) {
  return (
    <span className="cd-balance">
      <CoinsIcon />
      <span aria-hidden={label === undefined ? undefined : true}>Balance: {text}</span>
      {label !== undefined && <span className="sr-only">{label}</span>}
    </span>
  );
}

/** The swap-direction glyph: two arrows, up and down. */
export const FlipIcon = () => (
  <svg
    aria-hidden="true"
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M7 4v16M3.5 7.5 7 4l3.5 3.5M17 20V4M13.5 16.5 17 20l3.5-3.5" />
  </svg>
);
