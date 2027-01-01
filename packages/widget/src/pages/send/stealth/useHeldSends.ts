import { useEffect, useRef } from "react";
import { salePhase } from "../../../ramp/offramp/escrowSales.js";
import { clearSent, isSent } from "../../../lib/stealthSent.js";
import type { HeldMoveFlags } from "../../../lib/heldMove/capabilities.js";
import type { HeldPayment } from "../../../lib/restealth.js";
import { canCashOut } from "./cashout/saleRows.js";
import { heldNow, type StealthSales } from "./cashout/useStealthSales.js";
import { heldId, stealthRows } from "./rows.js";
import { sendStatus, type SendMarks } from "./sendMarks.js";
import { useSettleSent } from "./useSettleSent.js";
import { useStealthChains } from "./useStealthChains.js";

const RETRY_MS = 5_000;

/** Held payments as Claims lists them, with the Stealth funds list's balance and status. */
export function useHeldSends({
  held,
  moved,
  sales,
  flags,
  marks,
  watching,
}: {
  held: readonly HeldPayment[];
  moved: readonly HeldPayment[];
  sales: StealthSales;
  flags: HeldMoveFlags;
  marks: SendMarks;
  watching: boolean;
}) {
  const { reads, tokenInfo } = useStealthChains();
  useSettleSent({ held, moved }, watching, reads, marks.setBalance, sales.track);
  // Withdrawn here, elsewhere, or by an op whose answer was lost: that USDC is back, whether the
  // sale is over or a buyer still holds the rest. Read once for each Withdraw seen.
  const seen = useRef(new Map<string, { row: HeldPayment; withdrawn: string }>());
  const { setBalance } = marks;
  const { sales: open, drop } = sales;
  useEffect(() => {
    const due = () =>
      open.filter(({ row, depositId, facts }) => {
        const last = seen.current.get(depositId);
        return facts?.stopped && (last?.row !== row || last.withdrawn !== facts.withdrawn);
      });
    if (due().length === 0) return;
    let stale = false;
    const balanceSince = async (row: HeldPayment, block: bigint) => {
      const { number } = await reads.block(row.chainId);
      if (number < block) throw new Error("node behind");
      return reads.balance(row, number);
    };
    const check = () => {
      for (const { row, depositId, facts } of due())
        // As it is now, or a newer scan or Send would be undone; but no older than the block that
        // showed the Withdraw. A node behind that fails, and is asked again.
        balanceSince(row, facts!.block).then(
          (balance) => {
            if (stale) return;
            const returned = salePhase(facts!) === "returned";
            // What is back is no dust. The mark of a newer move waits for its own proof.
            if ((returned || balance > row.amount) && !isSent(heldId(row))) clearSent(heldId(row));
            seen.current.set(depositId, { row, withdrawn: facts!.withdrawn });
            setBalance(row, balance);
            if (returned) drop(depositId);
          },
          () => undefined,
        );
    };
    check();
    const timer = setInterval(check, RETRY_MS);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [open, reads, setBalance, drop]);
  return {
    held: heldNow({ held, moved }, marks.balances, sales.sales, flags.cashoutTerms).flatMap(
      (row) => {
        const balance = marks.balances.get(row);
        if (balance === undefined) return [row];
        return balance > 0n ? [{ ...row, amount: balance }] : [];
      },
    ),
    /** Null when the list leaves the payment out: a token or network the widget doesn't know. */
    sendable: (payment: HeldPayment): { status: string | null; cashOut: boolean } | null => {
      const [row] = stealthRows({
        held: [payment],
        payments: [],
        settled: new Set(),
        arriving: [],
        tokenInfo,
      });
      return row
        ? { status: sendStatus(row, marks, flags, sales), cashOut: canCashOut(row, flags) }
        : null;
    },
  };
}
