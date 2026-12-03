import type { RampIntent } from "@xochi/client";
import { formatUnits } from "viem";
import { EMBED_PARAM } from "@xochi/widget-lib";
import { parseRampAmount, RAMP_DECIMALS } from "../availability/model.js";
import { isPeerEmbedded } from "./environment.js";

const PREFIX = "#peer-buy?";
const RAIL = /^[a-z][a-z0-9_]{0,63}$/;

/** Re-open the widget on its own origin using the existing Trade mode parameters. */
export function peerBuyHandoffUrl(intent: RampIntent, rail: string): string {
  const url = new URL("/embed", window.location.origin);
  url.searchParams.set(EMBED_PARAM.initialTab, "trade");
  url.searchParams.set(EMBED_PARAM.initialMode, "onramp");
  // Carry only draft inputs. The destination uses its own wallet, discovery,
  // quotes and recovery state. The fragment stays out of the HTTP request.
  const draft = new URLSearchParams({
    amount: formatUnits(BigInt(intent.exact.money.atomic), RAMP_DECIMALS),
    currency: intent.fiat.currency,
    rail,
  });
  url.hash = PREFIX + draft.toString();
  return url.href;
}

export function readPeerBuyHandoff():
  | { amount: string; currency: string; rail: string }
  | undefined {
  if (
    typeof window === "undefined" ||
    isPeerEmbedded() ||
    window.location.pathname !== "/embed" ||
    !window.location.hash.startsWith(PREFIX)
  )
    return;
  const draft = new URLSearchParams(window.location.hash.slice(PREFIX.length));
  const amount = draft.get("amount");
  const currency = draft.get("currency");
  const rail = draft.get("rail");
  if (amount && parseRampAmount(amount) && currency === "USD" && rail && RAIL.test(rail))
    return { amount, currency, rail };
}
