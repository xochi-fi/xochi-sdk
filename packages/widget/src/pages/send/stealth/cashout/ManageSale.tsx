import { useRef, useState } from "react";
import {
  quoteCashout,
  sendCashout,
  withdrawFeeMax,
  type CashoutQuote,
} from "../../../../lib/heldMove/cashout.js";
import type { SendOutcome } from "../../../../lib/heldMove/flow.js";
import { clearSent, sentRecord } from "../../../../lib/stealthSent.js";
import { saleSold } from "../../../../ramp/offramp/escrowSales.js";
import type { QuoteRefusal } from "../copy.js";
import { heldId } from "../rows.js";
import { refusalOf, refusedState, thrown, useExpiry, type FlowProps } from "./cashoutFlow.js";
import { CashoutStatus, type CashoutScreen } from "./CashoutStatus.js";
import { SaleView, type WithdrawState } from "./SaleView.js";
import type { StealthSale } from "./useStealthSales.js";

/** How often one Withdraw may be prepared and signed again before it is left to the user. */
const RESIGNS = 2;

/** One sale's progress, and Withdraw: a fee check, then the USDC back at the same address. */
export function ManageSale({
  sale,
  deps,
  focus,
  onBack,
}: FlowProps & { sale: Pick<StealthSale, "row" | "depositId"> & Partial<StealthSale> }) {
  const { held, heldKeys, sales, setBalance, canWithdraw, readFlags } = deps;
  const { row, depositId } = sale;
  const facts =
    sales.sales.find((open) => open.depositId === depositId)?.facts ?? sale.facts ?? null;
  const [withdraw, setWithdraw] = useState<WithdrawState>({ status: "idle" });
  const [quote, setQuote] = useState<CashoutQuote | null>(null);
  const [status, setStatus] = useState<CashoutScreen | null>(null);
  const [stopped, setStopped] = useState(false);
  const busy = useRef(false);
  const reset = () => {
    setQuote(null);
    setWithdraw({ status: "idle" });
  };
  useExpiry(quote, reset);

  /** Prepares and checks a Withdraw of the sale as it now is; null when nothing is left. */
  const prepare = async (): Promise<
    { quote: CashoutQuote; fee: bigint; returns: bigint } | { refusal: QuoteRefusal } | null
  > => {
    const keys = heldKeys(row);
    if (!sales.peer || !keys) return { refusal: "unknown" };
    const [fresh, flags] = await Promise.all([sales.read(sale), readFlags().catch(() => null)]);
    if (!fresh || !flags) return { refusal: thrown() };
    if (BigInt(fresh.remaining) === 0n) return null;
    if (!flags.withdrawTerms) return { refusal: "cashout_not_enabled" };
    const returnable = BigInt(fresh.unmatched);
    const wanted = {
      kind: "withdraw",
      escrow: sales.peer.escrow,
      depositId: BigInt(depositId),
      feeMax: withdrawFeeMax(returnable, flags.withdrawTerms),
    } as const;
    const answer = await quoteCashout(row, wanted, keys, held, async () => {
      const now = (await readFlags()).withdrawTerms;
      return now ? withdrawFeeMax(returnable, now) : 0n;
    });
    if (!answer.ok) return { refusal: refusalOf(answer) };
    const fee = answer.quote.prepared.feeCap;
    return { quote: answer.quote, fee, returns: returnable > fee ? returnable - fee : 0n };
  };

  const review = async () => {
    setWithdraw({ status: "working" });
    const next = await prepare();
    if (!next) return reset();
    if ("refusal" in next) return setWithdraw(refusedState(next.refusal));
    setQuote(next.quote);
    setWithdraw({ status: "ready", fee: next.fee, returns: next.returns });
  };

  const send = async () => {
    const keys = heldKeys(row);
    if (!quote || !keys || withdraw.status !== "ready" || busy.current) return;
    busy.current = true;
    let { returns } = withdraw;
    let outcome: SendOutcome;
    for (let signing = quote, resigns = 0; ; resigns++) {
      setStatus({
        kind: "signing",
        chainId: row.chainId,
        amount: returns,
        withdraw: true,
        offline: false,
      });
      outcome = await sendCashout(signing, keys, held).catch(() => ({
        status: "offline" as const,
      }));
      if (outcome.status !== "expired" || resigns === RESIGNS) break;
      // The sale changed since it was prepared. The new fee is held to the served limit again.
      const next = await prepare().catch(() => null);
      if (!next || "refusal" in next) break;
      ({ quote: signing, returns } = next);
    }
    busy.current = false;
    const money = { chainId: row.chainId, amount: returns, withdraw: true };
    reset();
    if (outcome.status === "landed") {
      setStopped(true);
      if (returns === 0n) {
        void sales.read(sale);
        return setStatus(null);
      }
      const balance = await held.balance(row).catch(() => null);
      // The mark of a cash-out waits for its own proof.
      if (sentRecord(heldId(row))?.sale === undefined) clearSent(heldId(row));
      // At least what the review promised, when the read lags or fails.
      setBalance(row, balance !== null && balance > returns ? balance : returns);
      // A buyer's reserved part stays for sale.
      if (facts && facts.activeIntents > 0) void sales.read(sale);
      else sales.drop(depositId);
      setStatus({ kind: "done", ...money });
    } else if (outcome.status === "expired") {
      // Given up: the sale as it now is, with Withdraw again if anything is left.
      setStatus(null);
      void sales.read(sale);
    } else if (outcome.status === "pending" || outcome.status === "offline") {
      setStatus({ kind: "signing", ...money, offline: outcome.status === "offline" });
    } else {
      setStatus({
        kind: "failed",
        ...money,
        feeTaken: outcome.status === "reverted" ? outcome.feeCharged : 0n,
      });
    }
  };

  if (status)
    return (
      <CashoutStatus
        key={status.kind}
        screen={status}
        focus
        onBack={onBack}
        onRetry={() => setStatus(null)}
      />
    );
  return (
    <SaleView
      chainId={row.chainId}
      amount={facts ? saleSold(facts) : row.amount}
      facts={facts}
      withdraw={withdraw}
      canWithdraw={canWithdraw}
      stopped={stopped}
      {...(focus && { focus })}
      onBack={onBack}
      onQuote={() => void review()}
      onWithdraw={() => void send()}
    />
  );
}
