import type { TokenInfo } from "../rows.js";
import { STEALTH_SEND_COPY as COPY } from "../copy.js";
import type { CashoutTerms, HeldMoveFlags } from "../../../../lib/heldMove/capabilities.js";
import { isCashoutUsdc } from "../../../../ramp/peer/cashoutMarket.js";
import { PRIVATE_SALE_APPS } from "../../../../ramp/offramp/privateSale.js";
import { heldId, type StealthRow } from "../rows.js";
import { salePhase } from "../../../../ramp/offramp/escrowSales.js";
import { sellsFrom, type StealthSale, type StealthSales } from "./useStealthSales.js";

export const SALE_USDC: TokenInfo = { symbol: "USDC", decimals: 6 };

/** An open sale as the lists show it: what is left of it, "Selling", and View. */
export interface SaleRow {
  id: string;
  chainId: number;
  /** Null until it is read. */
  amount: bigint | null;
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
    const phase = sale.facts && salePhase(sale.facts);
    // Its money is listed as the payment it is again.
    if (phase === "returned") return [];
    const over = phase === "delivered";
    return {
      id: `sale:${sale.depositId}`,
      chainId: sale.row.chainId,
      amount: sale.facts && BigInt(over ? sale.facts.filled : sale.facts.remaining),
      info: SALE_USDC,
      tag: over ? COPY.sold : COPY.selling,
      ...(onView && { onView: () => onView(sale) }),
    };
  });

/** The apps offered here that the server takes too, in tile order. */
export const saleApps = (terms: CashoutTerms | null): string[] =>
  Object.keys(PRIVATE_SALE_APPS).filter((app) => terms?.apps.includes(app));

/**
 * A held payment this build can sell, once the server takes cash-outs and its address is known to
 * have no sale to stop. Its Send status still applies.
 */
export const canCashOut = (
  row: StealthRow,
  flags: HeldMoveFlags,
  { sales, unsearched }: Pick<StealthSales, "sales" | "unsearched">,
): boolean =>
  flags.heldCashout &&
  saleApps(flags.cashoutTerms).length > 0 &&
  row.kind === "held" &&
  isCashoutUsdc(row) &&
  !unsearched.has(heldId(row.held)) &&
  !sellsFrom(row.held, sales);
