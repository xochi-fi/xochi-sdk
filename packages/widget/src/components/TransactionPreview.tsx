import { MarketImpact } from "./QuoteSeverity.js";
/**
 * TransactionPreview Component
 *
 * The "confirm" body of the swap flow modal: what leaves the wallet, what
 * arrives, and the fees, plus the Confirm/Cancel actions. The modal
 * shell (SwapFlowModal) owns the overlay, header, focus trap, and aria-live.
 */

import { useId } from "react";
import type {
  QuoteResponse,
  IntentDestination,
  SelectableChainId,
  PermitType,
  OriginApproval,
} from "../types/intent.js";
import { PAYMENT_METHODS, paysNoGas, resolvePaymentMethod } from "../types/intent.js";
import { checkedAddress, formatTokenAmount, formatPayout, safeBigInt } from "../utils/format.js";
import { tokenLabel, extractPullAmount } from "@xochi/client";
import { usePrices } from "../hooks/usePrices.js";
import { servedFees } from "../lib/feesLabel.js";
import { convertedFiat } from "../lib/fiatDisplay.js";
import { formatCostPct } from "../lib/priceImpact.js";
import { approxUsd } from "../lib/receiptCost.js";
import { usePreferences } from "../hooks/usePreferences.js";
import { paymentSummary } from "../lib/paymentSummary.js";
import { confirmSend, type SendRecipientDisplay } from "../pages/send/sendCopy.js";
import { ZKMONEY_ARRIVAL_NOTE } from "../pages/trade/zkMoney.js";
import { ShieldedDisclosure } from "../pages/send/ShieldedDisclosure.js";
import { SHIELDED_DESCRIPTION, SHIELDED_ENTRY_NOTE } from "../pages/trade/settlementCopy.js";
import { AddressValue } from "./AddressValue.js";
import { FlowArrow, ModeTag, TokenMark } from "./Marks.js";
import { clockLabel } from "./StepProgress.js";
import { LongTailTerms } from "./LongTailTerms.js";
import type { VerifiedLongTailQuote } from "@xochi/signer";
import { useClaimInXochiApp, useWidgetTabsShown } from "./widgetTabsContext.js";

/** "$1.23", or "--" when the token is unpriced (never a fabricated $1 par). */
const usdLabel = (usd: number | null): string => (usd == null ? "--" : `$${usd.toFixed(2)}`);

// ============================================================
// Types
// ============================================================

interface TransactionPreviewProps {
  compactApproval?: "ready" | "recheck" | "unavailable";
  quote: QuoteResponse;
  fromAmount: string;
  fromSymbol: string;
  fromDecimals: number;
  toSymbol: string;
  toDecimals: number;
  fromChainId: SelectableChainId;
  toChainId: SelectableChainId;
  destination: IntentDestination;
  sendRecipientDisplay?: SendRecipientDisplay;
  /** Someone else's name, or their address when no name was given. */
  recipientLabel?: string;
  /** Their full address or Stealth address, checked here before signing. */
  recipientValue?: string;
  onConfirm: () => void;
  onCancel: () => void;
  isLoading: boolean;
  /** First Stealth setup: names the second and final wallet prompt. */
  signingLabel?: string;
  permitType?: PermitType;
  /** Whether the pull needs an approval transaction first (usePermit, on-chain allowance). */
  approval: OriginApproval;
  approvalMayNeedReset: boolean;
  unlimitedApproval: boolean;
  setUnlimitedApproval: (enabled: boolean) => void;
  /**
   * Seconds until the quote hard-expires. A silent refresh normally replaces
   * the quote first; at 0 the modal's expired notice takes over.
   */
  quoteExpiresIn?: number | null;
  /** A firm long-tail quote's verified terms (`intent.longTailTerms`). */
  longTailTerms?: VerifiedLongTailQuote | null;
}

// ============================================================
// Component
// ============================================================

export function previewMode(destination: IntentDestination) {
  return destination.recipientTag !== undefined || destination.type === "aztec"
    ? "Shielded"
    : destination.type === "stealth"
      ? "Stealth"
      : "Public";
}

export function TransactionPreview({
  compactApproval,
  quote,
  fromAmount,
  fromSymbol,
  fromDecimals,
  toSymbol,
  toDecimals,
  fromChainId,
  toChainId,
  destination,
  sendRecipientDisplay,
  recipientLabel,
  recipientValue,
  onConfirm,
  onCancel,
  isLoading,
  signingLabel,
  permitType,
  approval,
  approvalMayNeedReset,
  unlimitedApproval,
  setUnlimitedApproval,
  quoteExpiresIn,
  longTailTerms = null,
}: TransactionPreviewProps) {
  const approvalNoteId = useId();
  const action = sendRecipientDisplay ? "send" : "swap";
  const tabsShown = useWidgetTabsShown();
  const claimInXochiApp = useClaimInXochiApp();
  const { estimateUsd, prices, livePrices } = usePrices();
  const { currency } = usePreferences().preferences;
  // The display currency (Preferences, or the host's), at the live rate;
  // USD, as worded before, when it is USD or has no live rate.
  const fiat = (usd: number | null): string =>
    usd == null ? "--" : (convertedFiat(usd, currency, livePrices) ?? usdLabel(usd));

  // Counts to hard expiry (no buffer). A silent refresh replaces the quote before
  // then, and its numbers; when none lands, the count reaches 0.
  // Hidden while signing; at 0 the modal's expired notice takes over.
  const secondsLeft =
    !isLoading && compactApproval !== "unavailable" && quoteExpiresIn != null && quoteExpiresIn > 0
      ? quoteExpiresIn
      : null;

  // Parse amounts
  const fromBigInt = safeBigInt(fromAmount);
  const toAmount = safeBigInt(quote.toAmount);

  // Format values
  const fromFormatted = formatTokenAmount(fromBigInt, fromDecimals, fromDecimals);
  const toFormatted = formatTokenAmount(toAmount, toDecimals, 6);
  // The payout as the panel headline prints it, so the two never differ.
  const toLabel = formatPayout(toAmount, toDecimals);

  // Origin-pull transparency (#170): the signed pull authorizes the solver to
  // collect exactly the input. Since it always matches, restating it ("Authorized
  // to collect 5 USDG") just duplicates the leaves card, so we surface it ONLY on
  // a mismatch -- the security-relevant case. The client also refuses to sign a
  // mismatched pull, so this is a belt-and-braces visual for an impossible state.
  const pullAmount = quote.pullAuthorization ? extractPullAmount(quote.pullAuthorization) : null;
  const pullMismatch = pullAmount !== null && pullAmount !== fromBigInt;
  const pullAmountFormatted =
    pullMismatch && pullAmount !== null ? formatTokenAmount(pullAmount, fromDecimals, 6) : null;

  const fromUsd = estimateUsd(fromFormatted, fromSymbol);
  const toUsd = estimateUsd(toFormatted, toSymbol);
  // The panel drawer's "Fees (incl. network)" figure, from the same helper.
  const inputTokens = (() => {
    const value = Number(fromBigInt) / 10 ** fromDecimals;
    return Number.isFinite(value) && value > 0 ? value : null;
  })();
  const fees = servedFees(quote, inputTokens, prices[fromSymbol]);
  const feeFiat = fees.usd == null ? null : convertedFiat(fees.usd, currency, livePrices);
  const feeLabel =
    fees.bps !== null && feeFiat !== null
      ? `${approxUsd(feeFiat)} (${formatCostPct(fees.bps)})`
      : fees.bps === null
        ? "unavailable"
        : fees.label;

  const mode = sendRecipientDisplay?.mode ?? previewMode(destination);

  // A deposit route first (the solver's own value is wrong there), then the
  // server-supplied method, then permit inference.
  const paymentMethod = resolvePaymentMethod(
    quote.paymentMethod,
    permitType,
    quote.gasless,
    quote.depositAddress,
  );
  const paymentInfo = PAYMENT_METHODS[paymentMethod];
  // A short Permit2 allowance sends one gasful approval before the signature.
  // Read only where the Payment row reads it (a gasless method): a method that
  // is not gasless already names its cost.
  const approvalFirst = paymentInfo.gasless ? approval : "none";
  // The count the signing flow asks for: the intent, plus the pull when the
  // quote carries one (`signingSlot` in @xochi/client, paymentSummary).
  const signCount = quote.pullAuthorization ? "twice" : "once";

  // A deposit route (Tron origin) confirms into an address to send to, not into
  // a wallet prompt. Every promise on this screen was written for the pull path
  // and reads as a lie here: the tokens do not leave the connected wallet, the
  // button does not open a signer, and nothing is signed at all.
  //
  // Keyed on the deposit address rather than on the resolved `deposit` label,
  // because these three strings promise what the CONFIRM BUTTON will do and
  // `useIntent.sign()` branches on exactly this field. Reading the label instead
  // would let a quote claiming `payment_method: "deposit"` with no address
  // promise a deposit screen and then open a wallet prompt. The label is derived
  // from the same field, so on every well-formed quote the two agree anyway.
  const isDepositRoute = !!quote.depositAddress;
  // What the confirm button starts, and what it costs.
  const signStep = `sign ${signCount}.`;
  const signatures = compactApproval ? <span>{signStep}</span> : signStep;
  const nextStep = isDepositRoute ? (
    `Next: a ${tokenLabel(fromSymbol)} deposit address. Nothing to sign.`
  ) : approvalFirst === "required" ? (
    <>
      {`Next: approve ${tokenLabel(fromSymbol)} (gas), `}
      {signatures}
    </>
  ) : approvalFirst === "unknown" ? (
    <>Next: {signatures} May need an approval (gas).</>
  ) : paysNoGas(paymentMethod, approval) ? (
    `No gas. Sign ${signCount}.`
  ) : (
    `${paymentSummary(paymentMethod, Boolean(quote.pullAuthorization), approval)}. Sign ${signCount}.`
  );
  const confirmName = sendRecipientDisplay ? confirmSend(sendRecipientDisplay) : "Confirm swap";
  // The name a person gave; an address alone is on its own line below.
  const payeeName =
    recipientLabel && recipientValue && recipientLabel === checkedAddress(recipientValue)
      ? undefined
      : recipientLabel;

  const decimal = fromFormatted.indexOf(".");
  const minimum = quote.delivery === "at_least" && (
    <span className="flow-line__word">at least</span>
  );
  const payout = <b className="tx-preview-amount-value">{toLabel}</b>;
  const note = <p className="modal-note">{nextStep}</p>;

  return (
    <>
      <div className="tx-preview-body">
        <div className="flow-line">
          <span className="sr-only">You pay</span>
          <b className="tx-preview-amount-value">
            {compactApproval && decimal > 0 ? (
              <>
                {fromFormatted.slice(0, decimal)}
                <wbr />
                {fromFormatted.slice(decimal)}
              </>
            ) : (
              fromFormatted
            )}
          </b>
          <TokenMark symbol={fromSymbol} chainId={fromChainId} />
          <FlowArrow />
          <span className="sr-only">You get</span>
          {!compactApproval && minimum}
          <span className="tx-preview-payout">
            {compactApproval ? (
              <span className="cd-approval__receive">
                {minimum}
                {payout}
              </span>
            ) : (
              payout
            )}
            <TokenMark
              symbol={toSymbol}
              chainId={
                destination.recipientTag !== undefined || destination.type === "aztec"
                  ? "zkmoney"
                  : toChainId
              }
            />
          </span>
          {!compactApproval && <ModeTag mode={mode} />}
        </div>
        {(payeeName || recipientValue) && (
          <div className="flow-payee">
            {payeeName && <span>To {payeeName}</span>}
            {recipientValue && <AddressValue value={recipientValue} label="Recipient" />}
          </div>
        )}
        <div className="flow-money">
          <span>
            {fiat(fromUsd)}
            <span className="sr-only"> to {fiat(toUsd)}</span>
          </span>
          <span>Fee {feeLabel}</span>
        </div>

        <div className="tx-preview-summary">
          {(pullAmountFormatted || longTailTerms) && (
            <div className="tx-preview-fees">
              {pullAmountFormatted && (
                <div className="tx-preview-fee-row">
                  <span>Authorized to collect</span>
                  <span>
                    {pullAmountFormatted} {tokenLabel(fromSymbol)}
                  </span>
                </div>
              )}
              {longTailTerms && <LongTailTerms terms={longTailTerms} />}
            </div>
          )}

          <MarketImpact bps={quote.marketImpactBps} />

          {/* Stealth claim info (shown for stealth/shielded settlements). The
            settlement venue is already on the arrives line, so this is just the
            claim mechanics, kept to one line. */}
          {(destination.recipientTag !== undefined ||
            (destination.type === "aztec" && destination.shielded)) && (
            <p className="tx-preview-claim-note">
              {destination.recipientTag !== undefined ? (
                <>
                  <span>{SHIELDED_DESCRIPTION}</span>
                  <br />
                  <span>{SHIELDED_ENTRY_NOTE}</span>
                  <br />
                  {ZKMONEY_ARRIVAL_NOTE}
                </>
              ) : (
                <ShieldedDisclosure />
              )}
            </p>
          )}
          {sendRecipientDisplay?.mode === "Stealth" ? (
            <p className="tx-preview-claim-note">Only the recipient can claim it.</p>
          ) : !sendRecipientDisplay && quote.claimInfo ? (
            <div className="tx-preview-claim-info">
              <span className="tx-preview-claim-value">No gas needed to claim</span>
              <span className="tx-preview-claim-note">
                Only your wallet can claim it.{" "}
                {tabsShown
                  ? "See Claims."
                  : claimInXochiApp
                    ? "Claim in the Xochi app with this wallet."
                    : "Claim on the full widget (new tab)."}
              </span>
            </div>
          ) : null}

          {permitType === "permit2" && !isDepositRoute && (
            <div className="tx-preview-approval">
              {approval !== "covered" && (
                <label className="tx-preview-approval-choice">
                  <input
                    type="checkbox"
                    checked={unlimitedApproval}
                    onChange={(event) => setUnlimitedApproval(event.currentTarget.checked)}
                    disabled={isLoading}
                    aria-describedby={approvalNoteId}
                  />
                  Unlimited approval
                </label>
              )}
              <p id={approvalNoteId} className="tx-preview-approval-note">
                {approval === "covered"
                  ? "Already approved. Any unlimited approval stays active."
                  : unlimitedApproval
                    ? `Unlimited ${tokenLabel(fromSymbol)} approval to Permit2 stays active. Each ${action} still needs your signature.`
                    : "Approves this amount only. Later ones need gas again."}
              </p>
              {approval !== "covered" && (
                <p className="tx-preview-approval-note">
                  {approvalMayNeedReset
                    ? "Your old allowance resets first: one more approval and gas."
                    : "A larger allowance stays active."}
                </p>
              )}
            </div>
          )}
        </div>
        {/* /tx-preview-summary */}
      </div>

      {compactApproval && note}
      <div className="modal-actions">
        <button className="modal-btn modal-btn--cancel" onClick={onCancel} disabled={isLoading}>
          Cancel
        </button>
        <button
          className={`modal-btn modal-btn--confirm${compactApproval === "recheck" ? " cd-approval__recheck" : ""}`}
          onClick={onConfirm}
          disabled={isLoading || compactApproval === "unavailable"}
          aria-label={isDepositRoute || isLoading ? undefined : confirmName}
        >
          {isLoading && <span className="spinner spinner--small" />}
          {isDepositRoute ? "Continue" : isLoading ? (signingLabel ?? "Signing...") : "Confirm"}
          {/* At a glance only: a per-second tick would flood a screen reader. */}
          {secondsLeft !== null && !isLoading && (
            <time className="tx-preview-timer" aria-hidden="true">
              {clockLabel(secondsLeft * 1000)}
            </time>
          )}
        </button>
      </div>
      {!compactApproval && note}
    </>
  );
}
