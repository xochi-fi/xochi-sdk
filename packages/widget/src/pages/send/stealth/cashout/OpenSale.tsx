import { useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { OFFRAMP_CANARY_CAP_ATOMIC } from "../../../../config.js";
import {
  quoteCashout,
  sellable,
  sendCashout,
  type CashoutQuote,
} from "../../../../lib/heldMove/cashout.js";
import { sentRecordFor } from "../../../../lib/heldMove/pending.js";
import { clearSent, isSent, markSent } from "../../../../lib/stealthSent.js";
import { canaryCapError, formatEstimate, payeeError } from "../../../../ramp/offramp/model.js";
import { PayoutNameRefused, SaleTooSmall } from "../../../../ramp/offramp/privateSale.js";
import { STEALTH_SEND_COPY as COPY } from "../copy.js";
import type { SendableRow } from "../rows.js";
import { refusalOf, refusedState, thrown, useExpiry, type FlowProps } from "./cashoutFlow.js";
import { CashoutStatus, type CashoutScreen } from "./CashoutStatus.js";
import { CashoutView, type CashoutState } from "./CashoutView.js";
import { saleApps } from "./saleRows.js";
import type { StealthSale } from "./useStealthSales.js";

const RECEIPT_TRIES = 5;

/** App, payout name, review, hold: then the sale's own screen, handed to `onOpened`. */
export function OpenSale({
  row,
  deps,
  focus,
  onBack,
  onOpened,
}: FlowProps & {
  row: Extract<SendableRow, { kind: "held" }>;
  onOpened: (sale: Pick<StealthSale, "row" | "depositId">) => void;
}) {
  const [app, setApp] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [state, setState] = useState<CashoutState>({ status: "editing" });
  const [quote, setQuote] = useState<CashoutQuote | null>(null);
  /** What the address holds, as last read for a review: the sale is made from that. */
  const [total, setTotal] = useState(row.amount);
  const [status, setStatus] = useState<CashoutScreen | null>(null);
  const attempt = useRef(0);
  const busy = useRef(false);
  const { held, heldKeys, sales, setBalance, readFlags } = deps;

  const edit = () => {
    attempt.current++;
    setQuote(null);
    setState({ status: "editing" });
  };
  useEffect(() => () => void attempt.current++, []);
  useExpiry(quote, edit);

  const review = async () => {
    const mine = ++attempt.current;
    const settle = (next: CashoutState, ready: CashoutQuote | null = null) => {
      if (attempt.current !== mine) return;
      setQuote(ready);
      setState(next);
    };
    const keys = heldKeys(row.held);
    const problem = payeeError(name);
    if (problem) return settle({ status: "refused", words: problem, retry: false });
    if (!sales.peer || !keys || app === null) return settle(refusedState("unknown"));
    setQuote(null);
    setState({ status: "working" });
    try {
      const [balance, flags] = await Promise.all([held.balance(row.held), readFlags()]);
      if (attempt.current !== mine) return;
      setTotal(balance);
      let offered = flags.cashoutTerms;
      for (let last = false; ; last = true) {
        if (!saleApps(offered).includes(app) || !offered)
          return settle(refusedState("cashout_not_enabled"));
        const amount = sellable(balance, offered);
        if (amount > offered.maxAmount) return settle(refusedState("amount_over_cap"));
        if (amount < offered.minAmount) return settle(refusedState("amount_below_minimum"));
        const capped = canaryCapError(amount.toString(), OFFRAMP_CANARY_CAP_ATOMIC);
        if (capped) return settle({ status: "refused", words: capped, retry: false });
        const terms = await sales.peer.terms(row.held.address as Hex, app, name, amount, offered);
        if (attempt.current !== mine) return;
        const wanted = { kind: "open", terms, reserve: offered.reserve } as const;
        const answer = await quoteCashout(row.held, wanted, keys, held);
        if (attempt.current !== mine) return;
        if (!answer.ok && answer.refusal === "fee_too_high" && !last) {
          // The fee limit follows Riddler's price of USDC: sell less if it now leaves more.
          const now = (await readFlags()).cashoutTerms;
          if (now && sellable(balance, now) < amount) {
            offered = now;
            continue;
          }
        }
        if (!answer.ok) return settle(refusedState(refusalOf(answer)));
        const { feeCap, payeeSeen } = answer.quote.prepared;
        const gets = (amount * terms.minConversionRate) / 10n ** 18n;
        return settle(
          {
            status: "ready",
            fee: feeCap,
            stays: balance - amount - feeCap,
            gets: formatEstimate(gets.toString(), "USD", 6),
            linked: payeeSeen === "elsewhere",
          },
          answer.quote,
        );
      }
    } catch (error) {
      settle(
        error instanceof PayoutNameRefused
          ? { status: "refused", words: COPY.nameRefused, retry: false }
          : error instanceof SaleTooSmall
            ? { status: "refused", words: COPY.tooSmall, retry: false }
            : refusedState(thrown()),
      );
    }
  };

  /** Which deposit the landed op opened; a public RPC can lag the bundler by a block or two. */
  const openedId = async (txHash: string | undefined) => {
    if (!txHash || !sales.peer) return null;
    for (let tries = 0; tries < RECEIPT_TRIES; tries++) {
      const id = await sales.peer.opened(row.held.address as Hex, txHash as Hex).catch(() => null);
      if (id !== null) return id;
      await held.sleep(2_000);
    }
    return null;
  };

  const cashOut = async () => {
    const keys = heldKeys(row.held);
    if (!quote || !keys || busy.current || isSent(row.id)) return;
    const money = { chainId: row.chainId, amount: total, withdraw: false };
    const { prepared, action } = quote;
    if (action.kind !== "open") return;
    const { amount } = action.terms;
    const left = action.balance - amount - prepared.feeCap;
    const record = {
      ...sentRecordFor(prepared, action.balance),
      sale: Number(action.block),
      left: (action.balance - amount).toString(),
    };
    markSent(row.id, record);
    busy.current = true;
    attempt.current++;
    sales.watch(row.held);
    setStatus({ kind: "signing", ...money, offline: false });
    const outcome = await sendCashout(quote, keys, held).catch(() => ({
      status: "offline" as const,
    }));
    busy.current = false;
    if (outcome.status === "landed") {
      const depositId = outcome.depositId ?? (await openedId(outcome.txHash));
      // What the review left behind: a balance read now can lag the op and show it all.
      setBalance(row.held, left);
      if (depositId === null) {
        // Its mark stays: the list finds the sale from the escrow's events.
        sales.refresh();
        return onBack();
      }
      clearSent(row.id);
      sales.track(row.held, depositId);
      onOpened({ row: row.held, depositId });
    } else if (outcome.status === "reverted" || outcome.status === "failed") {
      clearSent(row.id);
      setQuote(null);
      setState({ status: "editing" });
      setStatus({
        kind: "failed",
        ...money,
        feeTaken: outcome.status === "reverted" ? outcome.feeCharged : 0n,
      });
    } else {
      setStatus({ kind: "signing", ...money, offline: outcome.status === "offline" });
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
    <CashoutView
      row={{ ...row, amount: total }}
      apps={saleApps(deps.terms)}
      app={app}
      name={name}
      state={state}
      {...(focus && { focus })}
      onBack={onBack}
      onApp={(next) => {
        if (next === app) return;
        edit();
        setApp(next);
        setName("");
      }}
      onName={(value) => {
        edit();
        setName(value);
      }}
      onContinue={() => void review()}
      onCashOut={() => void cashOut()}
    />
  );
}
