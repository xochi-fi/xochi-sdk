/** What opening a sale (`OpenSale.tsx`) and managing it (`ManageSale.tsx`) share. */

import { useEffect, useRef } from "react";
import type { StealthKeys } from "@xochi/signer";
import type { CashoutQuote, CashoutQuoteResult } from "../../../../lib/heldMove/cashout.js";
import type { CashoutTerms, HeldMoveFlags } from "../../../../lib/heldMove/capabilities.js";
import type { HeldDeps } from "../../../../lib/heldMove/flow.js";
import type { HeldPayment } from "../../../../lib/restealth.js";
import { passing, refusalWords, type QuoteRefusal } from "../copy.js";
import type { SendMarks } from "../sendMarks.js";
import type { StealthSales } from "./useStealthSales.js";

export interface CashoutFlowDeps {
  held: HeldDeps;
  heldKeys: (row: HeldPayment) => StealthKeys | null;
  sales: StealthSales;
  setBalance: SendMarks["setBalance"];
  /** The server takes Withdraws (`heldCashoutWithdraw`). */
  canWithdraw: boolean;
  /** What a sale may be; null while the server opens none. */
  terms: CashoutTerms | null;
  /** Both, asked of the server now: its limits can change at any time. */
  readFlags: () => Promise<HeldMoveFlags>;
}

export interface FlowProps {
  deps: CashoutFlowDeps;
  focus?: boolean;
  onBack: () => void;
}

export const refusedState = (refusal: QuoteRefusal) => ({
  status: "refused" as const,
  words: refusalWords(refusal),
  retry: passing(refusal),
});

export const refusalOf = (answer: Extract<CashoutQuoteResult, { ok: false }>): QuoteRefusal =>
  answer.refusal ?? (answer.offline ? "offline" : "unknown");

export const thrown = (): QuoteRefusal => (navigator.onLine === false ? "offline" : "unknown");

/** Drops a quote once the server stops taking it. */
export function useExpiry(quote: CashoutQuote | null, onExpired: () => void) {
  const until = quote?.prepared.validUntil;
  const expired = useRef(onExpired);
  expired.current = onExpired;
  useEffect(() => {
    if (until === null || until === undefined) return;
    const timer = setTimeout(
      () => expired.current(),
      Math.min(Math.max(0, Number(until) * 1000 - Date.now()), 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
  }, [until]);
}
