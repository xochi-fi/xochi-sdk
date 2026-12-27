import type { TokenInfo } from "../rows.js";
import { STEALTH_SEND_COPY as COPY } from "../copy.js";
import type { CashoutTerms, HeldMoveFlags } from "../../../../lib/heldMove/capabilities.js";
import { isCashoutUsdc } from "../../../../ramp/peer/cashoutMarket.js";
import { PRIVATE_SALE_APPS, type SaleCurrency } from "../../../../ramp/offramp/privateSale.js";
import type { StealthRow } from "../rows.js";
import { saleOver, type StealthSale } from "./useStealthSales.js";

export const SALE_USDC: TokenInfo = { symbol: "USDC", decimals: 6 };

/** An open sale as the lists show it: what is left of it, "Selling", and View. */
export interface SaleRow {
  id: string;
  chainId: number;
  amount: bigint;
  info: TokenInfo;
  tag: string;
  onView: () => void;
}

export const saleRow = (sale: StealthSale, onView: (sale: StealthSale) => void): SaleRow => {
  const over = saleOver(sale.facts);
  return {
    id: `sale:${sale.depositId}`,
    chainId: sale.row.chainId,
    amount: sale.facts ? BigInt(over ? sale.facts.filled : sale.facts.remaining) : sale.row.amount,
    info: SALE_USDC,
    tag: over ? COPY.sold : COPY.selling,
    onView: () => onView(sale),
  };
};

/** The apps offered here that the server takes too, in tile order. */
export const saleApps = (terms: CashoutTerms | null, currency: SaleCurrency = "USD"): string[] => {
  const taken = currency === "EUR" ? terms?.euro?.apps : terms?.apps;
  return Object.keys(PRIVATE_SALE_APPS).filter((app) => taken?.includes(app));
};

/** A held payment this build can sell, once the server takes cash-outs. Its Send status still applies. */
export const canCashOut = (row: StealthRow, flags: HeldMoveFlags): boolean =>
  flags.heldCashout &&
  saleApps(flags.cashoutTerms).length > 0 &&
  row.kind === "held" &&
  isCashoutUsdc(row);
