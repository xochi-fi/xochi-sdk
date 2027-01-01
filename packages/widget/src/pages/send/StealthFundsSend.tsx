import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "wagmi";
import type { UseStealthClaimReturn } from "../../hooks/useStealthClaim.js";
import type { HeldPost } from "../../lib/heldMove/client.js";
import { HELD_MOVE_OFF, type HeldMoveFlags } from "../../lib/heldMove/capabilities.js";
import { heldDeps } from "../../lib/heldMove/deps.js";
import { sentRecordFor } from "../../lib/heldMove/pending.js";
import type { HeldPayment } from "../../lib/restealth.js";
import { markStealthClaim } from "../../lib/stealthClaimMarks.js";
import { clearSent, isSent, markDust, markSent } from "../../lib/stealthSent.js";
import { sendQuote, type ReadyQuote, type StealthSendDeps } from "./stealth/quote.js";
import {
  heldNow,
  NO_SALES,
  paysForStop,
  type StealthSale,
  type StealthSales,
} from "./stealth/cashout/useStealthSales.js";
import { ManageSale } from "./stealth/cashout/ManageSale.js";
import { OpenSale } from "./stealth/cashout/OpenSale.js";
import type { CashoutFlowDeps } from "./stealth/cashout/cashoutFlow.js";
import { canCashOut, saleRows } from "./stealth/cashout/saleRows.js";
import { heldId, stealthRows, type SendableRow } from "./stealth/rows.js";
import { sendStatus, useSendMarks, type SendMarks } from "./stealth/sendMarks.js";
import { StealthList } from "./stealth/StealthList.js";
import { StealthSendForm, type Typed } from "./stealth/StealthSendForm.js";
import { StealthSendStatus, type SendScreen } from "./stealth/StealthSendStatus.js";
import { useSettleSent } from "./stealth/useSettleSent.js";
import { useStealthChains } from "./stealth/useStealthChains.js";
import type { SentTo } from "./stealth/useStealthQuote.js";
import { useRecipientDeps } from "./useSendRecipient.js";

export interface StealthFundsSendProps {
  claim: Pick<
    UseStealthClaimReturn,
    | "payments"
    | "settledPayments"
    | "held"
    | "moved"
    | "arriving"
    | "arrivalFor"
    | "getHeldKeys"
    | "authority"
    | "keysReady"
    | "hasScanned"
    | "scanError"
    | "preparePayout"
    | "confirmPayout"
    | "discardPayout"
  >;
  scan: () => void;
  scanning: boolean;
  onConnect?: () => void;
  onShare?: () => void;
  /** A held payment picked elsewhere: opens on its Send screen, or on the list if it can't be sent. */
  selected?: HeldPayment;
  /** What `selected` opens: its Send screen, Cash out, or a sale it has open. */
  selectedFor?: "send" | "cashout" | StealthSale;
  /** Open sales of held payments. */
  sales?: StealthSales;
  onSelectedShown?: () => void;
  /** Leaves the Send screen of a `selected` payment, back to where it was picked. */
  onReturn?: () => void;
  /** The session's send marks, when another screen shows them too. */
  marks?: SendMarks;
  /** Riddler's held-move flags from `/capabilities` (all off until set). */
  flags?: HeldMoveFlags;
  /** The same flags, asked of the server now; `flags` as they are when left out. */
  readFlags?: () => Promise<HeldMoveFlags>;
  /** Test seam: the held-move transport (defaults to the Worker). */
  heldPost?: HeldPost;
}

type Screen =
  | { kind: "list" }
  | { kind: "form"; row: SendableRow; typed?: Typed }
  | { kind: "cashout"; row: Extract<SendableRow, { kind: "held" }> }
  | { kind: "sale"; sale: Pick<StealthSale, "row" | "depositId"> & Partial<StealthSale> }
  | (SendScreen & { row: SendableRow; typed?: Typed });

export function StealthFundsSend({
  claim,
  scan,
  scanning,
  onConnect,
  onShare,
  selected,
  selectedFor = "send",
  sales = NO_SALES,
  onSelectedShown,
  onReturn,
  marks: sharedMarks,
  flags = HELD_MOVE_OFF,
  readFlags,
  heldPost,
}: StealthFundsSendProps) {
  const { isConnected, address } = useAccount();
  const recipients = useRecipientDeps();
  const [screen, setScreenState] = useState<Screen>({ kind: "list" });
  // Set once the user has moved between screens: each new screen then takes focus.
  const navigated = useRef(selected !== undefined);
  const setScreen = useCallback((next: Screen) => {
    navigated.current = true;
    setScreenState(next);
  }, []);
  const [picked, setPicked] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const ownMarks = useSendMarks();
  const marks = sharedMarks ?? ownMarks;
  const { refusals, balances, setBalance } = marks;
  const busy = useRef(false);
  const { getHeldKeys, preparePayout, confirmPayout, discardPayout, authority } = claim;

  const { clientFor, reads, tokenInfo } = useStealthChains();
  const deps = useMemo<StealthSendDeps>(
    () => ({
      held: heldDeps(clientFor, heldPost),
      heldKeys: getHeldKeys,
      payout: { preparePayout, confirmPayout, discardPayout },
      flags,
    }),
    [clientFor, heldPost, getHeldKeys, preparePayout, confirmPayout, discardPayout, flags],
  );

  const cashoutDeps = useMemo<CashoutFlowDeps>(
    () => ({
      held: deps.held,
      heldKeys: getHeldKeys,
      sales,
      setBalance,
      canWithdraw: flags.heldCashoutWithdraw,
      terms: flags.cashoutTerms,
      readFlags: readFlags ?? (async () => flags),
    }),
    [deps, getHeldKeys, sales, setBalance, flags, readFlags],
  );

  const rows = stealthRows({
    held: heldNow(claim, balances, sales.sales, flags),
    balances,
    payments: claim.payments,
    settled: claim.settledPayments,
    arriving: [
      ...claim.arriving,
      ...claim.payments.flatMap((payment) => {
        if (
          claim.settledPayments.has(payment) ||
          (claim.hasScanned &&
            payment.amount &&
            payment.tokenAddress &&
            tokenInfo(payment.tokenAddress, payment.chainId))
        )
          return [];
        const arrival = claim.arrivalFor?.(payment, "send");
        return arrival ? [arrival] : [];
      }),
    ],
    tokenInfo,
  });

  useSettleSent(claim, screen.kind === "list", reads, setBalance, sales.track);

  // Incomplete scans never unlock Send. Keep only the read-only rows available for retry.
  const visibleRows = claim.hasScanned ? rows : rows.filter((row) => row.kind === "arriving");
  const locked = !claim.keysReady || (!claim.hasScanned && visibleRows.length === 0);

  useLayoutEffect(() => {
    setScreenState({ kind: "list" });
    setPicked(false);
  }, [authority, address]);

  useLayoutEffect(() => {
    if (!selected) return;
    const row = rows.find((row) => row.id === heldId(selected));
    if (typeof selectedFor === "object") {
      setPicked(true);
      setScreen({ kind: "sale", sale: selectedFor });
      onSelectedShown?.();
      return;
    }
    const open = row?.kind === "held" && claim.keysReady && !sendStatus(row, marks, flags, sales);
    setPicked(open);
    setScreen(
      !open
        ? { kind: "list" }
        : selectedFor === "cashout" && canCashOut(row, flags, sales)
          ? { kind: "cashout", row }
          : { kind: "form", row },
    );
    onSelectedShown?.();
  }, [selected]);

  // Refusals expire (a daily limit at 00:00 UTC): re-read them when the first one does.
  const nextExpiry = Math.min(...[...refusals.values()].map((mark) => mark.until));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(0, nextExpiry - Date.now()), 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
  }, [nextExpiry, now]);

  if (!isConnected || !address)
    return (
      <button type="button" className="submit-btn send-cta" onClick={onConnect}>
        Connect wallet
      </button>
    );

  const close = () => {
    if (picked && onReturn) onReturn();
    else setScreen({ kind: "list" });
  };

  const send = async (row: SendableRow, quote: ReadyQuote, to: SentTo, typed: Typed) => {
    if (busy.current || isSent(row.id)) return;
    // A sale found since the review.
    if (row.kind === "held" && paysForStop(row.held, sales, flags))
      return setScreen({ kind: "list" });
    busy.current = true;
    const money = { amount: row.amount, info: row.info, chainId: row.chainId };
    markSent(
      row.id,
      quote.kind === "held"
        ? sentRecordFor(quote.held.prepared, quote.held.expectation.balance)
        : {},
    );
    setScreen({ kind: "sending", row, ...money, offline: false });
    const outcome = await sendQuote(row, quote, deps).catch(() => ({ status: "offline" as const }));
    busy.current = false;
    if (outcome.status === "landed") {
      if (quote.route.kind === "plain" && !quote.route.target.own)
        markStealthClaim(quote.route.target.address);
      if (quote.kind === "held" && row.kind === "held") {
        if (quote.held.prepared.mode === "self_pay") markDust(row.id);
        else clearSent(row.id);
        void reads
          .balance(row.held)
          .then((balance) => setBalance(row.held, balance))
          .catch(() => undefined);
      }
      setScreen({
        kind: "sent",
        row,
        ...money,
        amount: quote.arrives,
        to,
        ...(outcome.txHash && { txHash: outcome.txHash }),
      });
    } else if (outcome.status === "reverted" || outcome.status === "failed") {
      clearSent(row.id);
      const fee = outcome.status === "reverted" ? outcome.feeCharged : 0n;
      setScreen({
        kind: "not_sent",
        row,
        typed,
        info: row.info,
        ...(fee > 0n && { feeTaken: fee }),
      });
    } else {
      setScreen({ kind: "sending", row, ...money, offline: outcome.status === "offline" });
    }
  };

  if (screen.kind === "form")
    return (
      <StealthSendForm
        key={screen.row.id}
        row={screen.row}
        wallet={address}
        recipients={recipients}
        deps={deps}
        focus={navigated.current}
        {...(screen.typed && { typed: screen.typed })}
        onBack={close}
        onRefusal={(refusal) => marks.refuse(screen.row.id, refusal)}
        onQuote={(quote) => {
          if (quote.kind === "held" && quote.fee > 0n) marks.hintFee(screen.row, quote.fee);
        }}
        onSend={(quote, to, typed) => void send(screen.row, quote, to, typed)}
      />
    );
  if (screen.kind === "cashout")
    return (
      <OpenSale
        key={screen.row.id}
        row={screen.row}
        deps={cashoutDeps}
        focus={navigated.current}
        onBack={close}
        onOpened={(sale) => setScreen({ kind: "sale", sale })}
      />
    );
  if (screen.kind === "sale")
    return (
      <ManageSale
        key={screen.sale.depositId}
        sale={screen.sale}
        deps={cashoutDeps}
        focus={navigated.current}
        onBack={close}
      />
    );
  if (screen.kind !== "list")
    return (
      <StealthSendStatus
        key={screen.kind}
        screen={screen}
        focus={navigated.current}
        onBack={close}
        onRetry={() =>
          setScreen({
            kind: "form",
            row: screen.row,
            ...(screen.typed && { typed: screen.typed }),
          })
        }
      />
    );
  return (
    <StealthList
      rows={visibleRows}
      arrivalFor={claim.arrivalFor}
      locked={locked}
      needsFullScan={!claim.hasScanned}
      scanning={scanning}
      status={(row) => sendStatus(row, marks, flags, sales, now)}
      focus={navigated.current}
      error={claim.scanError}
      onUnlock={scan}
      onShare={onShare}
      onSend={(row) => setScreen({ kind: "form", row })}
      canCashOut={(row) => canCashOut(row, flags, sales)}
      onCashOut={(row) => row.kind === "held" && setScreen({ kind: "cashout", row })}
      sales={saleRows(sales.sales, (sale) => setScreen({ kind: "sale", sale }))}
      salesUnchecked={sales.unchecked}
      onRetrySales={sales.refresh}
    />
  );
}
