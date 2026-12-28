import { useEffect, useRef, useState } from "react";
import type { StealthKeys } from "@xochi/signer";
import type { Hex } from "viem";
import { OFFRAMP_CANARY_CAP_ATOMIC } from "../../../../config.js";
import {
  quoteCashout,
  sellable,
  sendCashout,
  withdrawFeeMax,
  type CashoutQuote,
  type CashoutQuoteResult,
} from "../../../../lib/heldMove/cashout.js";
import type { CashoutTerms, HeldMoveFlags } from "../../../../lib/heldMove/capabilities.js";
import type { HeldDeps, SendOutcome } from "../../../../lib/heldMove/flow.js";
import { sentRecordFor } from "../../../../lib/heldMove/pending.js";
import type { HeldPayment } from "../../../../lib/restealth.js";
import { clearSent, isSent, markSent, sentRecord } from "../../../../lib/stealthSent.js";
import { canaryCapError, formatEstimate, payeeError } from "../../../../ramp/offramp/model.js";
import {
  PayoutNameRefused,
  saleSold,
  SaleTooSmall,
  type SaleCurrency,
} from "../../../../ramp/offramp/privateSale.js";
import { RatePaused } from "../../../../ramp/peer/oracle.js";
import { formatTokenAmount } from "../../../../utils/format.js";
import { passing, refusalWords, STEALTH_SEND_COPY as COPY, type QuoteRefusal } from "../copy.js";
import { heldId, type SendableRow } from "../rows.js";
import type { SendMarks } from "../sendMarks.js";
import { CashoutStatus, type CashoutScreen } from "./CashoutStatus.js";
import { CashoutView, type CashoutState } from "./CashoutView.js";
import { saleApps } from "./saleRows.js";
import { SaleView, type WithdrawState } from "./SaleView.js";
import type { StealthSale, StealthSales } from "./useStealthSales.js";

export interface CashoutFlowDeps {
  held: HeldDeps;
  heldKeys: (row: HeldPayment) => StealthKeys | null;
  sales: StealthSales;
  setBalance: SendMarks["setBalance"];
  /** The server takes Withdraws (`heldCashoutWithdraw`). */
  canWithdraw: boolean;
  /** What a sale may be; null while the server opens none. */
  terms: CashoutTerms | null;
  /** Both, asked of the server now: its limits can change at any time. */
  readFlags: () => Promise<HeldMoveFlags>;
}

interface FlowProps {
  deps: CashoutFlowDeps;
  focus?: boolean;
  onBack: () => void;
}

const refusedState = (refusal: QuoteRefusal) => ({
  status: "refused" as const,
  words: refusalWords(refusal),
  retry: passing(refusal),
});

const refusalOf = (answer: Extract<CashoutQuoteResult, { ok: false }>): QuoteRefusal =>
  answer.refusal ?? (answer.offline ? "offline" : "unknown");

const thrown = (): QuoteRefusal => (navigator.onLine === false ? "offline" : "unknown");

/** Drops a quote once the server stops taking it. */
function useExpiry(quote: CashoutQuote | null, onExpired: () => void) {
  const until = quote?.prepared.validUntil;
  const expired = useRef(onExpired);
  expired.current = onExpired;
  useEffect(() => {
    if (until === null || until === undefined) return;
    const timer = setTimeout(
      () => expired.current(),
      Math.min(Math.max(0, Number(until) * 1000 - Date.now()), 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
  }, [until]);
}

const unsettled = (outcome: SendOutcome) =>
  outcome.status === "pending" || outcome.status === "offline";

const RECEIPT_TRIES = 5;

/** How often one Withdraw may be prepared and signed again before it is left to the user. */
const RESIGNS = 2;

/** App, payout name, review, hold: then the sale's own screen, handed to `onOpened`. */
export function OpenSale({
  row,
  deps,
  currency = "USD",
  focus,
  onBack,
  onOpened,
}: FlowProps & {
  row: Extract<SendableRow, { kind: "held" }>;
  currency?: SaleCurrency;
  onOpened: (sale: Pick<StealthSale, "row" | "depositId">) => void;
}) {
  const [app, setApp] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [state, setState] = useState<CashoutState>({ status: "editing" });
  const [quote, setQuote] = useState<CashoutQuote | null>(null);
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

  const paused = { status: "refused", words: COPY.ratePaused, retry: true } as const;
  /** At the live rate, "unavailable for now" is the price: too old, or off the traded one. */
  const refusedOpen = (refusal: QuoteRefusal) =>
    currency !== "USD" && refusal === "temporarily_unavailable" ? paused : refusedState(refusal);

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
      let offered = flags.cashoutTerms;
      for (let last = false; ; last = true) {
        if (!saleApps(offered, currency).includes(app) || !offered)
          return settle(refusedState("cashout_not_enabled"));
        const amount = sellable(balance, offered);
        if (amount > offered.maxAmount) return settle(refusedState("amount_over_cap"));
        if (amount < offered.minAmount) return settle(refusedState("amount_below_minimum"));
        const capped = canaryCapError(amount.toString(), OFFRAMP_CANARY_CAP_ATOMIC);
        if (capped) return settle({ status: "refused", words: capped, retry: false });
        const { rate, ...terms } = await sales.peer.terms(
          row.held.address as Hex,
          app,
          name,
          amount,
          offered,
          currency,
        );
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
        if (!answer.ok) return settle(refusedOpen(refusalOf(answer)));
        const { feeCap, payeeSeen } = answer.quote.prepared;
        const at = (perUsdc: bigint) => (amount * perUsdc) / 10n ** 18n;
        return settle(
          {
            status: "ready",
            fee: feeCap,
            stays: balance - amount - feeCap,
            gets: formatEstimate(at(rate).toString(), currency, 6),
            linked: payeeSeen === "elsewhere",
            ...(terms.market && {
              market: {
                rate: `${formatTokenAmount(rate, 18, 4)} ${currency}`,
                min: `${formatTokenAmount(at(terms.minConversionRate), 6, 2)} ${currency}`,
              },
            }),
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
            : error instanceof RatePaused && currency !== "USD"
              ? paused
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
    const money = { chainId: row.chainId, amount: row.amount, withdraw: false };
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
    } else if (outcome.status === "rate_paused") {
      clearSent(row.id);
      setQuote(null);
      setStatus(null);
      setState(paused);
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
      row={row}
      apps={saleApps(deps.terms, currency)}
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
      // A buyer's reserved part stays for sale; Peer's index says so within seconds.
      if (facts && facts.activeIntents > 0) void sales.read(sale);
      else sales.drop(depositId);
      setStatus({ kind: "done", ...money });
    } else if (outcome.status === "expired") {
      // Given up: the sale as it now is, with Withdraw again if anything is left.
      setStatus(null);
      void sales.read(sale);
    } else if (unsettled(outcome)) {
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
