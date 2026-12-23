/**
 * What a buyer must do to pay a Peer seller so the payment verifies: one short
 * line for the payment step, the full list behind its info button, and a
 * payment link where the rail has a documented one.
 *
 * Peer's SDK ships send rules only for Zelle banks, so these are written here
 * from Peer's own payment screen (app.peer.xyz "Complete payment", Revolut,
 * 2026-12-22) and kept to rules that hold for every rail plus each rail's
 * known exclusions. A rule Peer enforces that is missing here costs the buyer
 * their payment, so add to a rail's list, never drop from it.
 */
import { railName } from "../availability/model.js";

export interface PeerPaymentRule {
  /** `do`: required; `dont`: makes the payment unverifiable or penalized. */
  kind: "do" | "dont";
  text: string;
}

export interface PeerPaymentGuide {
  /** The rail's app name, e.g. "Revolut". */
  app: string;
  /** What to send, in the currency's own units, e.g. "3.10". */
  amount: string;
  /** ISO 4217 code of the quote currency, e.g. "USD". */
  currency: string;
  /** One line for the payment step. */
  summary: string;
  /** Everything, for the info button. */
  rules: PeerPaymentRule[];
  /** A link that opens the payee in the rail's app, when the rail has one. */
  link?: string;
}

/** Rail-specific exclusions, on top of the rules every rail shares. */
const RAIL_RULES: Record<string, PeerPaymentRule[]> = {
  revolut: [
    { kind: "do", text: "Pay from your Revolut balance in the Revolut app." },
    {
      kind: "dont",
      text: "Don't pay by card on the Revolut link: Peer can't verify card payments.",
    },
    {
      kind: "dont",
      text: "Don't convert currency: a payment in another currency is penalized 3%.",
    },
    { kind: "dont", text: "Don't pay from a Revolut Business account." },
    { kind: "dont", text: "Don't pay from a Revolut Kids & Teens account." },
    { kind: "dont", text: "Don't pay from a joint or shared Revolut account." },
  ],
};

/**
 * Payment links by rail. Only Revolut's is confirmed (Peer's own screen links
 * revolut.me); a rail without one shows the handle alone. revolut.me prefills
 * its form from `amount` (an integer in the currency's minor units) and
 * `currency` (ISO code), as Revolut's own QR codes do (revolut.me bundle,
 * 2026-12-23): without them the form opens in the payee's base currency.
 */
const RAIL_LINKS: Record<string, (handle: string, payable: PeerPayable) => string | undefined> = {
  revolut: (handle, payable) =>
    /^[a-z0-9._-]{1,64}$/i.test(handle)
      ? `https://revolut.me/${handle}?amount=${payable.minor}&currency=${payable.currency}`
      : undefined,
};

/** A fiat amount a payment app can send: whole minor units of its currency. */
export interface PeerPayable {
  /** Major units with every minor digit, e.g. "3.10". */
  amount: string;
  currency: string;
  /** The same amount in minor units, e.g. 310n. */
  minor: bigint;
  /** Digits after the decimal point (2 for USD, 0 for JPY). */
  digits: number;
}

/** Minor-unit digits of a well-formed ISO 4217 code (Intl's table: USD 2, JPY 0). */
export function currencyDigits(currency: string): number {
  return (
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  );
}

/**
 * The amount to send for `pay` ("3.09119 USD", every provider decimal): rounded
 * UP to the currency's minor unit. No payment app sends 3.09119 USD; 3.10 USD
 * covers it, and the seller must receive at least the quote. `undefined` when
 * `pay` is not "<decimal> <CODE>".
 */
export function peerPayable(pay: string): PeerPayable | undefined {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))? ([A-Z]{3})$/.exec(pay.trim());
  if (!match) return undefined;
  const [, whole, fraction = "", currency] = match;
  const digits = currencyDigits(currency);
  const kept = fraction.slice(0, digits).padEnd(digits, "0");
  const dropped = fraction.slice(digits);
  const minor = BigInt(whole + kept) + (/[1-9]/.test(dropped) ? 1n : 0n);
  const text = minor.toString().padStart(digits + 1, "0");
  const amount = digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`;
  return { amount, currency, minor, digits };
}

/** `pay` is the exact amount with its currency, every provider decimal (e.g. "3.415765 USD"). */
export function peerPaymentGuide(
  rail: string,
  pay: string,
  handle: string,
): PeerPaymentGuide | undefined {
  const payable = peerPayable(pay);
  if (!payable) return undefined;
  const app = railName({ rail: { id: rail, label: rail } });
  const { currency } = payable;
  const send = `${payable.amount} ${currency}`;
  const rules: PeerPaymentRule[] = [
    { kind: "do", text: `Use an individual ${app} account that you control.` },
    { kind: "do", text: `Pay from that account before the purchase expires.` },
    { kind: "do", text: `Send exactly ${send} in a single payment, in ${currency}.` },
    {
      kind: "do",
      text: `Any fees are yours: the seller must receive exactly ${send}.`,
    },
    { kind: "dont", text: "Don't pay late: a late or unverifiable payment is not refunded." },
    ...(RAIL_RULES[rail] ?? []),
  ];
  const link = RAIL_LINKS[rail]?.(handle, payable);
  return {
    app,
    amount: payable.amount,
    currency,
    summary: `Your ${app} account. Pay in ${currency}, not your local currency.`,
    rules,
    ...(link ? { link } : {}),
  };
}
