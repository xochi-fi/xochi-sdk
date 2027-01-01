import { useCallback, useMemo, useState } from "react";
import type { HeldMoveFlags } from "../../../lib/heldMove/capabilities.js";
import type { HeldPayment } from "../../../lib/restealth.js";
import { isDust, isSent } from "../../../lib/stealthSent.js";
import {
  markRefusal,
  rowStatus,
  STEALTH_SEND_COPY as COPY,
  type QuoteRefusal,
  type RefusalMark,
} from "./copy.js";
import { paysForStop, type StealthSales } from "./cashout/useStealthSales.js";
import type { SendableRow, StealthRow } from "./rows.js";

/** What this session learned about sending: kept above the screens, so Claims and the list agree. */
export interface SendMarks {
  refusals: ReadonlyMap<string, RefusalMark>;
  feeHints: ReadonlyMap<string, bigint>;
  /** Balances read after a send, by scanned row: a new scan brings new rows and drops them. */
  balances: ReadonlyMap<HeldPayment, bigint>;
  refuse: (rowId: string, refusal: QuoteRefusal) => void;
  hintFee: (row: SendableRow, fee: bigint) => void;
  setBalance: (row: HeldPayment, balance: bigint) => void;
}

const feeKey = (row: SendableRow) => `${row.chainId}:${row.token.toLowerCase()}`;

export function useSendMarks(): SendMarks {
  const [refusals, setRefusals] = useState<SendMarks["refusals"]>(new Map());
  const [feeHints, setFeeHints] = useState<SendMarks["feeHints"]>(new Map());
  const [balances, setBalances] = useState<SendMarks["balances"]>(new Map());
  const refuse = useCallback<SendMarks["refuse"]>(
    (rowId, refusal) => setRefusals((map) => new Map(map).set(rowId, markRefusal(refusal))),
    [],
  );
  const hintFee = useCallback<SendMarks["hintFee"]>((row, fee) => {
    const key = feeKey(row);
    setFeeHints((map) => (map.get(key) === fee ? map : new Map(map).set(key, fee)));
  }, []);
  const setBalance = useCallback<SendMarks["setBalance"]>(
    (row, balance) => setBalances((map) => new Map(map).set(row, balance)),
    [],
  );
  return useMemo(
    () => ({ refusals, feeHints, balances, refuse, hintFee, setBalance }),
    [refusals, feeHints, balances, refuse, hintFee, setBalance],
  );
}

/** Why a row can't be sent right now, in the list's words; null when it can. */
export function sendStatus(
  row: StealthRow,
  marks: Pick<SendMarks, "refusals" | "feeHints">,
  flags: HeldMoveFlags,
  sales: StealthSales,
  now?: number,
): string | null {
  if (row.kind === "arriving") return COPY.arriving;
  if (isSent(row.id)) return COPY.sending;
  if (row.kind === "held") {
    if (flags.heldMove && paysForStop(row.held, sales, flags)) return COPY.stopSellingFirst;
    const hint = marks.feeHints.get(feeKey(row));
    if (isDust(row.id, now, row.amount) || (hint !== undefined && hint * 20n > row.amount))
      return COPY.tooSmall;
    // Sending is switched off on the server for now.
    if (!flags.heldMove) return COPY.tryLater;
  }
  return rowStatus(marks.refusals.get(row.id), now);
}
