import type { HeldMoveFlags } from "../../../lib/heldMove/capabilities.js";
import type { HeldPayment } from "../../../lib/restealth.js";
import { stealthRows } from "./rows.js";
import { sendStatus, type SendMarks } from "./sendMarks.js";
import { useSettleSent } from "./useSettleSent.js";
import { useStealthChains } from "./useStealthChains.js";

/** Held payments as Claims lists them, with the Stealth funds list's balance and status. */
export function useHeldSends({
  held,
  flags,
  marks,
  watching,
}: {
  held: readonly HeldPayment[];
  flags: HeldMoveFlags;
  marks: SendMarks;
  watching: boolean;
}) {
  const { reads, tokenInfo } = useStealthChains();
  useSettleSent(held, watching, reads, marks.setBalance);
  return {
    held: held.flatMap((row) => {
      const balance = marks.balances.get(row);
      if (balance === undefined) return [row];
      return balance > 0n ? [{ ...row, amount: balance }] : [];
    }),
    /** Null when the list leaves the payment out: a token or network the widget doesn't know. */
    sendable: (payment: HeldPayment): { status: string | null } | null => {
      const [row] = stealthRows({
        held: [payment],
        payments: [],
        settled: new Set(),
        arriving: [],
        tokenInfo,
      });
      return row ? { status: sendStatus(row, marks, flags) } : null;
    },
  };
}
