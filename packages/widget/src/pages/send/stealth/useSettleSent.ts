import { useEffect, useRef } from "react";
import { SALE_LEFTOVER } from "../../../lib/heldMove/cashout.js";
import { saleSettled, sentSettled, type PendingReads } from "../../../lib/heldMove/pending.js";
import type { HeldPayment } from "../../../lib/restealth.js";
import { clearSent, isSent, markDust, sentRecord } from "../../../lib/stealthSent.js";
import { heldId } from "./rows.js";
import type { SendMarks } from "./sendMarks.js";

const SETTLE_MS = 30_000;

/**
 * While `watching`, checks held rows marked Sending until the chain settles them. `moved`
 * holds the addresses a Withdraw can have refilled since the scan.
 */
export function useSettleSent(
  { held, moved }: { held: readonly HeldPayment[]; moved: readonly HeldPayment[] },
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
  const shown = useRef(new Set<string>());
  useEffect(() => {
    if (!watchKey) return;
    const settle = async (row: HeldPayment) => {
      const id = heldId(row);
      const record = sentRecord(id);
      if (!record) return;
      if (record.sale !== undefined) {
        const result = await saleSettled(record, row, reads).catch(() => null);
        // Seen before it is final: shown once, and still marked.
        const early = `${id}:${record.sale}`;
        if (!result || (!result.final && shown.current.has(early))) return;
        shown.current.add(early);
        if (result.final) {
          clearSent(id);
          if (result.balance > 0n && result.balance <= SALE_LEFTOVER)
            markDust(id, undefined, result.balance);
        }
        for (const depositId of result.opened) saleRef.current?.(row, depositId);
        return setBalance(row, result.balance);
      }
      const result = await sentSettled(record, row, reads).catch(() => null);
      if (!result?.settled) return;
      clearSent(id);
      const before = record.balance === undefined ? row.amount : BigInt(record.balance);
      if (result.balance > 0n && result.balance < before) markDust(id, undefined, result.balance);
      setBalance(row, result.balance);
    };
    const check = () => {
      for (const row of watchedRef.current) void settle(row);
    };
    check();
    const timer = setInterval(check, SETTLE_MS);
    return () => clearInterval(timer);
  }, [watchKey, reads, setBalance]);
}
