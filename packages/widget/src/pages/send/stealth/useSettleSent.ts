import { useEffect, useRef } from "react";
import { sentSettled, type PendingReads } from "../../../lib/heldMove/pending.js";
import type { HeldPayment } from "../../../lib/restealth.js";
import { clearSent, isSent, markDust, sentRecord } from "../../../lib/stealthSent.js";
import { heldId } from "./rows.js";
import type { SendMarks } from "./sendMarks.js";

const SETTLE_MS = 30_000;

/** While `watching`, checks held rows marked Sending until the chain settles them. */
export function useSettleSent(
  held: readonly HeldPayment[],
  watching: boolean,
  reads: PendingReads,
  setBalance: SendMarks["setBalance"],
) {
  const watched = watching ? held.filter((row) => isSent(heldId(row))) : [];
  const watchKey = watched.map(heldId).join(",");
  const watchedRef = useRef(watched);
  watchedRef.current = watched;
  useEffect(() => {
    if (!watchKey) return;
    const settle = async (row: HeldPayment) => {
      const id = heldId(row);
      const record = sentRecord(id);
      if (!record) return;
      const result = await sentSettled(record, row, reads).catch(() => null);
      if (!result?.settled) return;
      clearSent(id);
      if (result.balance > 0n && result.balance < row.amount) markDust(id);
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
