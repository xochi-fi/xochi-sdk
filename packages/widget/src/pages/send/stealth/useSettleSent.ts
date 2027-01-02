import { useEffect, useLayoutEffect, useRef } from "react";
import type { ScanLifetime } from "../../../hooks/useStealthScanner.js";
import { saleSettled, sentSettled, type PendingReads } from "../../../lib/heldMove/pending.js";
import type { HeldPayment } from "../../../lib/restealth.js";
import { clearSent, isSent, markDust, sentRecord } from "../../../lib/stealthSent.js";
import { heldId } from "./rows.js";
import type { SendMarks } from "./sendMarks.js";

const SETTLE_MS = 30_000;

export interface SettlementRows {
  authority: ScanLifetime;
  held: readonly HeldPayment[];
  moved: readonly HeldPayment[];
}

/**
 * While `watching`, checks held rows marked Sending until the chain settles them. `moved`
 * holds the addresses a Withdraw can have refilled since the scan.
 */
export function useSettleSent(
  { authority, held, moved }: SettlementRows,
  watching: boolean,
  reads: PendingReads,
  setBalance: SendMarks["setBalance"],
  /** A cash-out opened this sale. */
  onSale?: (row: HeldPayment, depositId: string) => void,
) {
  const watched = watching
    ? [...new Set([...held, ...moved])].filter((row) => isSent(heldId(row)))
    : [];
  const watchKey = watched.map(heldId).join(",");
  const watchedRef = useRef(watched);
  watchedRef.current = watched;
  const saleRef = useRef(onSale);
  saleRef.current = onSale;
  // Leaving the list stops polling, but a check already in flight still belongs to this scan.
  const scope = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    scope.current = new Set();
    return () => {
      scope.current = null;
    };
  }, [authority]);

  useEffect(() => {
    const shown = scope.current;
    if (!watchKey || !shown) return;
    const isCurrent = () => scope.current === shown && !authority.revoked;
    const settle = async (row: HeldPayment) => {
      const id = heldId(row);
      const record = sentRecord(id);
      if (!record) return;
      if (record.sale !== undefined) {
        const result = await saleSettled(record, row, reads, isCurrent).catch(() => null);
        // Seen before it is final: shown once, and still marked.
        const early = `${id}:${record.sale}`;
        if (!isCurrent() || !result || (!result.final && shown.has(early))) return;
        shown.add(early);
        if (result.final) {
          clearSent(id);
          if (result.balance > 0n && result.balance <= BigInt(record.left ?? 0))
            markDust(id, undefined, result.balance);
        }
        for (const depositId of result.opened) saleRef.current?.(row, depositId);
        return setBalance(row, result.balance);
      }
      const result = await sentSettled(record, row, reads, isCurrent).catch(() => null);
      if (!isCurrent() || !result?.settled) return;
      clearSent(id);
      const before = record.balance === undefined ? row.amount : BigInt(record.balance);
      if (result.balance > 0n && result.balance < before) markDust(id, undefined, result.balance);
      setBalance(row, result.balance);
    };
    const check = () => {
      if (!isCurrent()) return;
      for (const row of watchedRef.current) void settle(row);
    };
    check();
    const timer = setInterval(check, SETTLE_MS);
    return () => clearInterval(timer);
  }, [authority, watchKey, reads, setBalance]);
}
