import type { HeldCode } from "../../../lib/heldMove/wire.js";

/** Words from the stealth-send design, as approved by the owner. */
export const STEALTH_SEND_COPY = {
  /** Screen readers only: the Stealth funds chip already names the list. */
  title: "Stealth",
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
  linksWallet: "Publicly links wallet.",
  linksLast: "Links to last payment.",
  newAddress: "New address each time",
  hold: "Hold to send",
  holding: "Keep holding",
  sendingTitle: (amount: string) => `Sending ${amount}`,
  dontSendAgain: "Don't send again.",
  offline: "Offline. Don't send again.",
  sentTitle: (amount: string) => `Sent ${amount}`,
  sentWord: "Sent",
  to: "To",
  sentTo: (to: string) => `To ${to}`,
  done: "Done",
  view: "View",
  notSent: "Not sent",
  stillHere: "Your payment is still here.",
  /** A failed send that still cost a fee (fee_charged above 0). */
  stillHereMinus: (amount: string) => `Still here, minus ${amount}.`,
  tryAgain: "Try again",
  feeHigh: "Fees are high. Try later.",
  budget: "Try tomorrow.",
  notFree: "Can't be sent free.",
  /** A token or network that can't be sent. */
  cantSend: "Can't be sent.",
  /** An address that can't be paid, including a Stealth recipient with no new address possible. */
  cantPay: "Can't pay this address.",
  /** A refusal that may pass later (rate limit, paymaster, sponsor down, sending switched off). */
  tryLater: "Try later.",
  /** A lookup or quote that could not reach the network. */
  offlineShort: "Offline.",
  /** The clipboard button's label, as in SendForm. */
  paste: "Paste",
  // Cash out (item 719): drafts, waiting for the owner.
  cashOut: "Cash out",
  cashOutTitle: "Cash out",
  payoutApp: "Payout app",
  continue: "Continue",
  youGet: "You get",
  /** The buyer pays that name, so they can tie it to this payment. */
  buyerSees: "Buyer sees your name, tied to this payment.",
  /** Peer publishes one fingerprint per payout account. */
  linksPayout: "All sales to this account are publicly linked.",
  privateAccountTip: "Tip: use a payout account only for private sales.",
  holdCashOut: "Hold to cash out",
  cashingOut: "Cashing out",
  dontCashOutAgain: "Don't cash out again.",
  offlineCashOut: "Offline. Don't cash out again.",
  notCashedOut: "Not cashed out",
  nameRefused: "Name not found.",
  selling: "Selling",
  sold: "Sold",
  openingSale: "Opening sale",
  salesUnchecked: "Sales not checked.",
  withdraw: "Withdraw",
  withdrawing: "Withdrawing",
  dontWithdrawAgain: "Don't withdraw again.",
  offlineWithdraw: "Offline. Don't withdraw again.",
  /** When buyers hold the whole rest, Withdraw returns nothing yet but takes no new buyer. */
  stopSelling: "Stop selling",
  returns: "Returns",
  staysHere: "Stays here",
  // A sale at the live rate (EUR), approved by the owner.
  /** Beside the rate now. */
  market: "Market",
  /** Beside the least the sale can bring. */
  min: "Min",
  rateAtSale: "Rate set at sale.",
  /** No buyer can come until the price feed answers again. */
  ratePaused: "Rate paused.",
  amountHigh: "Amount too high.",
  buyerPaying: "Buyer is paying. Try later.",
  withdrawn: "Withdrawn",
  notWithdrawn: "Not withdrawn",
  stillSelling: "Still for sale.",
  /** Screen-reader label only: the back arrow. */
  back: "Back",
} as const;

export type QuoteRefusal = HeldCode | "offline" | "unknown";

/** A refusal as the list remembers it: until the next 00:00 UTC, when daily limits reset. */
export interface RefusalMark {
  refusal: QuoteRefusal;
  until: number;
}

export const nextUtcMidnight = (now: number) => {
  const day = new Date(now);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1);
};

export const markRefusal = (refusal: QuoteRefusal, now = Date.now()): RefusalMark => ({
  refusal,
  until: nextUtcMidnight(now),
});

/** List status for a row whose last quote was refused, while the refusal holds. */
export function rowStatus(mark: RefusalMark | undefined, now = Date.now()): string | null {
  if (!mark || now >= mark.until) return null;
  return mark.refusal === "daily_budget_exhausted" ? STEALTH_SEND_COPY.tryTomorrow : null;
}

// Not `sponsorship_unavailable`: Riddler's 422 for a chain that does not sponsor (a token
// Pimlico will not take its fee in, with sponsoring off). It reads "Can't be sent.".
const LATER: ReadonlySet<QuoteRefusal> = new Set([
  "move_too_costly",
  "paymaster_refused",
  "rate_limited",
  "bundler_unavailable",
  "temporarily_unavailable",
  "internal_error",
  "rate_out_of_band",
  "cashout_not_enabled",
  "sale_paused",
  "active_intent_blocks_withdrawal",
  "unknown",
]);

/** Refusals about the destination, not the token or network. */
const ADDRESS: ReadonlySet<QuoteRefusal> = new Set([
  "destination_invalid",
  "announcement_invalid",
  "recipient_cannot_move_token",
]);

/** Whether a retry of the same quote may pass: Send becomes Try again. */
export const passing = (refusal: QuoteRefusal) =>
  refusal === "offline" || refusal === "fee_too_high" || LATER.has(refusal);

export function refusalWords(refusal: QuoteRefusal): string {
  if (refusal === "amount_below_minimum") return STEALTH_SEND_COPY.tooSmall;
  if (refusal === "amount_over_cap") return STEALTH_SEND_COPY.amountHigh;
  if (refusal === "active_intent_blocks_withdrawal") return STEALTH_SEND_COPY.buyerPaying;
  if (refusal === "fee_too_high") return STEALTH_SEND_COPY.feeHigh;
  if (refusal === "daily_budget_exhausted") return STEALTH_SEND_COPY.budget;
  if (refusal === "free_move_used" || refusal === "not_eligible") return STEALTH_SEND_COPY.notFree;
  if (refusal === "offline") return STEALTH_SEND_COPY.offlineShort;
  if (ADDRESS.has(refusal)) return STEALTH_SEND_COPY.cantPay;
  return LATER.has(refusal) ? STEALTH_SEND_COPY.tryLater : STEALTH_SEND_COPY.cantSend;
}
