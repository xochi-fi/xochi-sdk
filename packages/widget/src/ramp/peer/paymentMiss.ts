/**
 * Why Peer found no payment for a purchase, in plain words: the line the
 * payment step shows, and the issue a support mail starts with. The codes are
 * the provider's (`paymentMiss`); anything else reads as a check that failed.
 */

export interface PaymentMiss {
  reason: string;
  /** Currency codes of the payments that missed on currency. */
  currencies: readonly string[];
}

/**
 * `send` is what the buyer was asked for ("3.10 USD"); `app` the payment app
 * ("Revolut"); `payee` the account this order pays, when known.
 */
export function paymentMissText(
  miss: PaymentMiss,
  send: string,
  app: string,
  payee?: string,
): string {
  const expected = send.split(" ").at(-1) ?? "";
  const seen = miss.currencies.filter((code) => code !== expected);
  switch (miss.reason) {
    case "currency":
      return seen.length > 0
        ? `Paid in ${seen.join(" or ")}, not ${expected}.`
        : `Not paid in ${expected}.`;
    case "amount":
      return `No payment of exactly ${send}.`;
    case "recipient":
      return payee ? `Paid to another account, not ${payee}.` : "Paid to another account.";
    case "not_completed":
      return `Payment still pending in ${app}.`;
    case "date_window":
      // Revolut lists a transfer still pending without its completion date.
      return `No payment since this order. Pending in ${app}? Capture again once it’s done.`;
    case "no_row":
      return `No ${send} payment found in ${app}.`;
    case "ambiguous_rows":
      return `More than one ${send} payment found.`;
    case "no_index":
      // The host page's Peer bridge predates originalIndex (widget-lib < 0.18.2).
      return `This page can’t verify ${app} payments yet.`;
    case "refused":
      return "Peer didn’t accept that payment.";
    case "not_sent":
      return "Nothing sent. Capture again.";
    case "capture_expired":
      return "That list expired. Capture again.";
    case "extension_error":
      return `Peer couldn’t read ${app}.`;
    case "no_history":
      return `Peer didn’t read ${app} in time.`;
    case "intent_expired":
      return "The order expired.";
    default:
      return "Peer couldn’t check the payment.";
  }
}
