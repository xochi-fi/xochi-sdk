/** Which currencies Cash out pays on which payout app. */
import { resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
import type { PeerConfiguration } from "./types.js";

/**
 * Payout currencies with the apps each is offered on. EUR and GBP list only the
 * apps checked against Peer (README "Payout currencies"). USD is deliberately
 * open: every app in the catalog that lists it, checked or not. This only
 * narrows the catalog bundled in the pinned SDK (`paysOut`).
 */
const PAYOUTS = {
  USD: "all",
  EUR: ["revolut", "wise"],
  GBP: ["revolut", "wise"],
} as const satisfies Record<string, "all" | readonly string[]>;

export type PayoutCurrency = keyof typeof PAYOUTS;

export const isPayoutCurrency = (code: string): code is PayoutCurrency =>
  Object.hasOwn(PAYOUTS, code);

/** Payout currencies, in default order. */
export const PAYOUT_CURRENCIES: readonly PayoutCurrency[] =
  Object.keys(PAYOUTS).filter(isPayoutCurrency);

export function paysOut(
  rails: PeerConfiguration["rails"],
  rail: string,
  currency: string,
): currency is PayoutCurrency {
  if (!isPayoutCurrency(currency) || !Object.hasOwn(rails, rail)) return false;
  const apps: "all" | readonly string[] = PAYOUTS[currency];
  const hash = resolveFiatCurrencyBytes32(currency).toLowerCase();
  return (
    (apps === "all" || apps.includes(rail)) &&
    (rails[rail].currencies ?? []).some((listed) => listed.toLowerCase() === hash)
  );
}

/** Rails Peer gates on an identity attestation the widget cannot produce. */
export const IDENTITY_RAILS: readonly string[] = ["paypal", "alipay"];
