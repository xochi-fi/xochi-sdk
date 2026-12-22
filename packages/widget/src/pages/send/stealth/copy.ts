import type { HeldCode } from "../../../lib/heldMove/wire.js";

/** Words from the stealth-send design. `NEW:` marks a string awaiting the owner's approval. */
export const STEALTH_SEND_COPY = {
  title: "Stealth",
  subtitle: "Separate from your wallet.",
  send: "Send",
  sending: "Sending",
  tryTomorrow: "Try tomorrow",
  tooSmall: "Too small",
  arriving: "Arriving",
  locked: "Sign to unlock. Free.",
  unlock: "Unlock",
  empty: "No payments yet.",
  share: "Share address",
  sendTitle: (amount: string) => `Send ${amount}`,
  placeholder: "Name or address",
  myWallet: "My wallet",
  notFound: "No wallet found.",
  fee: "Fee",
  free: "Free",
  arrives: "Arrives",
  mustAccept: (symbol: string, chain: string) => `Must accept ${symbol} on ${chain}.`,
  linksWallet: "Publicly links your wallet.",
  linksLast: "Links to your last payment.",
  newAddress: "New address each time",
  hold: "Hold to send",
  holding: "Keep holding",
  sendingTitle: (amount: string) => `Sending ${amount}`,
  dontSendAgain: "Don't send again.",
  offline: "Offline. Don't send again.",
  sentTitle: (amount: string) => `Sent ${amount}`,
  sentTo: (to: string) => `To ${to}`,
  done: "Done",
  view: "View",
  notSent: "Not sent",
  stillHere: "Your payment is still here.",
  tryAgain: "Try again",
  feeHigh: "Fees are high. Try later.",
  budget: "Try tomorrow (limit resets at 00:00 UTC)",
  notFree: "Can't be sent free.",
  /** NEW: fee_charged above 0 on a failed send (the design names it, without the exact words). */
  feeTaken: (amount: string) => `Fee taken: ${amount}`,
  /** NEW: a refusal the design table leaves out and retrying cannot fix; a pasted `st:` with no normal address. */
  cantSend: "Can't be sent.",
  /** NEW: a refusal that may pass later (rate limit, paymaster, sponsor down, lookup down). */
  tryLater: "Try later.",
  /** The clipboard button's label, as in SendForm. */
  paste: "Paste",
  /** NEW (screen-reader label only): the back arrow. */
  back: "Back",
} as const;

export type QuoteRefusal = HeldCode | "offline" | "unknown";

/** List status for a row whose last quote was refused, when the design names one. */
export function rowStatus(refusal: QuoteRefusal | undefined): string | null {
  if (refusal === "daily_budget_exhausted") return STEALTH_SEND_COPY.tryTomorrow;
  if (refusal === "fee_too_high") return STEALTH_SEND_COPY.tooSmall;
  return null;
}

const LATER: ReadonlySet<QuoteRefusal> = new Set([
  "move_too_costly",
  "sponsorship_unavailable",
  "paymaster_refused",
  "rate_limited",
  "bundler_unavailable",
  "temporarily_unavailable",
  "offline",
  "unknown",
]);

export function refusalWords(refusal: QuoteRefusal): string {
  if (refusal === "fee_too_high") return STEALTH_SEND_COPY.feeHigh;
  if (refusal === "daily_budget_exhausted") return STEALTH_SEND_COPY.budget;
  if (refusal === "free_move_used" || refusal === "not_eligible") return STEALTH_SEND_COPY.notFree;
  return LATER.has(refusal) ? STEALTH_SEND_COPY.tryLater : STEALTH_SEND_COPY.cantSend;
}
