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
import { formatTokenAmount, payoutDisplayDecimals, safeBigInt } from "../utils/format.js";
// EXTENDED_CHAIN_NAMES so a non-EVM destination (Tron) resolves a name.
import {
  EXTENDED_CHAIN_NAMES as CHAIN_NAMES,
  destinationDisclosure,
  extractPullAmount,
} from "@xochi/client";
import { usePrices } from "../hooks/usePrices.js";
import { quoteExpiryLabel } from "../lib/quoteCountdown.js";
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
import { TokenIcon } from "./TokenIcon.js";
import { LongTailTerms } from "./LongTailTerms.js";
import type { VerifiedLongTailQuote } from "@xochi/signer";
import { useClaimInXochiApp, useWidgetTabsShown } from "./widgetTabsContext.js";
import { CHAIN_ICONS, AZTEC_ICON } from "../assets/chains/index.js";

/** "$1.23", or "--" when the token is unpriced (never a fabricated $1 par). */
const usdLabel = (usd: number | null): string => (usd == null ? "--" : `$${usd.toFixed(2)}`);

// ============================================================
// Types
// ============================================================

interface TransactionPreviewProps {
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
   * Seconds until the quote hard-expires. The modal pauses auto-refresh, so
   * this counts down to expiry; at 0 the modal's expired notice takes over.
   */
  quoteExpiresIn?: number | null;
  /** A firm long-tail quote's verified terms (`intent.longTailTerms`). */
  longTailTerms?: VerifiedLongTailQuote | null;
}

// ============================================================
// Constants
// ============================================================

// ============================================================
// Component
// ============================================================

export function TransactionPreview({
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

  // Modal pauses auto-refresh, so this counts to hard expiry (no buffer).
  // Suppressed while signing; at 0 the modal's expired notice takes over.
  const expiryLabel = isLoading ? null : quoteExpiryLabel(quoteExpiresIn);

  // Parse amounts
  const fromBigInt = safeBigInt(fromAmount);
  const toAmount = safeBigInt(quote.toAmount);

  // Format values
  const fromFormatted = formatTokenAmount(fromBigInt, fromDecimals, 6);
  const toFormatted = formatTokenAmount(toAmount, toDecimals, 6);
  // The payout as the panel headline prints it, so the two never differ.
  const toLabel = formatTokenAmount(
    toAmount,
    toDecimals,
    payoutDisplayDecimals(toAmount, toDecimals),
  );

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
      : fees.label;

  // @xochi/client owns venue/privacy semantics; the widget only renders its
  // canonical disclosure.
  const destLabel = destinationDisclosure(destination).label;
  const settlementVenue: { name: string; icon?: string } =
    destination.type === "aztec"
      ? { name: "zk.money", icon: AZTEC_ICON }
      : { name: CHAIN_NAMES[toChainId], icon: CHAIN_ICONS[toChainId] };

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
  // What the confirm button starts. A pull quote's two signatures are counted
  // on the Payment row, so that case needs no line here.
  const nextStep = isDepositRoute
    ? `Next: an address to send the ${fromSymbol} to. Nothing to sign.`
    : approvalFirst === "required"
      ? `Next: approve ${fromSymbol} (gas), then sign ${signCount} in the wallet.`
      : approvalFirst === "unknown"
        ? `Next: sign ${signCount} in the wallet, after an approval (gas) if needed.`
        : signCount === "twice"
          ? null
          : "Next: sign once in the wallet.";

  return (
    <>
      <div className="tx-preview-body">
        <div className="tx-preview-transfer">
          {/* What leaves */}
          <div className="tx-preview-row tx-preview-row--out">
            <div className="tx-preview-icon">
              <svg
                viewBox="0 0 14 14"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M7 3v8M3 7l4 4 4-4" />
              </svg>
            </div>
            <div className="tx-preview-content">
              <span className="tx-preview-amount">
                <TokenIcon
                  symbol={fromSymbol}
                  className="inline-token-icon inline-token-icon--lg"
                />
                <span className="tx-preview-amount-num">
                  You pay{" "}
                  <span className="tx-preview-amount-value">
                    {fromFormatted} {fromSymbol}
                  </span>
                </span>
              </span>
              <span className="tx-preview-detail">
                <NetworkMark name={CHAIN_NAMES[fromChainId]} icon={CHAIN_ICONS[fromChainId]} />
                {isDepositRoute && " · sent manually"}
              </span>
              <span className="tx-preview-usd">{fiat(fromUsd)}</span>
            </div>
          </div>

          {/* Arrow */}
          <div className="tx-preview-arrow">
            <svg
              viewBox="0 0 12 20"
              width="10"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            >
              <path d="M6 2v16M2 14l4 4 4-4" />
            </svg>
          </div>

          {/* What arrives */}
          <div className="tx-preview-row tx-preview-row--in">
            <div className="tx-preview-icon">
              <svg
                viewBox="0 0 14 14"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M7 11V3M3 7l4-4 4 4" />
              </svg>
            </div>
            <div className="tx-preview-content">
              <span className="tx-preview-amount">
                <TokenIcon symbol={toSymbol} className="inline-token-icon inline-token-icon--lg" />
                <span className="tx-preview-amount-num">
                  You get {quote.delivery === "at_least" && "at least "}
                  <span className="tx-preview-amount-value">
                    {toLabel} {toSymbol}
                  </span>
                </span>
              </span>
              <span className="tx-preview-detail">
                {destination.recipientTag !== undefined ? (
                  <>Ethereum deposit for @{destination.recipientTag} on zk.money</>
                ) : (
                  <>
                    <NetworkMark name={settlementVenue.name} icon={settlementVenue.icon} />
                    {" · "}
                    {destLabel}
                  </>
                )}
              </span>
              <span className="tx-preview-usd">{fiat(toUsd)}</span>
            </div>
          </div>
        </div>
        {/* /tx-preview-transfer */}

        <div className="tx-preview-summary">
          <div className="tx-preview-fees">
            {pullAmountFormatted && (
              <div className="tx-preview-fee-row">
                <span>Authorized to collect</span>
                <span>
                  {pullAmountFormatted} {fromSymbol}
                </span>
              </div>
            )}
            {/* The panel drawer's figure and label, from the same helper: the
              served cost incl. the network minimum, never the venue rate alone. */}
            <div className="tx-preview-fee-row">
              <span>Fees (incl. network)</span>
              <span>{feeLabel}</span>
            </div>
            {longTailTerms && <LongTailTerms terms={longTailTerms} />}
          </div>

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
            <p className="tx-preview-claim-note">
              Lands at a one-time stealth address controlled by {sendRecipientDisplay.label}’s keys.
            </p>
          ) : !sendRecipientDisplay && quote.claimInfo ? (
            <div className="tx-preview-claim-info">
              <span className="tx-preview-claim-value">No gas needed to claim</span>
              <span className="tx-preview-claim-note">
                Lands in a one-time account only the connected wallet controls.{" "}
                {tabsShown
                  ? "Claim anytime from the Claims tab."
                  : claimInXochiApp
                    ? "Claim anytime in the Xochi app with the receiving wallet."
                    : "Claim anytime on the full widget, which opens in a new tab."}
              </span>
            </div>
          ) : null}

          {/* The panel's payment vocabulary, with the signature count read off
            the same pull authorization. */}
          <div className="tx-preview-payment">
            <span className="tx-preview-payment-label">Payment</span>
            <span
              className={`tx-preview-payment-value ${paysNoGas(paymentMethod, approval) ? "gasless" : ""}`}
            >
              {paymentSummary(paymentMethod, Boolean(quote.pullAuthorization), approval)}
            </span>
          </div>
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
                  ? `Existing allowance covers this ${action}. Any existing unlimited approval stays active.`
                  : unlimitedApproval
                    ? `Approve ${fromSymbol} for Permit2 once; it stays approved, and each later ${action} still needs your signature.`
                    : `Approve this ${action}’s exact amount. Later transactions may need approval gas again.`}
              </p>
              {approval !== "covered" && (
                <p className="tx-preview-approval-note">
                  {approvalMayNeedReset
                    ? "An existing non-zero allowance must be reset first, requiring another approval and gas."
                    : "A sufficient existing allowance stays active."}
                </p>
              )}
            </div>
          )}
        </div>
        {/* /tx-preview-summary */}
      </div>

      <div className="modal-actions">
        <button className="modal-btn modal-btn--cancel" onClick={onCancel} disabled={isLoading}>
          Cancel
        </button>
        <button className="modal-btn modal-btn--confirm" onClick={onConfirm} disabled={isLoading}>
          {isLoading && <span className="spinner spinner--small" />}
          {isDepositRoute
            ? "Continue"
            : isLoading
              ? (signingLabel ?? "Signing...")
              : sendRecipientDisplay
                ? confirmSend(sendRecipientDisplay)
                : "Confirm swap"}
        </button>
      </div>

      {/* No aria-live: a per-second tick would flood the screen-reader queue
          (and stack on the modal's phase live region). At-a-glance only. */}
      {expiryLabel && <p className="tx-preview-expiry">{expiryLabel}</p>}

      {nextStep && <p className="modal-note">{nextStep}</p>}
    </>
  );
}

// ============================================================
// Helpers
// ============================================================

/** A network as its logo and name: the confirm rows' network line. */
function NetworkMark({ name, icon }: { name: string; icon?: string }) {
  return (
    <>
      {icon && <img src={icon} alt="" className="inline-chain-icon" />}
      {name}
    </>
  );
}
