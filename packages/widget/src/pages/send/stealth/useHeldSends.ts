import { useEffect } from "react";
import { salePhase } from "../../../ramp/offramp/escrowSales.js";
import { clearSent, sentRecord } from "../../../lib/stealthSent.js";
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
  // Withdrawn here, elsewhere, or by an op whose answer was lost: the USDC is back.
  const { setBalance } = marks;
  const { sales: open, drop } = sales;
  useEffect(() => {
    const returned = open.filter(({ facts }) => facts && salePhase(facts) === "returned");
    if (returned.length === 0) return;
    let stale = false;
    const check = () => {
      for (const { row, depositId, facts } of returned)
        // At the block that showed it: a node behind that fails, and is asked again.
        reads.balance(row, facts!.block).then(
          (balance) => {
            if (stale) return;
            // The mark of a newer cash-out waits for its own proof.
            if (sentRecord(heldId(row))?.sale === undefined) clearSent(heldId(row));
            setBalance(row, balance);
            drop(depositId);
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
    held: heldNow({ held, moved }, marks.balances, sales.sales).flatMap((row) => {
      const balance = marks.balances.get(row);
      if (balance === undefined) return [row];
      return balance > 0n ? [{ ...row, amount: balance }] : [];
    }),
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
        ? { status: sendStatus(row, marks, flags), cashOut: canCashOut(row, flags) }
        : null;
    },
  };
}
