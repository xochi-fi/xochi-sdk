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
 * revolut.me); a rail without one shows the handle alone.
 */
const RAIL_LINKS: Record<string, (handle: string) => string | undefined> = {
  revolut: (handle) =>
    /^[a-z0-9._-]{1,64}$/i.test(handle) ? `https://revolut.me/${handle}` : undefined,
};

/** `pay` is the exact amount with its currency, every provider decimal (e.g. "3.415765 USD"). */
export function peerPaymentGuide(rail: string, pay: string, handle: string): PeerPaymentGuide {
  const app = railName({ rail: { id: rail, label: rail } });
  const currency = pay.split(" ").at(-1) ?? "";
  const rules: PeerPaymentRule[] = [
    { kind: "do", text: `Use an individual ${app} account that you control.` },
    { kind: "do", text: `Pay from that account before the purchase expires.` },
    { kind: "do", text: `Send exactly ${pay} in a single payment, in ${currency}.` },
    {
      kind: "do",
      text: `Any fees are yours: the seller must receive exactly ${pay}.`,
    },
    { kind: "dont", text: "Don't pay late: a late or unverifiable payment is not refunded." },
    ...(RAIL_RULES[rail] ?? []),
  ];
  const link = RAIL_LINKS[rail]?.(handle);
  return {
    app,
    summary: `Your own ${app} account, one payment, ${currency} only.`,
    rules,
    ...(link ? { link } : {}),
  };
}
