import type { TokenInfo } from "../rows.js";
import { STEALTH_SEND_COPY as COPY } from "../copy.js";
import type { CashoutTerms, HeldMoveFlags } from "../../../../lib/heldMove/capabilities.js";
import { isCashoutUsdc } from "../../../../ramp/peer/cashoutMarket.js";
import { PRIVATE_SALE_APPS } from "../../../../ramp/offramp/privateSale.js";
import type { StealthRow } from "../rows.js";
import { salePhase } from "../../../../ramp/offramp/escrowSales.js";
import type { StealthSale } from "./useStealthSales.js";

export const SALE_USDC: TokenInfo = { symbol: "USDC", decimals: 6 };

/** An open sale as the lists show it: what is left of it, "Selling", and View. */
export interface SaleRow {
  id: string;
  chainId: number;
  amount: bigint;
  info: TokenInfo;
  tag: string;
  /** Absent where Send, which shows the sale, is not. */
  onView?: () => void;
}

export const saleRows = (
  sales: readonly StealthSale[],
  onView?: (sale: StealthSale) => void,
): SaleRow[] =>
  sales.flatMap((sale) => {
    // Unread, it has no amount to show ("Sales not checked." says so if that lasts).
    if (!sale.facts) return [];
    const phase = salePhase(sale.facts);
    // Its money is listed as the payment it is again.
    if (phase === "returned") return [];
    const over = phase === "delivered";
    return {
      id: `sale:${sale.depositId}`,
      chainId: sale.row.chainId,
      amount: BigInt(over ? sale.facts.filled : sale.facts.remaining),
      info: SALE_USDC,
      tag: over ? COPY.sold : COPY.selling,
      ...(onView && { onView: () => onView(sale) }),
    };
  });

/** The apps offered here that the server takes too, in tile order. */
export const saleApps = (terms: CashoutTerms | null): string[] =>
  Object.keys(PRIVATE_SALE_APPS).filter((app) => terms?.apps.includes(app));

/** A held payment this build can sell, once the server takes cash-outs. Its Send status still applies. */
export const canCashOut = (row: StealthRow, flags: HeldMoveFlags): boolean =>
  flags.heldCashout &&
  saleApps(flags.cashoutTerms).length > 0 &&
  row.kind === "held" &&
  isCashoutUsdc(row);
