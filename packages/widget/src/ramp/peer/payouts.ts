/** Which currencies Cash out pays on which payout app. */
import { resolveFiatCurrencyBytes32 } from "@zkp2p/sdk";
import type { PeerConfiguration } from "./types.js";

/**
 * Currencies whose wire encoding is verified against Peer (README "Payout
 * currencies"), with the apps each was verified on. This only narrows Peer's
 * catalog: `paysOut` still requires the app to list the currency there.
 */
const VERIFIED_PAYOUTS = {
  USD: "all",
  EUR: ["revolut", "wise"],
  GBP: ["revolut", "wise"],
} as const satisfies Record<string, "all" | readonly string[]>;

export type PayoutCurrency = keyof typeof VERIFIED_PAYOUTS;

export const isPayoutCurrency = (code: string): code is PayoutCurrency =>
  Object.hasOwn(VERIFIED_PAYOUTS, code);

/** Verified payout currencies, in default order. */
export const PAYOUT_CURRENCIES: readonly PayoutCurrency[] =
  Object.keys(VERIFIED_PAYOUTS).filter(isPayoutCurrency);

export function paysOut(
  rails: PeerConfiguration["rails"],
  rail: string,
  currency: string,
): currency is PayoutCurrency {
  if (!isPayoutCurrency(currency) || !Object.hasOwn(rails, rail)) return false;
  const apps: "all" | readonly string[] = VERIFIED_PAYOUTS[currency];
  const hash = resolveFiatCurrencyBytes32(currency).toLowerCase();
  return (
    (apps === "all" || apps.includes(rail)) &&
    (rails[rail].currencies ?? []).some((listed) => listed.toLowerCase() === hash)
  );
}

/** Rails Peer gates on an identity attestation the widget cannot produce. */
export const IDENTITY_RAILS: readonly string[] = ["paypal", "alipay"];
