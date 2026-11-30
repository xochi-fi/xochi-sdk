/**
 * Open stealth cash-out orders, persisted so a reload can resume tracking (and cancel).
 *
 * One record per `order_id` in localStorage, written while the order is open and removed at a
 * terminal status. A record holds only what resuming needs: the order id, its status token
 * (an opaque, order-scoped read secret the contract says is safe to keep client-side), the
 * quote hash and expiry that a renewed cancel challenge is checked against, the origin chain,
 * and `paymentRef`, a hash of the announcement's public coordinates used to find the record
 * when that payment's route opens. Never a stealth key, the payout account, the stealth
 * address or the connected wallet. Storage may be unavailable or full: every access is
 * wrapped, and a failure only means no resume.
 */

import { keccak256, toBytes } from "viem";
import type { ChainStealthPayment } from "../../hooks/useStealthScanner.js";

const STORAGE_KEY = "xochi:stealth-cashout:orders:v1";

export interface StoredCashoutOrder {
  orderId: string;
  statusToken: string;
  paymentRef: string;
  quoteHash: string;
  /** Unix seconds, decimal. */
  quoteExpiresAt: string;
  originChainId: number;
}

const BYTES32 = /^0x[0-9a-f]{64}$/;

const valid = (o: unknown): o is StoredCashoutOrder => {
  if (typeof o !== "object" || o === null) return false;
  const r = o as Record<string, unknown>;
  return (
    typeof r.orderId === "string" &&
    BYTES32.test(r.orderId) &&
    typeof r.statusToken === "string" &&
    r.statusToken.length > 0 &&
    r.statusToken.length <= 512 &&
    typeof r.paymentRef === "string" &&
    BYTES32.test(r.paymentRef) &&
    typeof r.quoteHash === "string" &&
    BYTES32.test(r.quoteHash) &&
    typeof r.quoteExpiresAt === "string" &&
    /^(0|[1-9][0-9]{0,19})$/.test(r.quoteExpiresAt) &&
    typeof r.originChainId === "number" &&
    Number.isSafeInteger(r.originChainId)
  );
};

function readAll(): Record<string, StoredCashoutOrder> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, StoredCashoutOrder] =>
          valid(entry[1]) && entry[0] === entry[1].orderId,
      ),
    );
  } catch {
    return {};
  }
}

function writeAll(orders: Record<string, StoredCashoutOrder>): void {
  try {
    if (Object.keys(orders).length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(orders));
  } catch {
    // Storage unavailable or full: the order continues at Riddler; only resume is lost.
  }
}

/** A stable reference to a scanned payment, without storing the stealth address. */
export function cashoutPaymentRef(payment: ChainStealthPayment): string {
  const { txHash, logIndex } = payment.announcement;
  return keccak256(toBytes(`${payment.chainId}:${txHash.toLowerCase()}:${String(logIndex)}`));
}

export function saveCashoutOrder(order: StoredCashoutOrder): void {
  if (!valid(order)) return;
  writeAll({ ...readAll(), [order.orderId]: order });
}

export function removeCashoutOrder(orderId: string): void {
  const all = readAll();
  if (!(orderId in all)) return;
  delete all[orderId];
  writeAll(all);
}

/** The open order for a payment, if one was saved. */
export function findCashoutOrder(paymentRef: string): StoredCashoutOrder | null {
  return Object.values(readAll()).find((o) => o.paymentRef === paymentRef) ?? null;
}
