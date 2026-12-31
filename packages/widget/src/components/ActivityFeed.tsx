/**
 * ActivityFeed Component
 *
 * Wallet activity with expandable swap details and recovery actions.
 */

import { useState, useCallback, useEffect, useId, useMemo } from "react";
import { claimedSwaps, type ClaimReceipt } from "../lib/claimReceipts.js";
import type { SwapActivityItem } from "../types/activity.js";
import { isReportableSwapStatus, isRetryableSwapStatus } from "../types/activity.js";
import { formatSmallAmount, formatTokenAmount, truncateAddress } from "../utils/format.js";
import {
  tokenLabel,
  EXTENDED_CHAIN_NAMES,
  getExplorerTxUrl,
  isCantonDestinationChainId,
  isTerminalIntentStatus,
  isTronChainId,
  verifyStoredDeposit,
} from "@xochi/client";
import { listedTokenInfo } from "../lib/tokenInfo.js";
import { swapExplorerLinks } from "../lib/explorerLinks.js";
import { ShieldedDisclosure } from "../pages/send/ShieldedDisclosure.js";
import { getAztecTokenInfo } from "../lib/aztecTokens.js";
import { LinksSignIn, type LinksSignInAction } from "./LinksSignIn.js";
import { linksRecoveryKind } from "../lib/linksSignIn.js";
import {
  elapsedSincePayment,
  fillOverdueThresholdMs,
  hasPaymentProgress,
  quotedFillWindowMs,
} from "../lib/fillTiming.js";
import { describeSwapState, type SwapStateCopy } from "../lib/swapStatusCopy.js";
import { NO_FUNDS_MOVED_NOTICE } from "../lib/errorCategory.js";
import { buildHistoryFailureRef } from "../lib/swapFlowPhase.js";
import type { SelectableChainId, IntentStatus } from "../types/intent.js";
import { UI } from "../constants.js";
import { APP_VERSION, DEPOSIT_ATTESTATION_PIN, RECIPIENT_RECEIPTS_LIVE } from "../config.js";
import { isAwaitingRecipient, receiptCommand } from "../lib/recipientReceipt.js";
import { ReceiptCommand } from "./ReceiptCommand.js";
import { useSettlements } from "../hooks/useSettlements.js";
import { totalUsd, usePrices } from "../hooks/usePrices.js";
import { useLook } from "../hooks/useLook.js";
import { swapUsd, estimatedFeeUsd } from "../lib/activityValue.js";
import {
  ActivityRow,
  amountShortened,
  rowElapsed,
  StatusWord,
  type RowStatus,
} from "./ActivityRow.js";
import { AddressValue } from "./AddressValue.js";
import { BugReport } from "./BugReport.js";
import { IconLink } from "./Icons.js";
import { FlowArrow, RailMark, TokenMark } from "./Marks.js";
import { Elapsed, StepProgress } from "./StepProgress.js";
import { Chevron } from "./Chevron.js";
import { AuthorizedAgents } from "./AuthorizedAgents.js";
import { normalizeZkMoneyTag, zkMoneyTagValid } from "../pages/trade/zkMoney.js";
import type { SendActivityItem } from "../lib/localSends.js";
import { formatRampDay, railName } from "../ramp/availability/model.js";
import type { OfframpActivityItem } from "../ramp/offramp/localOfframps.js";
import { CASH_OUT_STEPS, cashOutProgress, formatMixedCashOut } from "../ramp/offramp/model.js";
import {
  heldReleaseEstimate,
  summaryBlocksNewPurchase,
  summaryReopenable,
  undismissRampSummary,
  type RampOperationSummary,
} from "../ramp/recovery/summaries.js";

/** Peer pays and takes USDC on Base. */
const BASE_CHAIN = 8453;

/** USD helper: null when the swapped token is outside the priced set (avoids a
 *  misleading $1 par fallback). Takes raw smallest-unit amount + decimals. */
type UsdFn = (rawAmount: string, decimals: number, symbol: string) => number | null;

const fmtUsd = (n: number): string =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Small fees round to sub-cent; keep a couple of significant figures so they
// don't read $0.00.
const fmtFeeUsd = (n: number): string =>
  n >= 0.01 ? fmtUsd(n) : `$${parseFloat(n.toPrecision(2)).toString()}`;

/**
 * Resolve a token for display, using the chain when we have it.
 *
 * `getTokenInfoByAddress` lowercases, which is correct for hex and DESTROYS
 * base58: a Tron token resolved to a truncated-address symbol and the 18-decimal
 * default, so the row would render a real amount off the wrong decimals. Every
 * call site in this file knows its leg's chain, so every one passes it. An Aztec
 * token is named by its 32-byte address first, which no EVM token can match.
 */
const getTokenInfo = (
  address: string,
  chainId: SelectableChainId,
): { symbol: string; decimals: number } | undefined =>
  getAztecTokenInfo(address) ?? listedTokenInfo(address, chainId);

// ============================================================
// Skeleton Loader
// ============================================================

function ActivitySkeleton() {
  return (
    <div className="activity-line skeleton">
      <div className="skeleton-line skeleton-line--medium" />
    </div>
  );
}

// ============================================================
// Swap Row
// ============================================================

interface SwapRowProps {
  item: SwapActivityItem;
  isExpanded: boolean;
  onToggle: () => void;
  /** USD valuation helper (null when the swapped token is unpriced). */
  usd: UsdFn;
  /** Render the live progress bar (in-flight rows). */
  live?: boolean;
  /** Offer a report of a failed/expired/refunded order (optional; feed-only). */
  reportable?: boolean;
  /** The connected wallet, which a report about the order names. */
  wallet?: string;
  /** Re-open the swap panel prefilled with a failed/refunded swap (optional; feed-only). */
  onRetry?: (item: SwapActivityItem) => void;
  /** Jump to the claims surface; offered on completed stealth rows. */
  onClaimNudge?: () => void;
  /** Recover transaction links for a private row whose legs were withheld. */
  linksSignIn?: LinksSignInAction;
}

/** The row's word. A failure the Worker did not mark `not_executed` may have moved funds. */
export function swapRowStatus(
  status: IntentStatus,
  substatus: string | null | undefined,
): RowStatus {
  switch (status) {
    case "completed":
      return "Done";
    case "refunded":
      return "Refunded";
    case "expired":
      return "Expired";
    case "failed":
      return isRetryableSwapStatus(status, substatus) ? "Failed" : "Unconfirmed";
    default:
      return "Pending";
  }
}

function SwapRow({
  item,
  isExpanded,
  onToggle,
  usd,
  live = false,
  reportable = false,
  wallet,
  onRetry,
  onClaimNudge,
  linksSignIn,
}: SwapRowProps) {
  const { data, timestamp, intentStatus } = item;
  const fromToken = getTokenInfo(data.fromToken, data.fromChainId);
  const toToken = getTokenInfo(data.toToken, data.toChainId);
  const fromSymbol = fromToken?.symbol ?? truncateAddress(data.fromToken);
  const toSymbol = toToken?.symbol ?? truncateAddress(data.toToken);
  const normalizedTag =
    typeof data.recipientTag === "string" ? normalizeZkMoneyTag(data.recipientTag) : "";
  const recipientTag =
    data.toChainId === 1 &&
    toSymbol === "DAI" &&
    (data.settlementType === undefined || data.settlementType === "public") &&
    zkMoneyTagValid(normalizedTag)
      ? normalizedTag
      : null;
  const fromAmount = fromToken
    ? formatTokenAmount(BigInt(data.fromAmount), fromToken.decimals, fromToken.decimals)
    : "--";
  const toAmount =
    data.toAmount && toToken
      ? formatSmallAmount(BigInt(data.toAmount), toToken.decimals, 6)
      : undefined;
  // Two legs, two explorers: the deposit hash on the source chain, the fill hash
  // on the destination chain. A same-chain swap has no fill link.
  const { source: explorerUrl, destination: fillExplorerUrl } = swapExplorerLinks({
    ...data,
    isRefunded: intentStatus === "refunded",
  });
  const destChainName = EXTENDED_CHAIN_NAMES[data.toChainId] ?? "the destination chain";
  const status = swapRowStatus(intentStatus, data.substatus);
  const canReport = reportable && isReportableSwapStatus(intentStatus);
  const canRetry = onRetry !== undefined && isRetryableSwapStatus(intentStatus, data.substatus);
  // A completed stealth row's next action is the claim, not an explorer link:
  // the funds sit at the one-time address until claimed (Phase 6).
  const canGoToClaims =
    onClaimNudge !== undefined &&
    intentStatus === "completed" &&
    data.settlementType === "stealth" &&
    // Someone else's payment is theirs to claim.
    data.stealthPayee !== "other" &&
    !data.sendRecipientDisplay;
  // The recipient's receipt step on a shielded payout, behind its kill switch.
  const command = receiptCommand(item, RECIPIENT_RECEIPTS_LIVE);
  const refundAddress = useMemo(() => {
    if (intentStatus !== "refunded" || !data.deposit || !item.ownerWallet) return null;
    const verified = verifyStoredDeposit(data.deposit, DEPOSIT_ATTESTATION_PIN.signer, {
      owner: item.ownerWallet,
      intentId: item.id,
    });
    return verified.ok ? verified.stored.attested.refund_address : null;
  }, [data.deposit, intentStatus, item.id, item.ownerWallet, DEPOSIT_ATTESTATION_PIN.signer]);

  // A Canton delivery is Riddler's attested update and nothing else: a receipt
  // hash or a `filled` substatus is not one there.
  const cantonRow = isCantonDestinationChainId(data.toChainId);
  const [, refreshClock] = useState(0);
  const now = Date.now();
  const fillElapsedMs = live ? elapsedSincePayment(data.fillStartedAt, now) : undefined;
  const stateCopy = describeSwapState(intentStatus, {
    expectedFillSeconds: data.expectedFillSeconds,
    rampRecovery: item.rampOperationId !== undefined,
    destChainName,
    elapsedMs: live ? now - timestamp : undefined,
    fillElapsedMs,
    // The status-only view withholds the receipt hash and substatus; its
    // `settlement_confirmed` stands in, so a delivered private swap never reads
    // as stuck.
    hasSettlementReceipt: cantonRow
      ? !!data.cantonUpdateId
      : !!data.settlementTxHash || data.settlementConfirmed === true,
    substatus: cantonRow && data.substatus === "filled" ? null : data.substatus,
  });

  // Update the expanded status when its threshold passes, even if polling pauses.
  const remainingEstimateMs = isExpanded ? stateCopy?.detailExpiresInMs : undefined;
  useEffect(() => {
    if (remainingEstimateMs === undefined) return;
    const timeout = setTimeout(() => refreshClock((tick) => tick + 1), remainingEstimateMs);
    return () => clearTimeout(timeout);
  }, [remainingEstimateMs]);

  // Fee is reconstructed from the stored rate (usdIn * feeRate%), so it is
  // marked approximate: the exact figure is not persisted in history.
  const inUsd = fromToken ? usd(data.fromAmount, fromToken.decimals, fromToken.symbol) : null;
  const feeUsd = estimatedFeeUsd(inUsd, Number.isFinite(data.feeRate) ? data.feeRate : 0);

  const send = data.sendRecipientDisplay;
  const swapPayee = data.swapRecipientLabel ?? (recipientTag && `@${recipientTag}`);
  const payee = send?.label ?? swapPayee;
  const mode =
    send?.mode ??
    (recipientTag || data.settlementType === "shielded"
      ? "Shielded"
      : data.settlementType === "stealth"
        ? "Stealth"
        : data.settlementType === "public"
          ? "Public"
          : undefined);
  const toZkMoney =
    recipientTag !== null || data.destinationType === "aztec" || data.settlementType === "shielded";
  const received = toAmount && `${toAmount} ${tokenLabel(toSymbol)}`;
  const exact = `${fromAmount} ${tokenLabel(fromSymbol)}`;
  // The line above already shows the amount, unless it had to shorten it.
  const shortened = amountShortened(fromAmount);
  const toSomeone = !!payee || data.stealthPayee === "other";

  const result = (() => {
    switch (status) {
      case "Done":
        return canGoToClaims
          ? received && `${received} to claim`
          : received && `${received} ${toSomeone ? "sent" : "received"}`;
      case "Failed":
        return NO_FUNDS_MOVED_NOTICE;
      case "Unconfirmed":
        return "Funds may have moved.";
      case "Refunded":
        // A deposit refund goes to the attested address, or to a sender only
        // that sender can name (an exchange).
        if (refundAddress) return `${shortened ? exact : "Sent"} back to`;
        return isTronChainId(data.fromChainId)
          ? `${shortened ? exact : "Sent"} back. From an exchange? Contact it if not credited.`
          : `${shortened ? `${exact} back` : "Back"} in wallet.`;
      case "Expired":
        return "Quote expired. Nothing sent.";
      default:
        return undefined;
    }
  })();

  const viewTransaction = fillExplorerUrl ?? explorerUrl;
  const viewLabel = fillExplorerUrl ? `View transaction on ${destChainName}` : "View transaction";
  const main = canRetry ? (
    <button type="button" className="activity-main-btn" onClick={() => onRetry?.(item)}>
      {intentStatus === "failed" ? "Try again" : "New quote"}
    </button>
  ) : canGoToClaims ? (
    <button type="button" className="activity-main-btn" onClick={onClaimNudge}>
      View Stealth funds
    </button>
  ) : status === "Unconfirmed" && viewTransaction ? (
    <a
      className="activity-main-btn"
      href={viewTransaction}
      target="_blank"
      rel="noopener noreferrer"
    >
      View transaction
      <span className="sr-only"> (opens in new tab)</span>
    </a>
  ) : linksSignIn?.kind === "sign_in" ? (
    <LinksSignIn action={linksSignIn} className="activity-main-btn" />
  ) : undefined;
  const linksShownAsMain = linksSignIn?.kind === "sign_in" && !canRetry && !canGoToClaims;

  return (
    <ActivityRow
      from={<TokenMark symbol={fromSymbol} chainId={data.fromChainId} />}
      to={<TokenMark symbol={toSymbol} chainId={toZkMoney ? "zkmoney" : data.toChainId} />}
      amount={fromAmount}
      status={status}
      timestamp={timestamp}
      isExpanded={isExpanded}
      onToggle={onToggle}
      mode={mode}
      type={send ? "Send" : item.rampOperationId !== undefined ? "Move" : "Swap"}
      meta={
        <>
          {feeUsd != null && status === "Done" && <span>Fee ≈ {fmtFeeUsd(feeUsd)}</span>}
          {item.initiator === "agent" && item.agentLabel && <span>via {item.agentLabel}</span>}
        </>
      }
      main={main}
      icons={
        <>
          {viewTransaction && status !== "Unconfirmed" && (
            <IconLink label={viewLabel} href={viewTransaction} />
          )}
          {fillExplorerUrl && explorerUrl && <IconLink label="View deposit" href={explorerUrl} />}
          {canReport && (
            <BugReport
              trigger="icon"
              screen="activity"
              order={{
                label:
                  status === "Unconfirmed"
                    ? "Funds may have moved"
                    : `${send ? "Send" : "Swap"} ${status.toLowerCase()}`,
                at: timestamp,
                ref: () => buildHistoryFailureRef(item, wallet, APP_VERSION),
              }}
            />
          )}
        </>
      }
    >
      {live && stateCopy && <SwapRowProgress item={item} copy={stateCopy} />}
      {shortened && status !== "Refunded" && (
        <p>{status === "Pending" || (status === "Done" && !toSomeone) ? `${exact} sent` : exact}</p>
      )}
      {result && <p role="status">{result}</p>}
      {refundAddress && <AddressValue value={refundAddress} label="Refund address" />}
      {payee && <p className="activity-open__payee">To {payee}</p>}
      {command && <ReceiptCommand command={command} />}
      {mode === "Shielded" && (
        <p className="activity-open__note">
          <ShieldedDisclosure />
        </p>
      )}
      {linksSignIn && !linksShownAsMain && (
        <LinksSignIn action={linksSignIn} className="btn btn--ghost btn--sm" />
      )}
    </ActivityRow>
  );
}

/**
 * The live bar: send, move, arrive (no middle step on one chain). A segment
 * fills only when the Worker reported it; past the quoted time it turns slow.
 */
function SwapRowProgress({ item, copy }: { item: SwapActivityItem; copy: SwapStateCopy }) {
  const { data, intentStatus, timestamp } = item;
  const steps = data.isCrossChain ? 3 : 2;
  const funded =
    data.fillStartedAt !== undefined || hasPaymentProgress(intentStatus, data.substatus);
  const awaitingRecipient = isAwaitingRecipient(intentStatus, data.substatus);
  const delivered =
    data.substatus === "filled" || !!data.settlementTxHash || data.settlementConfirmed === true;
  const elapsed = rowElapsed(data.fillStartedAt, timestamp, Date.now());
  const slow = funded && !delivered && elapsed >= fillOverdueThresholdMs(data.expectedFillSeconds);
  return (
    <>
      <StepProgress
        name={copy.headline}
        steps={steps}
        step={!funded ? 0 : delivered ? steps - 1 : 1}
        state={!funded ? "waiting" : slow ? "slow" : "running"}
        label={
          !funded || delivered || awaitingRecipient
            ? copy.headline
            : slow
              ? "Slower than usual"
              : "Moving"
        }
        time={
          awaitingRecipient ? undefined : (
            <Elapsed
              since={data.fillStartedAt ?? timestamp}
              of={
                funded && data.fillStartedAt !== undefined
                  ? (quotedFillWindowMs(data.expectedFillSeconds) ?? null)
                  : undefined
              }
            />
          )
        }
      />
      {copy.support && <p className="activity-open__note">{copy.support}</p>}
    </>
  );
}

// ============================================================
// Collapsed summary preview
// ============================================================

function SummaryPreview({ item }: { item: SwapActivityItem }) {
  const fromToken = getTokenInfo(item.data.fromToken, item.data.fromChainId);
  const toToken = getTokenInfo(item.data.toToken, item.data.toChainId);
  const fromSymbol = fromToken?.symbol ?? truncateAddress(item.data.fromToken);
  const toSymbol = toToken?.symbol ?? truncateAddress(item.data.toToken);
  return (
    <span className="activity-strip__latest">
      <TokenMark symbol={fromSymbol} chainId={item.data.fromChainId} />
      <FlowArrow />
      <TokenMark symbol={toSymbol} chainId={item.data.toChainId} />
      <StatusWord status={swapRowStatus(item.intentStatus, item.data.substatus)} />
    </span>
  );
}

// ============================================================
// Main Component
// ============================================================

interface LocalHistory {
  claims?: readonly ClaimReceipt[];
  sends: readonly SendActivityItem[];
  purchases: readonly RampOperationSummary[];
  cashOuts: readonly OfframpActivityItem[];
}

interface LocalRowProps {
  isExpanded: boolean;
  onToggle: () => void;
}

const SEND_STATUS: Record<SendActivityItem["status"], RowStatus> = {
  pending: "Pending",
  completed: "Done",
  failed: "Failed",
};

function ClaimRow({ receipt }: { receipt: ClaimReceipt }) {
  // Drop expansion with the receipt. The feed can outlive a wallet session.
  const [expanded, setExpanded] = useState(false);
  const { chainId, amount, symbol, timestamp } = receipt;
  const chain = chainId as SelectableChainId;
  return (
    <ActivityRow
      isExpanded={expanded}
      onToggle={() => setExpanded((open) => !open)}
      from={<span>Claim</span>}
      to={symbol ? <TokenMark symbol={symbol} chainId={chain} /> : <span>Stealth</span>}
      amount={amount}
      amountAfter="to"
      status="Done"
      timestamp={timestamp}
      mode="Stealth"
      type="Claim"
    >
      <p>
        {symbol ? `${amount} ${symbol} claimed` : "Payment claimed"} on{" "}
        {EXTENDED_CHAIN_NAMES[chain] ?? `chain ${chain}`}
      </p>
    </ActivityRow>
  );
}

function SendRow({ item, ...row }: LocalRowProps & { item: SendActivityItem }) {
  const { data, status } = item;
  const amount = formatTokenAmount(BigInt(data.amount), data.decimals, data.decimals);
  const mark = <TokenMark symbol={data.symbol} chainId={data.chainId as SelectableChainId} />;
  const explorer = getExplorerTxUrl(data.chainId as SelectableChainId, data.txHash);
  return (
    <ActivityRow
      {...row}
      from={mark}
      to={mark}
      amount={amount}
      status={SEND_STATUS[status]}
      timestamp={item.timestamp}
      mode="Public"
      type="Send"
      icons={explorer && <IconLink label="View transaction" href={explorer} />}
    >
      {amountShortened(amount) && <p>{`${amount} ${tokenLabel(data.symbol)}`}</p>}
      <AddressValue value={data.recipient} label="Recipient" />
    </ActivityRow>
  );
}

const moneyText = ({ asset, atomic }: RampOperationSummary["pay"]): string =>
  `${formatTokenAmount(BigInt(atomic), asset.decimals, asset.decimals)} ${
    asset.kind === "crypto" ? tokenLabel(asset.symbol) : asset.currency
  }`;

function purchaseRow(purchase: RampOperationSummary): { status: RowStatus; result?: string } {
  if (purchase.abandoned)
    return purchase.submitted
      ? { status: "Unconfirmed", result: "Dismissed. Don’t pay again." }
      : { status: "Cancelled", result: "Nothing sent." };
  if (purchase.cancelled) return { status: "Cancelled", result: "Order cancelled." };
  if (purchase.payout_state === "held") {
    const release = heldReleaseEstimate(purchase);
    return {
      status: "Held",
      result: release ? `Est. release ${formatRampDay(release)}. Not guaranteed.` : "Held by Peer",
    };
  }
  switch (purchase.state) {
    case "completed":
      return {
        status: purchase.terminal ? "Done" : "Pending",
        result: `${moneyText(purchase.pay)} paid`,
      };
    case "in_doubt":
      return { status: "Unconfirmed", result: "Don’t pay again." };
    case "failed":
      return {
        status: "Failed",
        result: purchase.submitted ? "Paid already? No refund." : "Nothing sent.",
      };
    case "quoted":
      return { status: "Expired", result: "Nothing sent." };
    case "action_required":
      return { status: "Pending", result: "Waiting for you" };
    default:
      return { status: "Pending", result: "In progress" };
  }
}

function PurchaseRow({
  purchase,
  onOpen,
  ...row
}: LocalRowProps & { purchase: RampOperationSummary; onOpen?: () => void }) {
  const { status, result } = purchaseRow(purchase);
  const { asset, atomic } = purchase.receive;
  const reopenable = summaryReopenable(purchase);
  const open = summaryBlocksNewPurchase(purchase) || status === "Held" || reopenable;
  return (
    <ActivityRow
      {...row}
      from={<RailMark id={purchase.rail.id} label={purchase.rail.label} />}
      to={
        <TokenMark symbol={asset.kind === "crypto" ? asset.symbol : "USDC"} chainId={BASE_CHAIN} />
      }
      amount={formatTokenAmount(BigInt(atomic), asset.decimals, asset.decimals)}
      amountAfter="to"
      status={status}
      timestamp={Date.parse(purchase.created_at)}
      mode="Public"
      type="Buy"
      main={
        open &&
        onOpen && (
          <button
            type="button"
            className="activity-main-btn"
            onClick={() => {
              if (reopenable) undismissRampSummary(purchase.operation_id);
              onOpen();
            }}
          >
            Open purchase
          </button>
        )
      }
      icons={
        purchase.signal_tx && (
          <IconLink
            label="View transaction"
            href={getExplorerTxUrl(BASE_CHAIN, purchase.signal_tx)}
          />
        )
      }
    >
      {result && <p role="status">{result}</p>}
    </ActivityRow>
  );
}

const CASH_OUT_STATUS: Record<OfframpActivityItem["status"], RowStatus> = {
  mixed: "Partial",
  open: "Pending",
  in_doubt: "Unconfirmed",
  delivered: "Done",
  returned: "Withdrawn",
  not_started: "Failed",
};

function CashOutRow({
  item,
  onOpen,
  ...row
}: LocalRowProps & { item: OfframpActivityItem; onOpen?: () => void }) {
  const { status, phase, totals, data } = item;
  const railLabel = railName({ rail: { id: data.rail, label: data.rail } });
  const result = {
    mixed: totals && formatMixedCashOut(totals.filled, totals.returned),
    open: undefined,
    in_doubt: "Don’t deposit again.",
    delivered: `Paid to your ${railLabel} (${data.currency})`,
    returned: "Back in wallet.",
    not_started: "Nothing deposited.",
  }[status];
  const progress =
    status === "open" ? cashOutProgress(phase, Date.now() - item.timestamp) : undefined;
  return (
    <ActivityRow
      {...row}
      from={<TokenMark symbol="USDC" chainId={BASE_CHAIN} />}
      to={<RailMark id={data.rail} label={railLabel} />}
      amount={formatTokenAmount(BigInt(data.amount), 6, 6)}
      status={CASH_OUT_STATUS[status]}
      timestamp={item.timestamp}
      mode="Public"
      type="Cash out"
      main={
        (status === "open" || status === "in_doubt") &&
        onOpen && (
          <button type="button" className="activity-main-btn" onClick={onOpen}>
            Open cash-out
          </button>
        )
      }
    >
      {progress && (
        <StepProgress
          name="Cash out"
          steps={CASH_OUT_STEPS}
          step={progress.step}
          state={progress.state}
          label={progress.label}
          fraction={progress.fraction}
          time={progress.timed ? <Elapsed since={item.timestamp} /> : undefined}
        />
      )}
      {result && <p role="status">{result}</p>}
    </ActivityRow>
  );
}

interface ActivityFeedProps {
  activities: SwapActivityItem[];
  localHistory?: LocalHistory;
  isLoading: boolean;
  error: string | null;
  hasMore: boolean;
  isConnected: boolean;
  enableAgents?: boolean;
  /** Connected wallet; used to choose per-row private-intent recovery. */
  connectedWallet?: string;
  /** Wallet bound to the active SIWE session, when one exists. */
  sessionWallet?: string;
  /** Connected but no wallet session yet: server history needs a one-time sign-in. */
  needsSignIn: boolean;
  /** Sign-in is in progress (wallet signature pending). */
  isSigningIn: boolean;
  /** Prompt the wallet sign-in, then load history. */
  onSignIn: () => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  /** Show Buy with its open purchase; absent where Buy is not offered. */
  onOpenPurchase?: () => void;
  /** Show Cash out with its open order; absent where it is not offered. */
  onOpenCashOut?: () => void;
  /** Re-open the swap panel prefilled with a failed/refunded swap (optional). */
  onRetrySwap?: (item: SwapActivityItem) => void;
  /**
   * Take the user to the claim. Turns the "N claimable" row from a statement
   * into the action it is describing (#352 item 3).
   */
  onClaimNudge?: () => void;
  /** What is waiting, e.g. "4.98 DAI waiting on Base"; null when amounts are unknown. */
  claimWaiting?: string | null;
  /** The claimable count to show, when the caller knows better than the server (a scan). */
  claimableCount?: number;
  /** Render as the History panel inside Candidate D's wallet overview. */
  embedded?: boolean;
}

/** Explicit "sign in to load history" affordance (no auto signature on connect). */
function SignInPrompt({
  isSigningIn,
  onSignIn,
  compact,
}: {
  isSigningIn: boolean;
  onSignIn: () => void;
  compact?: boolean;
}) {
  const look = useLook();
  return (
    <div className={compact ? "activity-signin activity-signin--compact" : "activity-signin"}>
      <button className="btn btn--ghost btn--sm" onClick={onSignIn} disabled={isSigningIn}>
        {isSigningIn
          ? "Check wallet…"
          : look === "candidate-d"
            ? "Load history (no gas)"
            : "Sign in to load history"}
      </button>
    </div>
  );
}

export function ActivityFeed({
  activities,
  localHistory,
  isLoading,
  error,
  hasMore,
  isConnected,
  enableAgents,
  connectedWallet,
  sessionWallet,
  needsSignIn,
  isSigningIn,
  onSignIn,
  onRefresh,
  onLoadMore,
  onOpenPurchase,
  onOpenCashOut,
  onRetrySwap,
  onClaimNudge,
  claimWaiting = null,
  claimableCount: claimableOverride,
  embedded = false,
}: ActivityFeedProps) {
  const look = useLook();
  const [open, setOpen] = useState(false);
  const historyId = useId();
  const [expandedIds, setExpandedIds] = useState(new Set<string>());
  const { claimableCount: serverClaimableCount } = useSettlements();
  const claimableCount = claimableOverride ?? serverClaimableCount;
  const { prices, isLive } = usePrices();
  const linksSignInAction = useMemo<LinksSignInAction>(
    () => ({ kind: "sign_in", onSignIn, isSigningIn }),
    [onSignIn, isSigningIn],
  );

  const linksSignInFor = useCallback(
    (item: SwapActivityItem): LinksSignInAction | undefined => {
      const kind = linksRecoveryKind({
        legsWithheld: item.legsWithheld === true,
        ownerWallet: item.ownerWallet,
        connectedWallet,
        sessionWallet,
      });
      if (kind === "none") return undefined;
      if (kind === "sign_in") return linksSignInAction;
      return item.ownerWallet
        ? { kind: "switch_wallet", ownerWallet: item.ownerWallet }
        : undefined;
    },
    [connectedWallet, linksSignInAction, sessionWallet],
  );

  const toggleExpanded = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // USD valuation, guarded to the priced token set so unknown tokens hide their
  // value instead of showing a misleading $1 par.
  const usd = useCallback<UsdFn>(
    (rawAmount, decimals, symbol) => swapUsd(prices, rawAmount, decimals, symbol),
    [prices],
  );

  // In-flight swaps pin to a LIVE section; settled ones fall to the list below.
  const live = useMemo(
    () => activities.filter((a) => !isTerminalIntentStatus(a.intentStatus)),
    [activities],
  );
  const past = useMemo(
    () => activities.filter((a) => isTerminalIntentStatus(a.intentStatus)),
    [activities],
  );

  // Lifetime volume (sum of priced USD-in) + swap count for the header stat.
  const volumeUsd = useMemo(
    () =>
      totalUsd(
        activities.flatMap(({ data }) => {
          const t = getTokenInfo(data.fromToken, data.fromChainId);
          return t ? [{ symbol: t.symbol, usd: usd(data.fromAmount, t.decimals, t.symbol) }] : [];
        }),
        isLive,
      ),
    [activities, usd, isLive],
  );

  // Auto-expand while a swap is live so the user can watch it settle.
  useEffect(() => {
    if (live.length > 0) setOpen(true);
  }, [live.length]);

  const latest = live[0] ?? activities[0];
  const count = activities.length;
  const rowState = (key: string): LocalRowProps => ({
    isExpanded: expandedIds.has(key),
    onToggle: () => toggleExpanded(key),
  });
  const claims =
    isConnected && connectedWallet && connectedWallet.toLowerCase() === sessionWallet?.toLowerCase()
      ? (localHistory?.claims ?? [])
      : [];
  const claimed = claimedSwaps(activities, claims, connectedWallet);
  const historyRows = localHistory
    ? [
        ...claims.map((receipt) => ({
          key: `claim:${receipt.id}`,
          timestamp: receipt.timestamp,
          content: <ClaimRow receipt={receipt} />,
        })),
        ...localHistory.sends.map((item) => ({
          key: `send:${item.id}`,
          timestamp: item.timestamp,
          content: <SendRow item={item} {...rowState(`send:${item.id}`)} />,
        })),
        ...localHistory.purchases
          .filter((purchase) => purchase.wallet === connectedWallet?.toLowerCase())
          .map((purchase) => ({
            key: `buy:${purchase.operation_id}`,
            timestamp: Date.parse(purchase.created_at),
            content: (
              <PurchaseRow
                purchase={purchase}
                onOpen={onOpenPurchase}
                {...rowState(`buy:${purchase.operation_id}`)}
              />
            ),
          })),
        ...localHistory.cashOuts.map((item) => ({
          key: `cash-out:${item.id}`,
          timestamp: item.timestamp,
          content: (
            <CashOutRow item={item} onOpen={onOpenCashOut} {...rowState(`cash-out:${item.id}`)} />
          ),
        })),
        ...activities.map((item) => ({
          key: `swap:${item.id}`,
          timestamp: item.timestamp,
          content: (
            <SwapRow
              item={item}
              isExpanded={expandedIds.has(item.id)}
              onToggle={() => toggleExpanded(item.id)}
              usd={usd}
              live={!isTerminalIntentStatus(item.intentStatus)}
              reportable
              wallet={connectedWallet}
              onRetry={onRetrySwap}
              onClaimNudge={claimed.has(item.id) ? undefined : onClaimNudge}
              linksSignIn={linksSignInFor(item)}
            />
          ),
        })),
      ].sort((a, b) => b.timestamp - a.timestamp)
    : undefined;
  const showSkeletons = isLoading && (historyRows?.length ?? count) === 0;
  // Candidate D: the history stays shut under a "History" toggle until asked
  // for (owner rule), like classic's summary row; a live swap still opens it.
  const historyToggle = localHistory !== undefined && look === "candidate-d" && !embedded;
  const bodyShown = embedded || (localHistory !== undefined && !historyToggle) || open;

  return (
    <div className={`activity-strip${embedded ? " activity-strip--embedded" : ""}`}>
      {historyToggle && (
        <button
          type="button"
          className="activity-strip__summary activity-strip__summary--history"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={historyId}
        >
          <span className="activity-strip__title">History</span>
          <Chevron open={open} className="activity-strip__chevron" />
        </button>
      )}
      {!localHistory && (
        <button
          className="activity-strip__summary"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          <span className="activity-strip__title">Activity</span>
          <span className="activity-strip__preview">
            {!isConnected ? (
              <span className="activity-strip__muted">{UI.CONNECT_TO_VIEW} activity</span>
            ) : latest ? (
              <>
                <SummaryPreview item={latest} />
                {count > 1 && <span className="activity-strip__count">+{count - 1}</span>}
              </>
            ) : (
              <span className="activity-strip__muted">No activity</span>
            )}
            {claimableCount > 0 && (
              <span className="activity-strip__claim-chip">{claimableCount} claimable</span>
            )}
          </span>
          <Chevron open={open} className="activity-strip__chevron" />
        </button>
      )}

      {bodyShown && (
        <div className="activity-strip__body" id={historyToggle ? historyId : undefined}>
          {!embedded && (
            <div className="activity-strip__toolbar">
              {!localHistory && isConnected && count > 0 && (
                <span className="activity-strip__stat">
                  <span>{volumeUsd === null ? "--" : fmtUsd(volumeUsd)} traded</span>
                  <span>
                    {count} {count === 1 ? "swap" : "swaps"}
                  </span>
                </span>
              )}
              <button
                className="btn btn--ghost btn--sm activity-refresh-btn"
                onClick={onRefresh}
                disabled={isLoading}
                aria-label="Refresh activity"
                title="Refresh activity"
              >
                <svg
                  viewBox="0 0 16 16"
                  width="13"
                  height="13"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={
                    isLoading
                      ? "activity-refresh-icon activity-refresh-icon--spinning"
                      : "activity-refresh-icon"
                  }
                >
                  <path d="M13.65 4.5A6 6 0 1 0 14 8" />
                  <path d="M14 1.5V5h-3.5" />
                </svg>
              </button>
            </div>
          )}

          {/* The nudge #352 asked for existed here as an inert <div>: it told the
              user something was claimable and never said where or how. Now it is
              the way to the Stealth funds view.
              (The collapsed-header chip stays a plain span: it lives inside the
              strip's own toggle button and cannot nest one.) */}
          {isConnected && claimableCount > 0 && (
            <button
              type="button"
              className="activity-strip__claimable"
              aria-label={`${claimWaiting ?? `${claimableCount} claimable`}. Open Stealth funds`}
              onClick={onClaimNudge}
              disabled={!onClaimNudge}
            >
              <span className="activity-strip__claim-chip">{claimableCount} claimable</span>
              {claimWaiting !== null && (
                <span className="activity-strip__claimable-text">{claimWaiting}</span>
              )}
              {onClaimNudge && <span className="activity-strip__claim-go">Claim</span>}
            </button>
          )}

          <div className="activity-feed" aria-live="polite" aria-label="Activity feed">
            {historyRows ? (
              <>
                {needsSignIn && (
                  <SignInPrompt isSigningIn={isSigningIn} onSignIn={onSignIn} compact />
                )}
                {error && !needsSignIn && (
                  <p className="error-text" role="status">
                    History could not load.
                  </p>
                )}
                {showSkeletons ? (
                  <ActivitySkeleton />
                ) : historyRows.length === 0 ? (
                  <div className="activity-empty">
                    <p>{look === "candidate-d" ? "Your first swap shows here." : "Nothing yet"}</p>
                  </div>
                ) : (
                  <ul className="activity-history">
                    {historyRows.map(({ key, content }) => (
                      <li key={key}>{content}</li>
                    ))}
                  </ul>
                )}
                {hasMore && !needsSignIn && (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={onLoadMore}
                    disabled={isLoading}
                  >
                    {isLoading ? "Loading…" : "Load more"}
                  </button>
                )}
              </>
            ) : !isConnected ? (
              <div className="activity-empty">
                <p>{UI.CONNECT_TO_VIEW} activity</p>
              </div>
            ) : needsSignIn && count === 0 ? (
              // No session and nothing to show locally: lead with the sign-in
              // affordance instead of an empty/error state. Suppresses a stale
              // 401/403 error left from an expired token (the session was just
              // cleared, so the recovery is to sign in, not "Retry").
              <SignInPrompt isSigningIn={isSigningIn} onSignIn={onSignIn} />
            ) : error && !needsSignIn ? (
              <div className="activity-empty">
                <p className="error-text">{error}</p>
                <button className="btn btn--ghost btn--sm" onClick={onRefresh}>
                  Retry
                </button>
              </div>
            ) : showSkeletons ? (
              <>
                <ActivitySkeleton />
                <ActivitySkeleton />
                <ActivitySkeleton />
              </>
            ) : count === 0 ? (
              <div className="activity-empty">
                <p>{look === "candidate-d" ? "Your first swap shows here." : "Nothing yet"}</p>
              </div>
            ) : (
              <>
                {/* Local swaps render without a session; a session loads full
                    server history on top. Offer it inline when it's missing. */}
                {needsSignIn && (
                  <SignInPrompt isSigningIn={isSigningIn} onSignIn={onSignIn} compact />
                )}
                {live.length > 0 && (
                  <div className="activity-live" aria-label="Live swaps">
                    <span className="activity-live__label">Live</span>
                    {live.map((item) => (
                      <SwapRow
                        key={item.id}
                        item={item}
                        isExpanded={expandedIds.has(item.id)}
                        onToggle={() => toggleExpanded(item.id)}
                        usd={usd}
                        live
                        reportable
                        wallet={connectedWallet}
                        onRetry={onRetrySwap}
                        onClaimNudge={onClaimNudge}
                        linksSignIn={linksSignInFor(item)}
                      />
                    ))}
                  </div>
                )}

                {past.map((item) => (
                  <SwapRow
                    key={item.id}
                    item={item}
                    isExpanded={expandedIds.has(item.id)}
                    onToggle={() => toggleExpanded(item.id)}
                    usd={usd}
                    reportable
                    wallet={connectedWallet}
                    onRetry={onRetrySwap}
                    onClaimNudge={onClaimNudge}
                    linksSignIn={linksSignInFor(item)}
                  />
                ))}

                {hasMore && (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={onLoadMore}
                    disabled={isLoading}
                  >
                    {isLoading ? "Loading…" : "Load more"}
                  </button>
                )}
              </>
            )}
          </div>

          {isConnected && <AuthorizedAgents enabled={enableAgents} />}
        </div>
      )}
    </div>
  );
}
