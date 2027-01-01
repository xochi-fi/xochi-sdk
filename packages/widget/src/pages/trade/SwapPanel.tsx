import type { CantonConnectResult, HostCantonRecipient } from "@xochi/widget-lib";
/**
 * SwapPanel
 *
 * Lean market-swap surface for the unified launch screen. Cross-chain token
 * in/out across the 6 supported chains. Public and stealth settlement are live;
 * stealth destinations are narrowed by solver capabilities and local factory
 * trust. Market orders only -- limit orders and direct Aztec settlement
 * remain unavailable (#142). zk.money uses a public Ethereum deposit.
 *
 * Thin view over useSwapPanel: the hook owns all state/effects/handlers, this
 * component only renders JSX. Composed by Trade.tsx alongside AssetsStrip and
 * the transaction log.
 */

import { useMediaQuery } from "../configurator/useMediaQuery.js";
import { TokenIcon } from "../../components/TokenIcon.js";
import { WarningIcon } from "../../components/Icons.js";
import { estimateUsdFrom, usePrices } from "../../hooks/usePrices.js";
import { useClaimInXochiApp } from "../../components/widgetTabsContext.js";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useAccount } from "wagmi";
import { parseUnits, UserRejectedRequestError } from "viem";
import {
  HOST_WALLET_ID,
  HostWalletDisconnectedError,
  refusesStealth,
  robinhood,
  WalletChainUnchangedError,
} from "../../wagmi.js";
import { InfoButton } from "../../components/InfoButton.js";
import { InfoTip } from "../../components/InfoTip.js";
import { STATUS_GLYPH } from "../../lib/glyphs.js";
import { quoteRefreshSeconds } from "../../lib/quoteCountdown.js";
import { AMOUNT_TOO_LARGE_RETRY_LABEL, truncateServedReason } from "../../lib/declineGuidance.js";
import { formatBalance } from "../../utils/format.js";
import type { Token } from "../../types/intent.js";
import {
  tokenLabel,
  CANTON_COIN_MAINNET,
  EXTENDED_CHAIN_NAMES,
  findTokenBySymbol,
  isCantonPartyId,
  isTronChainId,
  QUOTE_BUSY_STATES,
  QUOTE_REFRESH_BUFFER_MS,
} from "@xochi/client";
import { joinChainNames } from "./config.js";
import {
  MODE_META,
  SETTLEMENT_FIX_LINE,
  SHIELDED_DEPOSIT_NOTE,
  SHIELDED_DESCRIPTION,
  STEALTH_PRIVACY_LIMITS,
  STEALTH_SIGN_WARNING,
  STEALTH_SETUP_CONFIRM,
} from "./settlementCopy.js";
import { useStealth } from "../../hooks/useStealth.js";
import { payeeShown, RecipientChip } from "../send/RecipientChip.js";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import { MetaAddressValue } from "../send/MetaAddressValue.js";
import { TokenSelector } from "./Selectors.js";
import { modeIcon } from "../../components/SettlementIcons.js";
import { QuoteDetails } from "../../components/QuoteDetails.js";
import { ErrorDisplay, useCountdown } from "../../components/ErrorDisplay.js";
import { getErrorInfo } from "../../lib/errorCategory.js";
import { BugReport } from "../../components/BugReport.js";
import { WrapModal } from "../../components/WrapModal.js";
import { SwapFlowModal } from "../../components/SwapFlowModal.js";
import { useCapabilities } from "../../hooks/useCapabilities.js";
import { RecipientSheet, recipientLabel } from "./RecipientSheet.js";
import { HighFeeReviewCard, highFeeTerms } from "./HighFeeReviewCard.js";
import { fromFold, toFold, useCardFold } from "./useCardFold.js";
import { useSwapPanel } from "./useSwapPanel.js";
import { useHeld } from "./useSwapAmount.js";
import { AmountSlider } from "../../components/AmountSlider.js";
import { useTronLinkFill } from "./useTronLinkFill.js";
import { METATARZ_NETWORK } from "../../config.js";
import { useLook } from "../../hooks/useLook.js";
import { METATARZ_INSTALL_URL, METATARZ_MAINNET } from "../send/metatarz.js";
import { useCantonRecipientFill } from "./useCantonRecipientFill.js";
import { CandidateDWalletPicker } from "./CandidateDWalletPicker.js";
import { FirstRunGuide } from "../../components/FirstRunGuide.js";
import { listLocalSwaps } from "../../lib/localActivity.js";
import { hasStealthClaim } from "../../lib/stealthClaimMarks.js";

export type { SwapPrefill } from "./useSwapPanel.js";
import type { SwapPrefill } from "./useSwapPanel.js";
import { useAmountFit } from "./useAmountFit.js";
import { RecipientMenu, selfRecipientLabel } from "./RecipientMenu.js";
import { AmountRevealToggle } from "./AmountRevealToggle.js";
import { type EmbedLock } from "@xochi/widget-lib";
import { ROUTE_LIST_UNAVAILABLE } from "./useSwapRoute.js";
import { ScanRecipient } from "../send/ScanRecipient.js";
import { AZTEC_ICON } from "../../assets/chains/index.js";
import { normalizeZkMoneyTag, overCap, ZKMONEY_ACCOUNT_URL, zkMoneyRefusal } from "./zkMoney.js";
import { CANTON_RECIPIENT_HINT, cantonDecline } from "./canton.js";
import { ResetHighFee } from "../../components/preferences/ResetHighFee.js";
import { trustOrderOf, type OrderQuote } from "../../credential/savings.js";
import {
  BalanceLine,
  FIELD_NOTE_TEXT,
  FieldNote,
  FlipIcon,
  UsdNote,
  SETTLEMENT_ICONS,
  SettlementSegments,
  WalletChip,
  type SettlementOption,
} from "./CandidateDSwap.js";

const BASE_USDC = findTokenBySymbol(8453, "USDC")?.address.toLowerCase();

export interface TrustRowGuideControls {
  openRequest: number;
  onProvenChange: (proven: boolean) => void;
}

interface SwapPanelProps {
  quotesSuspended?: boolean;
  enableHighFeeAcknowledgement?: boolean;
  hostCantonRecipient?: HostCantonRecipient | null;
  /** The first-party host connects Metatarz for the recipient (`connectCanton`). */
  connectHostCanton?: () => Promise<CantonConnectResult>;
  /** Values to seed the panel with when the user retries a past swap. */
  prefill?: SwapPrefill | null;
  sendRecipient?: ResolvedRecipient;
  /** Fired once when a stealth swap settles, so the receive panel can auto-scan. */
  onStealthSettled?: () => void;
  /** Show Activity; absent where the widget has no Activity tab. */
  onOpenActivity?: () => void;
  onStealthReceive?: () => void;
  /**
   * The stealth receipt's Claim payment, when the host widget handles it itself
   * (a frame without tabs opens the full widget). Absent, it closes the flow and
   * hands off through `onStealthSettled`.
   */
  onGoToClaims?: () => void;
  /** Whether the How it works disclosure shows (the frame's `howItWorks`). */
  howItWorks?: boolean;
  /** Hosted wallet UI delegates every connect prompt to the embedding page. */
  onConnectRequest?: () => void;
  /**
   * The Candidate D Trust row (staging only), shown right of the order type;
   * absent, the panel shows no order-type line.
   */
  trustRow?: (order: OrderQuote | null, guide: TrustRowGuideControls) => ReactNode;
  /** Derived by Trade's live local-activity hook; focused fixtures may supply it directly. */
  guideActivity?: { swapped: boolean; received: boolean };
  /**
   * Candidate D's "Transfer possible" (D5): open Send. The receive picker
   * offers it on the send token's own deployment. Absent, it is not offered.
   */
  onTransfer?: () => void;
}

export function SwapPanel({
  quotesSuspended = false,
  hostCantonRecipient = null,
  connectHostCanton,
  prefill,
  sendRecipient,
  onStealthSettled,
  onOpenActivity,
  onStealthReceive,
  onGoToClaims,
  howItWorks = true,
  onConnectRequest,
  trustRow,
  guideActivity,
  onTransfer,
  enableHighFeeAcknowledgement = false,
}: SwapPanelProps = {}) {
  // Candidate D draws its own parts (`CandidateDSwap.tsx`).
  const look = useLook();
  const {
    destinationSettling,
    publicSwitched,
    pendingStealthDefault,
    settlement,
    handleSettlementChange,
    submitWithStealthSetup,
    stealthSetupArmed,
    stealthSetupConfirmable,
    armStealthSetup,
    retryStealthQuote,
    stealthSetupLoading,
    stealthSetupBlocked,
    stealthSetupError,
    notice,
    stealthClickable,
    stealthFix,
    settlementFix,
    stealthChains,
    stealthRefusalReason,
    intent,
    fromToken,
    toToken,
    fromChainId,
    toChainId,
    amount,
    slider,
    sliding,
    quoteOutslid,
    handleAmountChange,
    fillBalance,
    currentBalance,
    pickerWallet,
    isConnected,
    address,
    openConnectModal,
    showWrapNudge,
    nativeEthDisplay,
    showWrap,
    setShowWrap,
    swapTurns,
    isCrossChain,
    outputAmount,
    payoutField,
    receiveEditable,
    handleReceiveChange,
    anchor,
    anchoredAmount,
    amountBigInt,
    isNonEvmDest,
    swapRecipient,
    swapRecipientIssue,
    recipientRetryFailed,
    recipientRetryPending,
    selectSwapRecipient,
    trustScore,
    recipientAddress,
    setRecipientAddress,
    setHostRecipient,
    recipientInvalid,
    recipientCheck,
    sentRecipient,
    cantonDestination,
    zkMoneyDestination,
    zkMoneyOffered,
    zkMoneyBlockedReason,
    handleZkMoneySelect,
    zkMoneyTag,
    zkMoneyInput,
    setZkMoneyInput,
    zkMoneyLookupPending,
    zkMoneyInputError,
    zkMoneyTagNotFound,
    zkMoneyLookupUnavailable,
    isNonEvmOrigin,
    refundAddress,
    setRefundAddress,
    refundError,
    refundInvalid,
    routeCheck,
    routeBlocked,
    thinDestination,
    canSwitchDestination,
    switchToPreferredDestination,
    recipientBalance,
    destinationBalance,
    orderOutOfBounds,
    orderBoundsNotice,
    excessiveSlippage,
    lossCopy,
    amountGuidance,
    handleIncreaseToMinimum,
    amountCapGuidance,
    handleReduceToMaximum,
    liquidityGuidance,
    handleUseLiquidityHint,
    stealthUnavailable,
    insufficientBalance,
    originTokens,
    cta,
    quoteStale,
    needsChainSwitch,
    handleMarketSubmit,
    handleConfirmSwap,
    handleCancelSign,
    handleCloseFlow,
    handleStartOver,
    retryQuote,
    resumedDeposit,
    handleSwapTokens,
    flipBlockedReason,
    handleFromChainChange,
    handleToChainChange,
    handleFromTokenChange,
    handleToTokenChange,
    showExplainer,
    setShowExplainer,
    flowOpen,
    flowReopenable,
    flowDestination,
    flowStealthPayee,
    stealthRecipient,
    clearStealthRecipient,
    executionStartTime,
    fillStartedAt,
    expectedFillSeconds,
    policy,
    sourceChainIds,
    destinationChainIds,
    destinationPickerMode,
    stealthDestinationGuidance,
    stealthHintChainIds,
    originTokensByChain,
    destinationTokensByChain,
    classifyOriginToken,
    classifyDestinationToken,
    originChainBlockedReason,
    destinationChainBlockedReason,
  } = useSwapPanel(
    prefill,
    onStealthSettled,
    sendRecipient,
    hostCantonRecipient,
    look === "candidate-d",
    enableHighFeeAcknowledgement,
    quotesSuspended,
  );
  const highFeeReview = intent.highFeeReview;
  const [dismissedHighFeeReview, setDismissedHighFeeReview] = useState<typeof highFeeReview>();
  const reviewedTerms =
    highFeeReview && highFeeReview !== dismissedHighFeeReview
      ? highFeeTerms(highFeeReview.quote, fromToken, toToken)
      : null;
  const { connector } = useAccount();
  // Candidate D: each side's value in USD, from live prints only (never
  // a fallback price stated as a value).
  const { livePrices } = usePrices();
  const usdOf = (value: string, symbol: string): number | null => {
    const number = Number(value.replaceAll(",", ""));
    return value === "" || !Number.isFinite(number) || number <= 0
      ? null
      : estimateUsdFrom(
          Object.fromEntries(Object.entries(livePrices).map(([key, live]) => [key, live.price])),
          number,
          symbol,
        );
  };
  const addRobinhood =
    connector?.id === HOST_WALLET_ID &&
    "addRobinhoodNetwork" in connector &&
    typeof connector.addRobinhoodNetwork === "function"
      ? connector.addRobinhoodNetwork
      : undefined;
  const [addingRobinhood, setAddingRobinhood] = useState(false);
  const [waitingForRobinhood, setWaitingForRobinhood] = useState(false);
  const [robinhoodAddAcknowledged, setRobinhoodAddAcknowledged] = useState(false);
  const [robinhoodNotice, setRobinhoodNotice] = useState("");
  const addingRobinhoodRef = useRef(false);
  const recheckRobinhood =
    connector?.id === HOST_WALLET_ID &&
    "recheckRobinhoodNetwork" in connector &&
    typeof connector.recheckRobinhoodNetwork === "function"
      ? connector.recheckRobinhoodNetwork
      : undefined;

  useEffect(() => {
    if (!addingRobinhood) return;
    const onReturn = () => {
      if (document.visibilityState === "visible") setWaitingForRobinhood(true);
    };
    const timer = setTimeout(onReturn, 3_000);
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("pageshow", onReturn);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("pageshow", onReturn);
    };
  }, [addingRobinhood]);

  async function handleAddRobinhood() {
    if (!addRobinhood || addingRobinhoodRef.current) return;
    addingRobinhoodRef.current = true;
    setAddingRobinhood(true);
    setRobinhoodNotice("Approve the network in MetaMask, then return here.");
    try {
      await addRobinhood(() => setRobinhoodAddAcknowledged(true));
      setRobinhoodNotice("");
    } catch (error) {
      if (error instanceof HostWalletDisconnectedError) {
        setRobinhoodNotice("");
      } else if (error instanceof WalletChainUnchangedError) {
        setRobinhoodNotice("Robinhood added. Select it in MetaMask.");
      } else if (error instanceof UserRejectedRequestError) {
        setRobinhoodNotice("Declined. Try adding Robinhood again.");
      } else {
        setRobinhoodNotice("Could not add Robinhood. Try again.");
      }
    } finally {
      addingRobinhoodRef.current = false;
      setAddingRobinhood(false);
      setWaitingForRobinhood(false);
      setRobinhoodAddAcknowledged(false);
    }
  }
  const [recipientSheetOpen, setRecipientSheetOpen] = useState(false);
  useEffect(() => {
    if (recipientRetryFailed) setRecipientSheetOpen(true);
  }, [recipientRetryFailed]);
  const recipientTrigger = useRef<HTMLButtonElement>(null);
  const { features } = useCapabilities();
  const toLabel = swapRecipient
    ? (swapRecipient.name ?? recipientLabel(swapRecipient.input))
    : undefined;
  const candidateD = look === "candidate-d";
  const phone = useMediaQuery("(max-width: 400px)", false);
  const [firstStealthSwap, setFirstStealthSwap] = useState(false);
  const [guideProven, setGuideProven] = useState(false);
  const [trustOpenRequest, setTrustOpenRequest] = useState(0);
  useEffect(() => setGuideProven(false), [address]);
  const guideSwaps = guideActivity === undefined ? listLocalSwaps(address) : null;
  const guideSwapped = guideActivity?.swapped ?? (guideSwaps?.length ?? 0) > 0;
  const guideReceived =
    guideActivity?.received ??
    (guideSwaps?.some(
      (swap) =>
        swap.status === "completed" &&
        (swap.data.settlementType === undefined || swap.data.settlementType === "public"),
    ) === true ||
      (address !== undefined && hasStealthClaim(address)));
  const zkMoneyFieldId = useId();
  const quoteErrorCategory =
    (zkMoneyDestination && overCap(intent.quote) && "amount_above_cap") ||
    intent.quote?.errorCategory ||
    (typeof intent.error === "object" ? intent.error?.errorCategory : undefined);
  // The field above holds the whole tag; a long one is shortened in the answer.
  const shortTag =
    zkMoneyTag.length > 16 ? `${zkMoneyTag.slice(0, 10)}…${zkMoneyTag.slice(-4)}` : zkMoneyTag;
  // The venue's own answer about the tag stands where the lookup's does: under the
  // tag. Transfer has no tag field here, so there it is a message like any other.
  const venueTagError =
    candidateD &&
    zkMoneyDestination &&
    !sendRecipient &&
    (quoteErrorCategory === "tag_unresolved" ||
      quoteErrorCategory === "tag_resolution_unavailable") &&
    Boolean(intent.error) &&
    !QUOTE_BUSY_STATES.includes(intent.status)
      ? (zkMoneyRefusal(quoteErrorCategory, shortTag)?.replace(/ Try again\.$/, "") ?? null)
      : null;
  const failureInfo =
    candidateD && intent.error
      ? getErrorInfo(intent.error, originTokens, quoteErrorCategory, true)
      : null;
  const quoteWait = useCountdown(failureInfo?.retryAfter) ?? 0;
  // Classic's stands by the answer. Candidate D's is the main button; where that has
  // another job, this one.
  const lookupRetries =
    venueTagError !== null
      ? quoteErrorCategory === "tag_resolution_unavailable" && !(isConnected && cta.quoteFailed)
      : zkMoneyLookupUnavailable && !zkMoneyLookupPending && !(candidateD && isConnected);
  const lookupRetry = lookupRetries && (
    <button
      type="button"
      className={candidateD ? "zkmoney-recipient__retry" : "btn btn--ghost btn--sm"}
      onClick={() => (venueTagError !== null ? retryQuote() : setZkMoneyInput(zkMoneyInput))}
    >
      Retry lookup
    </button>
  );
  // zk.money's own sign-up, for whoever has no tag: the field is empty, or its tag was not found.
  const zkMoneySignUp = (
    <a href={ZKMONEY_ACCOUNT_URL} target="_blank" rel="noopener noreferrer">
      Create account <span aria-hidden="true">↗</span>
      <span className="sr-only"> (opens in new tab)</span>
    </a>
  );
  const offersSignUp =
    zkMoneyInput.trim() === "" ||
    zkMoneyTagNotFound ||
    (venueTagError !== null && quoteErrorCategory === "tag_unresolved");
  const zkMoneyRecipientField = zkMoneyDestination && !sendRecipient && (
    <div className={`zkmoney-recipient${candidateD ? " zkmoney-recipient--folds" : ""}`}>
      {/* The destination first, then its recipient; the token below follows
          from it, so no network is named (item 545). */}
      <p className="zkmoney-destination">
        <img src={AZTEC_ICON} alt="" className="zkmoney-destination__mark" />
        <span>zk.money</span>
        {/* zk.money's own sign-up, beside its name: the recipient's account. */}
        {!candidateD && zkMoneySignUp}
      </p>
      {/* The placeholder is the field's whole hint; the name stays for
          assistive tech (item 545). */}
      <label className="sr-only" htmlFor={zkMoneyFieldId}>
        zk.money @tag or link
      </label>
      <div className="zkmoney-recipient__row">
        <input
          id={zkMoneyFieldId}
          className="recipient-field__input"
          value={zkMoneyInput}
          placeholder="zk.money tag"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={Boolean(zkMoneyInputError) && !zkMoneyLookupUnavailable}
          aria-describedby={`${zkMoneyFieldId}-status`}
          readOnly={flowOpen || flowReopenable}
          onChange={(event) => setZkMoneyInput(event.target.value)}
        />
        {candidateD && !flowOpen && !flowReopenable && <ScanRecipient onScan={setZkMoneyInput} />}
      </div>
      <div className="zkmoney-recipient__under">
        <div id={`${zkMoneyFieldId}-status`} className="settlement-caption" role="status">
          {zkMoneyLookupPending
            ? "Looking up tag…"
            : (zkMoneyInputError ?? venueTagError) && (
                <span className="zkmoney-recipient__error">
                  {zkMoneyInputError ?? venueTagError}
                </span>
              )}
          {!candidateD && lookupRetry}
        </div>
        {candidateD && lookupRetry}
        {candidateD && offersSignUp && zkMoneySignUp}
      </div>
    </div>
  );
  const stealthChainNames = joinChainNames(
    stealthChains.map((chainId) => EXTENDED_CHAIN_NAMES[chainId]),
  );
  const liveStealthChainNames = joinChainNames(
    (stealthDestinationGuidance?.chainIds ?? []).map((chainId) => EXTENDED_CHAIN_NAMES[chainId]),
  );
  const stealthDestinationIssue =
    stealthDestinationGuidance !== null &&
    (stealthDestinationGuidance.status !== "live" ||
      !stealthDestinationGuidance.selectedPairSupported);
  const stealthHintChainNames = joinChainNames(
    stealthHintChainIds.map((chainId) => EXTENDED_CHAIN_NAMES[chainId]),
  );
  const [walletPickerOpen, setWalletPickerOpen] = useState(false);
  const connectWallet =
    onConnectRequest ??
    (look === "candidate-d" ? () => setWalletPickerOpen(true) : openConnectModal);
  // The swap action itself, on an order that lacks only this wallet's Stealth
  // keys: a first click arms the setup, a separate confirm click derives them
  // and continues into the review.
  const retryEditedAmount = retryStealthQuote && settlementFix === null ? retryStealthQuote : null;
  const setupOffered =
    !sendRecipient &&
    !swapRecipientIssue &&
    (settlementFix === "setup" || !!retryEditedAmount) &&
    !stealthSetupBlocked &&
    !needsChainSwitch &&
    !flowReopenable &&
    !routeBlocked &&
    !flowOpen &&
    (retryEditedAmount ? anchoredAmount : amountBigInt) > 0n &&
    !insufficientBalance &&
    !orderOutOfBounds &&
    !excessiveSlippage &&
    !recipientInvalid &&
    !refundInvalid;
  // Held under a drag: its warning is a line of the form.
  const setupAction = useHeld(setupOffered, sliding);
  // The set-up click asks for the Stealth key signature only where the wallet
  // may derive it: a third-party host's relayed wallet is refused before any
  // prompt, so it keeps the plain caption.
  const { keyStatus } = useStealth();
  const signsStealthKey = setupAction && !retryEditedAmount && !refusesStealth(connector);
  const destinationFixExplained =
    stealthDestinationGuidance !== null &&
    (stealthFix === "destination" ||
      stealthFix === "route_loading" ||
      stealthFix === "route_unavailable");
  const stealthFixLine =
    destinationFixExplained ||
    stealthFix === "wallet" ||
    stealthFix === "setup" ||
    stealthFix === null
      ? null
      : stealthFix === "destination"
        ? `Choose ${stealthChainNames}`
        : SETTLEMENT_FIX_LINE[stealthFix];
  // A host-wallet frame without tabs claims in the Xochi app: no Claim payment.
  const claimInXochiApp = useClaimInXochiApp();
  const locked = (field: EmbedLock): boolean => !!sendRecipient || policy.locks.includes(field);
  const sendMode = sendRecipient?.shieldedAlias ? "Shielded" : "Stealth";
  const sendQuoteMatches =
    !sendRecipient ||
    (fromChainId === prefill?.fromChainId &&
      toChainId === prefill?.toChainId &&
      fromToken.address === prefill?.fromToken &&
      toToken.address === prefill?.toToken &&
      amountBigInt.toString() === prefill?.fromAmount &&
      (sendMode === "Shielded"
        ? zkMoneyDestination &&
          zkMoneyTag === normalizeZkMoneyTag(sendRecipient.shieldedAlias ?? "")
        : settlement === "stealth" &&
          !!stealthRecipient &&
          stealthRecipient.encoded === prefill?.stealthRecipient?.encoded));
  const fromLabel = tokenLabel(fromToken.symbol);
  const toTokenLabel = tokenLabel(toToken.symbol);
  const payFit = useAmountFit(amount);
  // Keyed by the token: a drag ends with the token it was for.
  const paySlider = isConnected && !locked("amount") && (
    <AmountSlider
      key={`${fromChainId}:${fromToken.address}`}
      low={0n}
      high={slider.high}
      text={amount}
      amount={slider.amount}
      // The field's own text for its own amount, typed digits included.
      format={(value) => (value === slider.amount ? amount : slider.textOf(value))}
      symbol={fromToken.symbol}
      onAmount={slider.onAmount}
      onCancel={slider.onCancel}
      onDrag={slider.onDrag}
    />
  );
  // Max from the picker's "Your tokens": the pick commits first (and clears the
  // amount), then the form's own Max fills it against the new token's balance.
  const [pickerMaxTick, setPickerMaxTick] = useState(0);
  const pickerMaxToken = useRef<Token | null>(null);
  useEffect(() => {
    const picked = pickerMaxToken.current;
    pickerMaxToken.current = null;
    // Runs once per Max pick (keyed on the tick). A pick the route refused
    // leaves another token in place: fill nothing.
    if (picked?.chainId === fromToken.chainId && picked.address === fromToken.address) {
      fillBalance();
    }
  }, [pickerMaxTick]);
  const handlePickerMax = (token: Token): void => {
    pickerMaxToken.current = token;
    setPickerMaxTick((tick) => tick + 1);
  };
  // The host-set amount (`lock=amount`) is a value, not a field, measured the
  // same way so a long figure still shrinks, truncates and reveals.
  const lockedPayFit = useAmountFit<HTMLOutputElement>(amount);
  const sendFit = locked("amount") ? lockedPayFit : payFit;
  // The payout field caps its decimals by magnitude (payoutFieldDecimals), so
  // it fits without truncating; the quote headline carries it to the cent.
  const highFeeCardOpen =
    !!reviewedTerms &&
    sendQuoteMatches &&
    !routeBlocked &&
    !orderOutOfBounds &&
    !excessiveSlippage &&
    !flowOpen &&
    !stealthUnavailable;
  // A declined quote has no payout; an open high-fee review states the reviewed one.
  const reviewedPayout = highFeeCardOpen && anchor !== "receive" ? reviewedTerms : null;
  const shownPayout = reviewedPayout ? reviewedPayout.receiveField : payoutField;
  const shownOutput = reviewedPayout ? reviewedPayout.receive : `${outputAmount} ${toTokenLabel}`;
  // Shielded shows only the payout of the quote in hand. A quote that omits it
  // reads "—" (unknown, not zero); with no quote the field is empty and reads
  // the same "0" placeholder as Public and Stealth.
  const shieldedQuoteInHand = (!quoteStale || quoteOutslid) && sendQuoteMatches;
  const receiveValue = zkMoneyDestination
    ? shieldedQuoteInHand && shownPayout
      ? shownPayout
      : shieldedQuoteInHand && intent.quote && !(candidateD && intent.error)
        ? "—"
        : ""
    : shownPayout;
  const receiveFit = useAmountFit(receiveValue);

  // Keyed on whichever field the user typed in: on a receive anchor the pay
  // field stays empty until a quote fills it, and a guest gets none for Stealth.
  const guestStealth =
    !isConnected && !zkMoneyDestination && settlement === "stealth" && anchoredAmount > 0n;
  // The receive field takes a typed amount only where the route serves an
  // exact-output quote (item 404); everywhere else it stays the read-only payout,
  // where a tap on a truncated figure reveals it.
  const receiveTyping = receiveEditable && !flowOpen && !flowReopenable;
  const receiveInputProps = receiveTyping
    ? {
        onChange: (e: ChangeEvent<HTMLInputElement>) => handleReceiveChange(e.target.value),
        inputMode: "decimal" as const,
        autoComplete: "off",
      }
    : {
        readOnly: true,
        tabIndex: -1,
        onClick: receiveFit.truncated || receiveFit.expanded ? receiveFit.toggle : undefined,
      };
  // Disconnected, there is no balance to state, so the row shows nothing rather
  // than a "--" placeholder. Connected with an unknown balance (non-EVM origin,
  // read pending or failed) it shows "--", never a 0 that reads as an empty
  // wallet.
  const originBalanceLabel =
    currentBalance !== null
      ? `${formatBalance(currentBalance, fromToken.decimals)} ${fromLabel}`
      : `-- ${fromLabel}`;

  // One per field: the recipient and the refund address are filled independently
  // and each needs its own note. TronLink is an address picker here, never a
  // signer -- see src/lib/tronlink.ts for why that is true in both directions.
  const recipientFill = useTronLinkFill();
  const refundFill = useTronLinkFill();
  const cantonFillLocked = flowOpen || flowReopenable;
  const hostCantonRoute =
    METATARZ_NETWORK === METATARZ_MAINNET &&
    !sendRecipient &&
    !prefill &&
    settlement === "public" &&
    !routeBlocked &&
    fromChainId === 8453 &&
    fromToken.symbol === "USDC" &&
    fromToken.address.toLowerCase() === BASE_USDC &&
    cantonDestination &&
    toToken.address === CANTON_COIN_MAINNET;
  const offeredCantonParty =
    hostCantonRoute &&
    isCantonPartyId(hostCantonRecipient?.party) &&
    hostCantonRecipient.party.length <= 255
      ? hostCantonRecipient
      : null;
  const cantonFill = useCantonRecipientFill(
    toChainId,
    JSON.stringify([fromChainId, fromToken.address, toToken.address, address, prefill?.nonce]),
    cantonFillLocked || offeredCantonParty !== null,
    hostCantonRoute ? connectHostCanton : undefined,
  );
  useEffect(() => {
    if (!cantonFillLocked) setHostRecipient(offeredCantonParty);
  }, [cantonFillLocked, offeredCantonParty, setHostRecipient]);

  // When a quote is on screen the receipt is the tall element. On wide viewports
  // it moves into a second column beside the form (CSS gates the grid on width),
  // so the card reads wide-and-short instead of a single narrow, tall stack.
  //
  // Read off the machine's Receipt (`intent.receipt`), whose quote slot is
  // `ready` exactly while a quote belongs on screen: it STAYS MOUNTED while a
  // replacement is fetched over a solvable quote (`refreshing`, the stale
  // figures dim and the wrapper reports busy), because unmounting it collapsed
  // the card to one column and re-expanded it on every edit (Phase 3). After a
  // decline it is not `ready`, so re-quoting from the guidance CTA never
  // flashes a receipt built from the declined quote's empty figures.
  const { receipt } = intent;
  const showReceipt = receipt.quote.kind === "ready";
  // Candidate D says a fired loss check in the quote's own card, where that is up. With a
  // wallet connected the reason stands alone: the button may be `Max`, which lowers the amount.
  const lossInQuote =
    candidateD &&
    !routeBlocked &&
    !orderOutOfBounds &&
    excessiveSlippage &&
    sendQuoteMatches &&
    Boolean(intent.quote) &&
    showReceipt;
  const lossShown = candidateD && isConnected ? { ...lossCopy, line: lossCopy.reason } : lossCopy;
  const receiptRefreshing =
    receipt.quote.kind === "ready" && (receipt.quote.refreshing || quoteOutslid);
  // The Trust row's view of the order on screen: the server's fee breakdown,
  // for the rate a proof would bring.
  // None while the quote is being replaced or is not the form's (`savings.ts`).
  const trustOrder: OrderQuote | null =
    trustRow === undefined
      ? null
      : trustOrderOf({
          quote: intent.quote,
          ready: showReceipt,
          refreshing: receiptRefreshing,
          matches: sendQuoteMatches,
          chainId: fromChainId,
          trustScore,
        });
  // A refused Canton quote, worded as what to do about it (nothing locked).
  const cantonRefusal =
    cantonDestination && intent.error ? cantonDecline(quoteErrorCategory) : null;

  const explainerId = useId();
  const settlementCaptionId = useId();
  const shieldedBlockedId = useId();
  const selectedMode = zkMoneyDestination ? "shielded" : settlement;
  const selectedModeFix = selectedMode === "stealth" && !swapRecipientIssue ? stealthFixLine : null;
  // A failed key derivation (rejected or refused signature), while it still blocks.
  // It answers the last try: arming the next one brings the warning back in its place.
  const stealthSetupFailure =
    !sendRecipient &&
    settlement === "stealth" &&
    stealthFix === "setup" &&
    !(candidateD && signsStealthKey && stealthSetupArmed)
      ? stealthSetupError
      : null;

  // After a failed set-up its answer stands alone; the next press arms again and warns first.
  const warnsStealthKey = signsStealthKey && !(candidateD && stealthSetupFailure);
  const quoteErrorShown =
    sendQuoteMatches &&
    !routeBlocked &&
    !orderOutOfBounds &&
    !excessiveSlippage &&
    !flowOpen &&
    !QUOTE_BUSY_STATES.includes(intent.status) &&
    !stealthUnavailable &&
    !amountGuidance &&
    !reviewedTerms &&
    !cantonRefusal &&
    venueTagError === null &&
    intent.error !== null;

  // Candidate D has one place to retry, whatever failed: the main button. Where that
  // has another job ("Max", "Connect wallet", "View order progress"), a small one
  // stands beside the message.
  const retriesRoutes =
    candidateD &&
    routeCheck.status === "unknown" &&
    isConnected &&
    !intent.isLoading &&
    !flowReopenable;
  const quoteFailure =
    isConnected && cta.quoteFailed && (quoteErrorShown || venueTagError !== null)
      ? failureInfo
      : null;
  const quoteRetryLabel =
    quoteFailure === null ||
    intent.receipt.phase === "may-have-moved" ||
    (quoteErrorCategory === "no_liquidity" && liquidityGuidance?.hintUsd !== undefined)
      ? null
      : intent.notExecuted
        ? "New quote"
        : quoteFailure.canRetry
          ? (quoteFailure.retryLabel ?? "Retry")
          : null;
  const retriesLookup =
    candidateD &&
    isConnected &&
    !flowReopenable &&
    zkMoneyDestination &&
    zkMoneyLookupUnavailable &&
    !zkMoneyLookupPending &&
    // Under the minimum, the amount comes first ("Adjust amount").
    (!orderOutOfBounds || sliding);
  // A refused amount with a minimum. Candidate D raises to it on the main button, whose
  // only other word there is "Quote failed" (on the wrong network too); under "Connect
  // wallet" it stays in the box. A known balance under the minimum cannot reach it: not
  // offered, or the button would go from the minimum to "Max" and back.
  const amountRefused =
    !routeBlocked &&
    !orderOutOfBounds &&
    !excessiveSlippage &&
    !flowOpen &&
    !stealthUnavailable &&
    !!intent.error &&
    !reviewedTerms &&
    amountGuidance !== null;
  const increaseLabel =
    amountRefused &&
    !locked("amount") &&
    amountGuidance.prefillAmount !== null &&
    amountGuidance.increaseUsd !== null &&
    !(
      currentBalance !== null &&
      parseUnits(amountGuidance.prefillAmount, fromToken.decimals) > currentBalance
    )
      ? `Increase to at least $${amountGuidance.increaseUsd}`
      : null;
  const increasesOnMain = candidateD && increaseLabel !== null && !!cta.quoteFailed;
  const mainRetry =
    increasesOnMain && increaseLabel !== null
      ? { run: handleIncreaseToMinimum, label: increaseLabel, busy: false }
      : retriesRoutes && routeCheck.status === "unknown"
        ? {
            run: routeCheck.retry,
            label: routeCheck.retrying ? "Retrying..." : "Retry route data",
            busy: routeCheck.retrying,
          }
        : retriesLookup
          ? { run: () => setZkMoneyInput(zkMoneyInput), label: "Retry lookup", busy: false }
          : quoteRetryLabel !== null
            ? {
                run: retryQuote,
                label: quoteWait > 0 ? `Retry in ${quoteWait}s` : quoteRetryLabel,
                busy: quoteWait > 0 || sliding,
              }
            : null;
  // A pressed retry stays focused while it is off: `aria-disabled`, not `disabled`,
  // which would drop a keyboard user to the top of the page.
  const [retryPressed, setRetryPressed] = useState(false);
  const submitOff = mainRetry
    ? mainRetry.busy
    : (sliding && !flowReopenable) ||
      (addingRobinhood && needsChainSwitch && fromChainId === robinhood.id) ||
      (!!sendRecipient &&
        isConnected &&
        !flowReopenable &&
        (!sendQuoteMatches || cta.action === "useMax")) ||
      (setupAction && stealthSetupLoading) ||
      (isConnected &&
        // A pending network switch keeps the button live (it triggers the
        // switch); every other guard still disables it. So does an
        // in-flight order with the modal closed: the click reopens the
        // progress view (Phase 5), and the guards below are about
        // submitting a NEW order.
        !setupAction &&
        !needsChainSwitch &&
        !flowReopenable &&
        // "Max" is an action, not a blocked submit.
        cta.action !== "useMax" &&
        (intent.isLoading ||
          // A dead "Insufficient balance" / "Balance not loaded" CTA.
          insufficientBalance ||
          // The held quote is for a previous amount; the re-quote decides.
          (quoteStale && intent.canSign && !intent.canAllocateDepositRoute) ||
          routeBlocked ||
          orderOutOfBounds ||
          settlementFix !== null ||
          recipientInvalid ||
          // A refund address is optional, but a WRONG one must not be
          // submitted: it only gets used when the swap already failed, so
          // a bad value would surface as a lost refund, not a failed swap.
          refundInvalid ||
          excessiveSlippage ||
          (!intent.canSign && !intent.canAllocateDepositRoute && amountBigInt > 0n)));

  // Candidate D (`CandidateDSwap.tsx`): read only in that look.
  const settlementOptions = [
    {
      id: "public" as const,
      label: "Public",
      hint: "Visible",
      description: "recipient and amount visible",
      icon: SETTLEMENT_ICONS.public(),
      switched: publicSwitched,
      disabled: false,
    },
    {
      id: "stealth" as const,
      label: "Stealth",
      hint: "Recipient",
      description: "recipient hidden onchain, amount visible",
      icon: SETTLEMENT_ICONS.stealth(),
      // Only the feature gate or zk.money navigation disables it (as classic).
      disabled: !stealthClickable,
      describedBy: stealthHintChainNames ? "stealth-destinations" : undefined,
      title:
        stealthFix === "route" && stealthRefusalReason
          ? truncateServedReason(stealthRefusalReason)
          : stealthFix === "route_unavailable"
            ? "Stealth route data could not be loaded"
            : stealthFix === "route_loading"
              ? "Loading Stealth routes"
              : undefined,
    },
    {
      id: "shielded" as const,
      label: "Shielded",
      hint: "Balance",
      description: "paid into zk.money, balance and transactions shielded",
      icon: SETTLEMENT_ICONS.shielded(),
      disabled: !zkMoneyOffered,
      describedBy: !zkMoneyOffered ? shieldedBlockedId : undefined,
    },
  ];
  const chooseSettlement = (option: SettlementOption): void => {
    if (option === "shielded") handleZkMoneySelect();
    else handleSettlementChange(option);
  };
  // The over-the-maximum retry (classic's CTA, Candidate D's Max in the message): one
  // predicate, so the two looks offer it in exactly the same states.
  const maxRetryOffered =
    sendQuoteMatches &&
    !routeBlocked &&
    !orderOutOfBounds &&
    !excessiveSlippage &&
    !flowOpen &&
    !QUOTE_BUSY_STATES.includes(intent.status) &&
    !locked("amount") &&
    !!intent.error &&
    amountCapGuidance !== null;
  // The inline notes. Outside limits: under the route's minimum before a
  // quote, or over the most it fills after a decline. Exceeds balance: only
  // against a balance that has loaded (an unread one is not a shortfall).
  const outsideLimits = !routeBlocked && (orderOutOfBounds || maxRetryOffered);
  const limitsDetail = orderOutOfBounds
    ? orderBoundsNotice
    : amountCapGuidance
      ? `This route fills up to ${amountCapGuidance.displayAmount} ${fromLabel}.`
      : null;
  const exceedsBalance = insufficientBalance && currentBalance !== null;
  const fromNote = outsideLimits ? "limits" : exceedsBalance ? "balance" : null;
  const refreshIn = quoteRefreshSeconds(intent.quoteExpiresIn, QUOTE_REFRESH_BUFFER_MS / 1000);
  // The ring's full length: the most seconds this quote has shown.
  const [timerStart, setTimerStart] = useState<{ quote: unknown; total: number }>({
    quote: null,
    total: 0,
  });
  useEffect(() => {
    if (!candidateD || refreshIn === null) return;
    setTimerStart((previous) =>
      previous.quote === intent.quote && previous.total >= refreshIn
        ? previous
        : {
            quote: intent.quote,
            total: Math.max(previous.quote === intent.quote ? previous.total : 0, refreshIn),
          },
    );
  }, [candidateD, intent.quote, refreshIn]);
  const timerTotal = Math.max(
    timerStart.quote === intent.quote ? timerStart.total : 0,
    refreshIn ?? 0,
  );
  const showTimer =
    candidateD &&
    showReceipt &&
    (!receiptRefreshing || quoteOutslid) &&
    sendQuoteMatches &&
    refreshIn !== null;
  // To's balance, in the same slot and type as From's. Connected, it reads "--"
  // when there is no figure (a non-EVM destination paying a typed address, or a
  // read that failed), so an unknown balance never reads as a zero one. A tag is
  // credited on zk.money, not in the connected wallet.
  const receiveHolds =
    destinationBalance === null
      ? null
      : `${formatBalance(destinationBalance, toToken.decimals)} ${toTokenLabel}`;
  const receiveBalance = !sendRecipient &&
    (!swapRecipient || isNonEvmDest) &&
    isConnected &&
    !zkMoneyDestination &&
    !cantonDestination && {
      text: receiveHolds ?? `-- ${toTokenLabel}`,
      label: receiveHolds
        ? `Wallet holds ${receiveHolds} on ${EXTENDED_CHAIN_NAMES[toChainId]}`
        : `${toTokenLabel} balance on ${EXTENDED_CHAIN_NAMES[toChainId]} is unavailable`,
    };
  // A phone folds the To card's last row into the rows above it (phone.css),
  // where that row holds no sentence, and the amount one line.
  const landsInClaim = intent.status === "completed" && flowDestination.type === "stealth";
  const toCard = useCardFold(
    toFold,
    destinationBalance,
    toToken,
    toLabel,
    selectedMode,
    isConnected,
    receiveValue,
    livePrices,
    showTimer,
    receiveFit.truncated,
  );
  const toFolds = !sendRecipient && !landsInClaim && !receiveFit.expanded;
  const fromCard = useCardFold(
    fromFold,
    currentBalance,
    fromToken,
    isConnected,
    fromNote,
    amount,
    livePrices,
  );
  // What the existing live region says about the notes (the timer is a
  // role="timer" and never announced per tick). Candidate D has no other word
  // of the minimum; classic, which never reads this, has its status below.
  const noteAnnouncement = [
    fromNote === "limits"
      ? `${orderOutOfBounds ? "Amount out of range" : FIELD_NOTE_TEXT.limits}. ${limitsDetail ?? ""}`.trim()
      : null,
    fromNote === "balance" ? `${FIELD_NOTE_TEXT.balance}.` : null,
  ]
    .filter((line) => line !== null)
    .join(" ");

  const classicSend = !!sendRecipient && !candidateD;
  const tagRefusal =
    quoteErrorShown && zkMoneyDestination && zkMoneyRefusal(quoteErrorCategory, zkMoneyTag);
  const classicTagLookup =
    !candidateD &&
    !sendRecipient &&
    zkMoneyDestination &&
    quoteErrorCategory === "tag_resolution_unavailable";
  // An unrelated failure must leave the payee and address in view.
  const namesFailedTag =
    classicSend &&
    sendRecipient.shieldedAlias &&
    tagRefusal &&
    tagRefusal.includes("@" + sendRecipient.shieldedAlias);
  const report =
    !flowOpen &&
    (!highFeeCardOpen &&
    sendQuoteMatches &&
    !routeBlocked &&
    !orderOutOfBounds &&
    !excessiveSlippage &&
    !QUOTE_BUSY_STATES.includes(intent.status) &&
    (intent.error || intent.quoteSupportCode) ? (
      <BugReport
        key={intent.quoteSupportCode ?? "quote_failed"}
        screen="quote_failed"
        code={intent.quoteSupportCode}
      />
    ) : (
      <BugReport key={sendRecipient ? "send" : "swap"} screen={sendRecipient ? "send" : "swap"} />
    ));

  return (
    <div
      data-hide-payout={
        classicSend && quoteErrorShown && (namesFailedTag || sendMode === "Stealth")
          ? ""
          : undefined
      }
      data-stacked={
        classicSend &&
        (amount.length > 8 ||
          receiveValue.length > 8 ||
          fromLabel.length > 8 ||
          toTokenLabel.length > 8)
          ? ""
          : undefined
      }
      className={`trade-card ${sendRecipient && !onConnectRequest ? "trade-card--own-wallet" : ""}`.trim()}
    >
      {classicSend && report}
      <div
        className={`trade-card__body ${showReceipt && !candidateD && !sendRecipient ? "trade-card__body--split" : ""}`}
      >
        <div className="trade-card__form">
          {sendRecipient ? (
            <section
              className="stealth-payee-note"
              data-shielded={sendMode === "Shielded" ? "" : undefined}
              aria-label={`${sendMode} recipient`}
            >
              {!namesFailedTag && (
                <RecipientChip
                  review={classicSend}
                  recipient={payeeShown(sendRecipient, sendMode)}
                />
              )}
              {candidateD ? (
                // One line: the mode and the route, what the mode hides behind its (i).
                <p className="stealth-payee-note__line">
                  <strong>
                    {modeIcon(sendMode)} {sendMode}
                  </strong>
                  {sendQuoteMatches &&
                    ` · ${EXTENDED_CHAIN_NAMES[fromChainId]} to ${EXTENDED_CHAIN_NAMES[toChainId]}`}{" "}
                  <InfoTip label={`About ${sendMode}`} className="cd-info--inline">
                    <p>{sendMode === "Stealth" ? STEALTH_PRIVACY_LIMITS : SHIELDED_DESCRIPTION}</p>
                    {sendMode === "Shielded" && <p>{SHIELDED_DEPOSIT_NOTE}</p>}
                  </InfoTip>
                </p>
              ) : (
                <>
                  <strong>
                    {modeIcon(sendMode)} {sendMode}
                  </strong>
                  {sendQuoteMatches && (
                    <p className="send-route">
                      · {EXTENDED_CHAIN_NAMES[fromChainId]} to {EXTENDED_CHAIN_NAMES[toChainId]}
                    </p>
                  )}
                  <p>{sendMode === "Stealth" ? STEALTH_PRIVACY_LIMITS : SHIELDED_DESCRIPTION}</p>
                  {sendMode === "Shielded" && <p>{SHIELDED_DEPOSIT_NOTE}</p>}
                </>
              )}
            </section>
          ) : (
            <div className="trade-settlement">
              <div className="trade-header">
                {candidateD ? (
                  <SettlementSegments
                    options={settlementOptions}
                    selected={selectedMode}
                    onChoose={chooseSettlement}
                    describedBy={settlementCaptionId}
                  />
                ) : (
                  <div
                    className="order-type-toggle order-type-toggle--privacy"
                    role="group"
                    aria-label="Settlement privacy"
                    aria-describedby={settlementCaptionId}
                  >
                    <button
                      type="button"
                      className={`type-btn type-btn--privacy ${!zkMoneyDestination && settlement === "public" ? "active" : ""}`}
                      onClick={() => handleSettlementChange("public")}
                      aria-pressed={!zkMoneyDestination && settlement === "public"}
                    >
                      <span className="type-btn__head">
                        {SETTLEMENT_ICONS.public()}
                        Public
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`type-btn type-btn--privacy ${!zkMoneyDestination && settlement === "stealth" ? "active" : ""}`}
                      onClick={() => handleSettlementChange("stealth")}
                      aria-pressed={!zkMoneyDestination && settlement === "stealth"}
                      /* Selecting Stealth opens live destination browsing, even before
                route data, wallet connection or key setup. Only the feature
                gate or zk.money navigation disables this control; quote and
                execution authorization remain separately guarded. */
                      disabled={!stealthClickable}
                      aria-describedby={stealthHintChainNames ? "stealth-destinations" : undefined}
                      title={
                        stealthFix === "route" && stealthRefusalReason
                          ? // The solver's own sentence for the refusal (R16), capped
                            // like every surface that renders upstream prose.
                            truncateServedReason(stealthRefusalReason)
                          : stealthFix === "route_unavailable"
                            ? "Stealth route data could not be loaded"
                            : stealthFix === "route_loading"
                              ? "Loading Stealth routes"
                              : undefined
                      }
                    >
                      <span className="type-btn__head">
                        {SETTLEMENT_ICONS.stealth()}
                        Stealth
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`type-btn type-btn--privacy ${zkMoneyDestination ? "active" : ""}`}
                      onClick={handleZkMoneySelect}
                      aria-pressed={zkMoneyDestination}
                      disabled={!zkMoneyOffered}
                      aria-describedby={!zkMoneyOffered ? shieldedBlockedId : undefined}
                    >
                      <span className="type-btn__head">
                        {SETTLEMENT_ICONS.shielded()}
                        <span>Shielded</span>
                      </span>
                    </button>
                  </div>
                )}
                <div className="header-actions">
                  {candidateD && !sendRecipient && (
                    <FirstRunGuide
                      key={address?.toLowerCase() ?? "anon"}
                      address={address}
                      progress={{
                        connected: isConnected,
                        proven: guideProven,
                        swapped: guideSwapped,
                        received: guideReceived,
                      }}
                      stealth={selectedMode === "stealth"}
                      onOpenTrust={
                        trustRow === undefined
                          ? undefined
                          : () => setTrustOpenRequest((request) => request + 1)
                      }
                    />
                  )}
                  {howItWorks && candidateD && (
                    <InfoTip label="How it works">
                      <p>Skips the public mempool.</p>
                      {!isNonEvmOrigin && !zkMoneyDestination && <p>No deposits, no account.</p>}
                      <p>Privacy is included in the fee.</p>
                    </InfoTip>
                  )}
                  {howItWorks && !candidateD && (
                    <InfoButton
                      label="How it works"
                      expanded={showExplainer}
                      controls={explainerId}
                      onClick={() => setShowExplainer((open) => !open)}
                    />
                  )}
                </div>
              </div>
              {howItWorks && !candidateD && (
                <div id={explainerId} className="trade-explainer" hidden={!showExplainer}>
                  {showExplainer && (
                    <ul className="trade-explainer__note">
                      <li>Skips the public mempool.</li>
                      <li>Filled at the quoted price.</li>
                      {!isNonEvmOrigin && !zkMoneyDestination && <li>No deposits, no account.</li>}
                      <li>Privacy is included in the fee.</li>
                      <li>The fee pays the solver, Xochi and the referring app.</li>
                    </ul>
                  )}
                </div>
              )}
              {trustRow !== undefined && (
                <div className="trust-order-row" role="group" aria-label="Order">
                  <span className="trust-order-row__type">Market</span>
                  {trustRow?.(trustOrder, {
                    openRequest: trustOpenRequest,
                    onProvenChange: setGuideProven,
                  })}
                </div>
              )}
              <p
                id={settlementCaptionId}
                className={`type-btn__meta${selectedModeFix ? " type-btn__meta--fix" : ""}${
                  // Candidate D: the Stealth key warning takes the line's full
                  // width, under the Trust row, not the caption's share of it.
                  candidateD && !selectedModeFix && warnsStealthKey ? " type-btn__meta--warn" : ""
                }`}
                role="status"
              >
                {selectedModeFix ??
                  (warnsStealthKey ? STEALTH_SIGN_WARNING : MODE_META[selectedMode])}
                {/* Shielded's caption is its one sentence; the public entry is
                    stated on the quote card and review (item 545). */}
              </p>
              {!zkMoneyOffered && (
                <span id={shieldedBlockedId} className="sr-only">
                  {zkMoneyBlockedReason ?? "Unavailable"}
                </span>
              )}
            </div>
          )}

          {/* The live Stealth networks the picker would offer for this source,
          before Stealth is chosen. Guidance only: eligibility stays with the
          exact live routes. The open picker's own guidance replaces this line. */}
          {!sendRecipient && stealthHintChainNames && (
            <div id="stealth-destinations" className="sr-only">
              Stealth destinations: <strong>{stealthHintChainNames} only.</strong>
            </div>
          )}

          {zkMoneyDestination && isTronChainId(fromChainId) && (
            <p className="zkmoney-privacy">Your TRON send is public.</p>
          )}

          {/* Always mounted so the live region exists before a tap needs an answer. */}
          <div className="settlement-caption" aria-live="polite" data-notice={notice ?? undefined}>
            {candidateD && noteAnnouncement && <span className="sr-only">{noteAnnouncement}</span>}
            {/* The armed setup is a label change on the focused button: say it here too. */}
            {signsStealthKey && stealthSetupArmed && (
              <span className="sr-only">{STEALTH_SETUP_CONFIRM}</span>
            )}
            {stealthSetupFailure ? (
              <span className="settlement-caption__failed">{stealthSetupFailure}</span>
            ) : notice === "shielded_soon" || settlement === "shielded" ? (
              <span>No Shielded on this route.</span>
            ) : null}
          </div>

          {!candidateD &&
            onStealthReceive &&
            (selectedMode === "stealth" || pendingStealthDefault) &&
            !sendRecipient &&
            !swapRecipient &&
            !swapRecipientIssue &&
            !stealthRecipient && (
              <button
                type="button"
                className="send-secondary stealth-receive-link"
                disabled={pendingStealthDefault}
                onClick={onStealthReceive}
              >
                Receive with Stealth
              </button>
            )}

          {/* Someone else's meta-address from Send > Stealth. Shown for as long
              as it holds, so the quote below is never read as paying this wallet. */}
          {!sendRecipient && !swapRecipient && stealthRecipient && settlement === "stealth" && (
            <section className="stealth-payee-note" aria-label="Stealth recipient">
              <p>
                <strong>Pays someone else's stealth keys.</strong> Only they can claim it.
              </p>
              <MetaAddressValue encoded={stealthRecipient.encoded} />
              <p>{STEALTH_PRIVACY_LIMITS}</p>
              <button type="button" className="send-secondary" onClick={clearStealthRecipient}>
                Pay me instead
              </button>
            </section>
          )}

          {/* From input */}
          {candidateD ? (
            <div
              ref={fromCard.ref}
              className={["cd-field", sendFit.expanded ? "" : fromCard.className].join(" ").trim()}
            >
              <div className="cd-field__head">
                <span className="cd-field__lead">
                  <label className="cd-field__label" htmlFor="swap-pay-amount">
                    From
                  </label>
                  <AmountRevealToggle fit={sendFit} controls="swap-pay-row" />
                </span>
                <WalletChip
                  balance={currentBalance !== null ? originBalanceLabel : null}
                  address={isConnected ? address : undefined}
                  hostOwnsWallet={onConnectRequest !== undefined}
                  settings={
                    enableHighFeeAcknowledgement && isConnected && address ? (
                      <ResetHighFee key={address} address={address} />
                    ) : undefined
                  }
                />
              </div>
              <div
                id="swap-pay-row"
                className={`cd-field__row ${sendFit.expanded ? "cd-field__row--expanded" : ""}`}
              >
                {locked("amount") ? (
                  <span className="amount-fit" style={lockedPayFit.style}>
                    <output
                      ref={lockedPayFit.ref}
                      id="swap-pay-amount"
                      className="amount-input amount-input--locked"
                      title={lockedPayFit.truncated ? `${amount} ${fromLabel}` : undefined}
                    >
                      {amount}
                    </output>
                  </span>
                ) : (
                  <span className="amount-fit" style={payFit.style}>
                    <input
                      ref={payFit.ref}
                      title={payFit.truncated ? `${amount} ${fromLabel}` : undefined}
                      id="swap-pay-amount"
                      type="text"
                      className="amount-input"
                      placeholder="0"
                      value={amount}
                      onChange={(e) => handleAmountChange(e.target.value)}
                      inputMode="decimal"
                      autoComplete="off"
                    />
                  </span>
                )}
                {sendRecipient ? (
                  <span className="cd-token cd-token--locked">
                    <span className="cd-token__symbol">{fromLabel}</span>
                  </span>
                ) : (
                  <TokenSelector
                    look="candidate-d"
                    chainId={fromChainId}
                    value={fromToken}
                    onChange={handleFromTokenChange}
                    onChainChange={handleFromChainChange}
                    showChain
                    isSource
                    policy={policy}
                    chainIds={sourceChainIds}
                    tokensByChain={originTokensByChain}
                    classify={classifyOriginToken}
                    chainBlockedReason={originChainBlockedReason}
                    wallet={pickerWallet ?? undefined}
                    amountInputId="swap-pay-amount"
                    onMaxSelect={locked("amount") ? undefined : handlePickerMax}
                  />
                )}
              </div>
              {paySlider}
              <div className="cd-field__foot">
                <span className="cd-field__notes">
                  {fromNote === "limits" ? (
                    <FieldNote
                      kind="limits"
                      detail={orderOutOfBounds ? null : limitsDetail}
                      says={orderOutOfBounds ? limitsDetail : null}
                    />
                  ) : fromNote === "balance" ? (
                    <FieldNote kind="balance" />
                  ) : (
                    <UsdNote value={usdOf(amount, fromToken.symbol)} livePrices={livePrices} />
                  )}
                </span>
                {isConnected && (
                  <span className="cd-field__end">
                    <BalanceLine text={originBalanceLabel} />
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="input-group">
              <div className="input-header">
                <span className="input-header__lead">
                  <label className="input-label" htmlFor="swap-pay-amount">
                    Pay
                  </label>
                  <AmountRevealToggle fit={sendFit} controls="swap-pay-row" />
                </span>
                {/* A balance, labelled as one, so it never reads as an amount:
                  plain text, like the receive side's. */}
                {isConnected && (
                  <span className="balance-display">Balance: {originBalanceLabel}</span>
                )}
              </div>
              <div
                id="swap-pay-row"
                className={`input-row ${sendFit.expanded ? "input-row--expanded" : ""}`}
              >
                {/* Sized to fit: the type shrinks with the digit count down to a
                  floor, then truncates with an ellipsis, so a long amount never
                  runs under the token selector. The full value stays in the
                  title and behind "Show all". */}
                {locked("amount") ? (
                  // Set by the host (`lock=amount`): a value, not a control.
                  <span className="amount-fit" style={lockedPayFit.style}>
                    <output
                      ref={lockedPayFit.ref}
                      id="swap-pay-amount"
                      className="amount-input amount-input--locked"
                      title={lockedPayFit.truncated ? `${amount} ${fromLabel}` : undefined}
                    >
                      {amount}
                    </output>
                  </span>
                ) : (
                  <span className="amount-fit" style={payFit.style}>
                    <input
                      ref={payFit.ref}
                      title={payFit.truncated ? `${amount} ${fromLabel}` : undefined}
                      id="swap-pay-amount"
                      type="text"
                      className="amount-input"
                      placeholder="0"
                      value={amount}
                      onChange={(e) => handleAmountChange(e.target.value)}
                      inputMode="decimal"
                    />
                  </span>
                )}
                {sendRecipient ? (
                  <span className="token-symbol">
                    <TokenIcon symbol={fromToken.symbol} />
                    {fromLabel}
                  </span>
                ) : (
                  <TokenSelector
                    look={look}
                    chainId={fromChainId}
                    value={fromToken}
                    onChange={handleFromTokenChange}
                    onChainChange={handleFromChainChange}
                    showChain
                    isSource
                    policy={policy}
                    chainIds={sourceChainIds}
                    tokensByChain={originTokensByChain}
                    classify={classifyOriginToken}
                    chainBlockedReason={originChainBlockedReason}
                    wallet={pickerWallet ?? undefined}
                    amountInputId="swap-pay-amount"
                    onMaxSelect={locked("amount") ? undefined : handlePickerMax}
                  />
                )}
              </div>
              {paySlider}
            </div>
          )}

          {/* Contextual wrap guidance: native ETH isn't directly tradeable */}
          {!sendRecipient && showWrapNudge && (
            <div className="wrap-nudge" role="note">
              <span className="wrap-nudge__icon" aria-hidden="true">
                i
              </span>
              <p className="wrap-nudge__text">Wrap {nativeEthDisplay} ETH to WETH to trade it.</p>
              <button
                type="button"
                className="wrap-nudge__action"
                onClick={() => setShowWrap(true)}
              >
                Wrap
              </button>
            </div>
          )}

          {/* Swap connector: the flip control alone. The route it implies is
              stated in the quote panel, labelled, where it can be read. */}
          {!sendRecipient && (
            <div className="swap-divider">
              {/* Disabled and explained from the SAME expression the handler
                guards on (`flipBlockedReason`), so the button cannot be
                clickable on a pair the handler drops on the floor. The reason
                names the chain and the direction: the pair fails because one of
                the two corridors is not open yet, which is a different fact from
                "this chain is non-EVM" and one the user can act on. */}
              <button
                type="button"
                className="swap-btn"
                onClick={handleSwapTokens}
                disabled={flipBlockedReason !== null}
                aria-label="Swap direction"
                title={flipBlockedReason ?? "Swap direction"}
              >
                {candidateD ? (
                  <FlipIcon />
                ) : (
                  <svg
                    className="swap-icon-svg"
                    viewBox="0 0 20 16"
                    width="18"
                    height="15"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={{ transform: `rotate(${swapTurns * 180}deg)` }}
                    aria-hidden="true"
                  >
                    {/* Two of the system chevrons, back-to-back: up on top, down on
                bottom (bidirectional = swap). Rotating 180deg on each flip
                spins the pair, and the glyph is rotationally symmetric so it
                always settles clean. Shares its DNA with <Chevron>. */}
                    <path d="M5 6L10 1L15 6" />
                    <path d="M5 10L10 15L15 10" />
                  </svg>
                )}
              </button>
            </div>
          )}

          {/* To input */}
          <div className="input-group">
            {candidateD && (
              <div ref={toCard.ref} className={`cd-field ${toFolds ? toCard.className : ""}`}>
                <div className="cd-field__head">
                  <span className="cd-field__lead">
                    <label className="cd-field__label" htmlFor="swap-receive-amount">
                      To
                    </label>
                    <AmountRevealToggle fit={receiveFit} controls="swap-receive-row" />
                  </span>
                  {!sendRecipient && !isNonEvmDest && !zkMoneyDestination && (
                    <RecipientMenu
                      triggerRef={recipientTrigger}
                      label={
                        recipientRetryPending
                          ? "Resolving recipient…"
                          : recipientRetryFailed
                            ? "Choose recipient"
                            : toLabel || selfRecipientLabel(selectedMode)
                      }
                      mode={selectedMode}
                      current={swapRecipient ? "enter" : "self"}
                      connected={isConnected}
                      recipientSet={Boolean(swapRecipient)}
                      disabled={flowOpen || flowReopenable}
                      onReceiveWithStealth={
                        onStealthReceive &&
                        selectedMode === "stealth" &&
                        !swapRecipient &&
                        !swapRecipientIssue &&
                        !stealthRecipient
                          ? onStealthReceive
                          : undefined
                      }
                      onChoose={(choice) => {
                        if (choice === "self") selectSwapRecipient(null);
                        else setRecipientSheetOpen(true);
                      }}
                    />
                  )}
                </div>
                {zkMoneyRecipientField}
                <div
                  id="swap-receive-row"
                  className={`cd-field__row ${intent.status === "quoting" || quoteOutslid ? "cd-field__row--quoting" : ""} ${receiveFit.expanded ? "cd-field__row--expanded" : ""}`}
                >
                  <span className="amount-fit" style={receiveFit.style}>
                    <input
                      ref={receiveFit.ref}
                      id="swap-receive-amount"
                      type="text"
                      className="amount-input output"
                      placeholder={guestStealth ? "" : "0"}
                      value={guestStealth && anchor !== "receive" ? "" : receiveValue}
                      aria-describedby={
                        stealthDestinationGuidance ? "stealth-destination-guidance" : undefined
                      }
                      {...receiveInputProps}
                      title={receiveFit.truncated ? shownOutput : undefined}
                      aria-label={
                        receiveFit.truncated
                          ? `Amount to receive: ${shownOutput}`
                          : "Amount to receive"
                      }
                    />
                  </span>
                  {sendRecipient ? (
                    <span className="cd-token cd-token--locked">
                      {zkMoneyDestination ? (
                        <span className="cd-token__text">
                          <span className="cd-token__symbol">{toTokenLabel}</span>
                          <span className="cd-token__chain">zk.money</span>
                        </span>
                      ) : (
                        <span className="cd-token__symbol">{toTokenLabel}</span>
                      )}
                    </span>
                  ) : (
                    <TokenSelector
                      look="candidate-d"
                      pending={destinationSettling}
                      chainId={toChainId}
                      transfer={
                        onTransfer && !zkMoneyDestination
                          ? { token: fromToken, onTransfer }
                          : undefined
                      }
                      value={toToken}
                      onChange={handleToTokenChange}
                      onChainChange={handleToChainChange}
                      showChain
                      isSource={false}
                      policy={policy}
                      chainIds={destinationChainIds}
                      tokensByChain={destinationTokensByChain}
                      classify={classifyDestinationToken}
                      chainBlockedReason={destinationChainBlockedReason}
                      liveStealthDestination={destinationPickerMode === "stealth"}
                      wallet={pickerWallet ?? undefined}
                      amountInputId="swap-pay-amount"
                      zkMoneySelected={zkMoneyDestination}
                    />
                  )}
                </div>
                <div className="cd-field__foot">
                  <span className="cd-field__notes">
                    <UsdNote value={usdOf(receiveValue, toToken.symbol)} livePrices={livePrices} />
                    {landsInClaim ? (
                      <span className="cd-note cd-note--status">Lands in Claim once filled.</span>
                    ) : showTimer && refreshIn !== null ? (
                      <FieldNote
                        kind="timer"
                        seconds={refreshIn}
                        total={timerTotal}
                        short
                        hidden={quoteOutslid}
                      />
                    ) : null}
                  </span>
                  <span className="cd-field__end">
                    {receiveBalance && <BalanceLine {...receiveBalance} />}
                  </span>
                </div>
              </div>
            )}
            {!candidateD && (
              <>
                <div className="input-header">
                  <span className="input-header__lead">
                    <label className="input-label" htmlFor="swap-receive-amount">
                      Receive
                    </label>
                    <AmountRevealToggle fit={receiveFit} controls="swap-receive-row" />
                  </span>
                  {receiveBalance && (
                    <span className="balance-display" aria-label={receiveBalance.label}>
                      Balance: {receiveBalance.text}
                    </span>
                  )}
                </div>
                {!sendRecipient && !isNonEvmDest && !zkMoneyDestination && (
                  <button
                    ref={recipientTrigger}
                    className="swap-recipient-trigger"
                    type="button"
                    aria-haspopup="dialog"
                    aria-expanded={recipientSheetOpen}
                    disabled={flowOpen || flowReopenable}
                    onClick={() => setRecipientSheetOpen(true)}
                  >
                    <span>To:</span>{" "}
                    <span>
                      {recipientRetryPending
                        ? "Resolving recipient…"
                        : recipientRetryFailed
                          ? "Choose recipient"
                          : toLabel || "Your wallet"}
                    </span>
                  </button>
                )}
              </>
            )}
            {!candidateD && zkMoneyRecipientField}
            {!zkMoneyDestination && recipientSheetOpen && (
              <RecipientSheet
                selected={swapRecipient}
                mode={selectedMode}
                onSelect={selectSwapRecipient}
                onClose={() => setRecipientSheetOpen(false)}
                portalTarget={recipientTrigger.current}
                look={look}
              />
            )}
            <div className="settlement-caption" role="status">
              {!zkMoneyDestination && recipientRetryFailed && (
                <div>Choose the recipient again.</div>
              )}
              {!zkMoneyDestination && swapRecipientIssue}
            </div>
            {stealthDestinationGuidance && (!sendRecipient || stealthDestinationIssue) && (
              <div
                id="stealth-destination-guidance"
                className={
                  stealthDestinationGuidance.status === "checking"
                    ? "sr-only"
                    : "settlement-caption"
                }
                role="status"
              >
                {stealthDestinationGuidance.status === "checking" ? (
                  "Checking Stealth routes…"
                ) : stealthDestinationGuidance.status === "unavailable" ? (
                  <>
                    Stealth routes unavailable.
                    {routeCheck.status === "unknown" && !retriesRoutes && (
                      <div className="settlement-caption__notice">
                        <button
                          type="button"
                          onClick={routeCheck.retry}
                          disabled={routeCheck.retrying}
                        >
                          {routeCheck.retrying ? "Retrying..." : "Retry"}
                        </button>
                      </div>
                    )}
                  </>
                ) : stealthDestinationGuidance.chainIds.length === 0 ? (
                  <>No Stealth routes for {fromLabel} here.</>
                ) : (
                  <>
                    {!stealthDestinationGuidance.selectedPairSupported && (
                      <>No Stealth on this pair. </>
                    )}
                    {!sendRecipient && !stealthDestinationGuidance.selectedPairSupported && (
                      <>Choose {liveStealthChainNames}.</>
                    )}
                  </>
                )}
              </div>
            )}
            {!candidateD && (
              <div
                id="swap-receive-row"
                className={`input-row ${intent.status === "quoting" || quoteOutslid ? "quoting" : ""} ${receiveFit.expanded ? "input-row--expanded" : ""}`}
              >
                <span className="amount-fit" style={receiveFit.style}>
                  {/* Read-only, so a tap on a truncated figure reveals it; the
                    keyboard path is the "Show all" button in the header. */}
                  <input
                    ref={receiveFit.ref}
                    id="swap-receive-amount"
                    type="text"
                    className="amount-input output"
                    placeholder={guestStealth ? "" : "0"}
                    value={guestStealth && anchor !== "receive" ? "" : receiveValue}
                    aria-describedby={
                      stealthDestinationGuidance ? "stealth-destination-guidance" : undefined
                    }
                    {...receiveInputProps}
                    title={receiveFit.truncated ? shownOutput : undefined}
                    aria-label={
                      receiveFit.truncated
                        ? `Amount to receive: ${shownOutput}`
                        : "Amount to receive"
                    }
                  />
                </span>
                {sendRecipient ? (
                  <span className="token-symbol">
                    <TokenIcon symbol={toToken.symbol} />
                    {toTokenLabel}
                    {zkMoneyDestination && " on zk.money"}
                  </span>
                ) : (
                  <TokenSelector
                    look={look}
                    pending={destinationSettling}
                    chainId={toChainId}
                    value={toToken}
                    onChange={handleToTokenChange}
                    onChainChange={handleToChainChange}
                    showChain
                    isSource={false}
                    policy={policy}
                    chainIds={destinationChainIds}
                    tokensByChain={destinationTokensByChain}
                    classify={classifyDestinationToken}
                    chainBlockedReason={destinationChainBlockedReason}
                    liveStealthDestination={destinationPickerMode === "stealth"}
                    wallet={pickerWallet ?? undefined}
                    amountInputId="swap-pay-amount"
                    zkMoneySelected={zkMoneyDestination}
                  />
                )}
              </div>
            )}
            {/* Refund address for a deposit-route origin (Tron). The user sends
            from their own wallet to a per-intent address, and if the swap cannot
            complete the money goes back to whoever sent it. That is right for a
            personal wallet and wrong for an exchange withdrawal, so offer a place
            they control. Optional: blank keeps refund-to-sender. See xochi#358. */}
            {isNonEvmOrigin && (
              <div className="recipient-field">
                <div className="recipient-field__head">
                  <label className="recipient-field__label" htmlFor="swap-refund">
                    Refund address (optional)
                  </label>
                  {isTronChainId(fromChainId) && (
                    <button
                      type="button"
                      className="recipient-field__pick"
                      onClick={() => void refundFill.fill(setRefundAddress)}
                      disabled={refundFill.busy}
                    >
                      {refundFill.busy ? "Asking..." : "Use TronLink"}
                    </button>
                  )}
                </div>
                <input
                  id="swap-refund"
                  type="text"
                  className={`recipient-field__input ${
                    refundInvalid ? "recipient-field__input--invalid" : ""
                  }`}
                  placeholder={isTronChainId(fromChainId) ? "T..." : "Refund address"}
                  value={refundAddress}
                  onChange={(e) => {
                    setRefundAddress(e.target.value);
                    refundFill.clearNote();
                  }}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-invalid={refundInvalid}
                />
                {refundInvalid && refundError ? (
                  <span className="recipient-field__error">{refundError}</span>
                ) : refundFill.note ? (
                  <span
                    className={
                      refundFill.note.tone === "error"
                        ? "recipient-field__error"
                        : "recipient-field__hint"
                    }
                  >
                    {refundFill.note.text}
                  </span>
                ) : (
                  <span className="recipient-field__hint">
                    Refunds go here, or to the sending address if blank. Don't use an exchange
                    address.
                  </span>
                )}
              </div>
            )}

            {/* Thin-destination warning. The solver CAN fill this, so it is not a
            route error: the problem is what the recipient can do with it once it
            lands (USDC on Tron is a near-empty market Circle stopped supporting).
            Offer the token people there actually hold, but leave the choice. */}
            {thinDestination && (
              <div className="error-display error-display--liquidity" role="status">
                <div className="error-content">
                  <span className="error-icon">
                    <WarningIcon />
                  </span>
                  <div className="error-text">
                    <span className="error-title">{thinDestination.headline}</span>
                    {!sendRecipient && canSwitchDestination && (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm settlement-fallback-btn"
                        onClick={switchToPreferredDestination}
                      >
                        {thinDestination.action}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="type-btn__meta" role="status">
              {guestStealth && "Connect a wallet to price Stealth"}
            </div>

            {/* Canton party IDs are case-sensitive, including when pasted. */}
            {isNonEvmDest && (
              <div className="recipient-field">
                <div className="recipient-field__head">
                  <label className="recipient-field__label" htmlFor="swap-recipient">
                    Recipient {cantonDestination ? "party" : "address"}
                  </label>
                  {isTronChainId(toChainId) && (
                    <button
                      type="button"
                      className="recipient-field__pick"
                      onClick={() => void recipientFill.fill(setRecipientAddress)}
                      disabled={recipientFill.busy}
                    >
                      {recipientFill.busy ? "Asking..." : "Use TronLink"}
                    </button>
                  )}
                  {cantonDestination &&
                    cantonFill.available &&
                    !cantonFill.isolated &&
                    offeredCantonParty === null && (
                      <button
                        type="button"
                        className="recipient-field__pick"
                        onClick={() => void cantonFill.fill(setRecipientAddress)}
                        disabled={cantonFill.busy || cantonFillLocked}
                      >
                        {cantonFill.busy ? "Checking wallet…" : "Use Canton wallet"}
                      </button>
                    )}
                </div>
                <input
                  id="swap-recipient"
                  type="text"
                  className={`recipient-field__input ${
                    recipientInvalid && sentRecipient.length > 0
                      ? "recipient-field__input--invalid"
                      : ""
                  }`}
                  placeholder={
                    isTronChainId(toChainId)
                      ? "T..."
                      : cantonDestination
                        ? "name::1220..."
                        : "Recipient address"
                  }
                  value={recipientAddress}
                  onChange={(e) => {
                    setRecipientAddress(e.target.value);
                    recipientFill.clearNote();
                    cantonFill.cancel();
                  }}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={recipientInvalid && sentRecipient.length > 0}
                />
                {/* The field's own validation still judges the value, whether it
                was typed or filled, so there is one verdict and not two. The
                TronLink note only explains where the text came from. */}
                {recipientInvalid && sentRecipient.length > 0 && recipientCheck.error ? (
                  <span className="recipient-field__error">{recipientCheck.error}</span>
                ) : recipientFill.note ? (
                  <span
                    className={
                      recipientFill.note.tone === "error"
                        ? "recipient-field__error"
                        : "recipient-field__hint"
                    }
                  >
                    {recipientFill.note.text}
                  </span>
                ) : cantonDestination ? (
                  <span className="recipient-field__hint">{CANTON_RECIPIENT_HINT}</span>
                ) : (
                  recipientBalance.available && (
                    // Confirmation that the address is real and in use. A zero is
                    // normal (fresh address, first payment), so it is stated
                    // plainly and never styled as a problem.
                    <span className="recipient-field__hint">
                      Holds {formatBalance(recipientBalance.balance ?? 0n, toToken.decimals)}{" "}
                      {toTokenLabel}.
                    </span>
                  )
                )}
                {cantonDestination && (
                  <>
                    {cantonFill.note && (
                      <span className="recipient-field__hint" role="status">
                        {cantonFill.note}
                      </span>
                    )}
                    {cantonFill.offerInstall && (
                      <a
                        className="recipient-field__hint"
                        href={METATARZ_INSTALL_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Get a Canton wallet
                      </a>
                    )}
                  </>
                )}
              </div>
            )}
            {/* The EVM-destination balance used to be restated down here, in
                smaller type, as "your wallet holds X USDC on Base". The header
                above now carries it in the same slot the origin uses, so this
                said the same thing twice in two different registers. The
                non-EVM case is unaffected: that balance belongs to a typed
                address, not to the connected wallet, and stays under the
                recipient field where it is worded as such. */}
            {/* The exact-payout clause (R4) lives in the quote headline
            ("Receive X, paid as quoted or fully refunded"), and no floor is
            shown anywhere: nothing enforces `min_to_amount` at delivery (R15). */}
          </div>
        </div>
        {/* /trade-card__form */}

        {/* Quote details -- moves into a second column on wide viewports */}
        {sendQuoteMatches && intent.quote && showReceipt && (
          <div
            className={`trade-card__receipt ${receiptRefreshing ? "trade-card__receipt--refreshing" : ""} ${quoteOutslid ? "trade-card__receipt--outslid" : ""}`}
            aria-busy={receiptRefreshing}
          >
            <QuoteDetails
              quote={intent.quote}
              // The amount the HELD quote was requested at, never the live
              // field: mid-edit, the receipt would otherwise pair the new
              // input with the old quote's output and render a garbage rate
              // plus a false below-market flag for the whole fetch window.
              fromAmount={intent.quotedFromAmount ?? amountBigInt.toString()}
              fromSymbol={fromToken.symbol}
              fromDecimals={fromToken.decimals}
              toSymbol={toToken.symbol}
              toDecimals={toToken.decimals}
              fromChainId={fromChainId}
              toChainId={toChainId}
              permitType={intent.permitType}
              approval={intent.approval}
              settlement={settlement}
              trustScore={trustScore}
              trustEconomicsLive={features.trustEconomicsLive}
              quoteExpiresIn={intent.quoteExpiresIn}
              recipientTag={intent.quote?.recipientTag}
              swapRecipientLabel={flowDestination.swapRecipientLabel}
              sendRecipientLabel={flowDestination.sendRecipientDisplay?.label}
              sendMode={sendRecipient ? sendMode : undefined}
              look={look}
              loss={lossInQuote || (!candidateD && excessiveSlippage) ? lossShown : undefined}
            />
          </div>
        )}

        <div className="trade-card__actions">
          {!stealthDestinationIssue && routeCheck.status === "checking" && (
            <div className="sr-only" role="status">
              <div className="error-content">
                <span className="error-icon">{STATUS_GLYPH.liquidity}</span>
                <div className="error-text">
                  <span className="error-title">Loading routes</span>
                </div>
              </div>
            </div>
          )}

          {/* Route guidance (pre-quote): the solver structurally cannot fill this
          route, so explain why instead of quoting and failing. */}
          {!stealthDestinationIssue && routeCheck.status === "unsupported" && (
            <div className="error-display error-display--liquidity" role="status">
              <div className="error-content">
                <span className="error-icon">{STATUS_GLYPH.liquidity}</span>
                <div className="error-text">
                  <span className="error-title">Route not supported</span>
                  <span className="error-suggestion">{routeCheck.notice}</span>
                </div>
              </div>
            </div>
          )}

          {/* Capabilities are authoritative for route shape. A failed load
          blocks the route and stays retryable instead of guessing from the
          static fallback. */}
          {!stealthDestinationIssue && routeCheck.status === "unknown" && (
            <div className="error-display error-display--liquidity" role="status">
              <div className="error-content">
                <span className="error-icon">{STATUS_GLYPH.liquidity}</span>
                <div className="error-text">
                  <span className="error-title">Route list unavailable</span>
                  {!candidateD && (
                    <span className="error-suggestion">{ROUTE_LIST_UNAVAILABLE}</span>
                  )}
                  {!retriesRoutes && (
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm settlement-fallback-btn"
                      onClick={routeCheck.retry}
                      disabled={routeCheck.retrying}
                    >
                      {routeCheck.retrying ? "Retrying..." : "Retry"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Order-size guidance (pre-quote): the entered amount is below the
          solver's stable USD minimum, so guide instead of quoting. Candidate D
          says it under the amount. */}
          {!candidateD && !routeBlocked && orderOutOfBounds && (
            <div className="error-display error-display--liquidity" role="status">
              <div className="error-content">
                <span className="error-icon">{STATUS_GLYPH.liquidity}</span>
                <div className="error-text">
                  <span className="error-title">Amount out of range</span>
                  <span className="error-suggestion">{orderBoundsNotice}</span>
                </div>
              </div>
            </div>
          )}

          {/* Excessive-loss guard (post-quote): the fill would lose more than the
          protection ceiling, to costs or to its rate. Block it and say which
          (`excessiveLossCopy`), rather than let the user sign it. */}
          {!routeBlocked && !orderOutOfBounds && excessiveSlippage && !lossInQuote && (
            <div className="error-display error-display--liquidity" role="status">
              <div className="error-content">
                <span className="error-icon">{STATUS_GLYPH.liquidity}</span>
                <div className="error-text">
                  <span className="error-title">{lossShown.title}</span>
                  <span className="error-suggestion">{lossShown.line}</span>
                </div>
              </div>
            </div>
          )}

          {/* Settlement-mode fallback (post-quote): the solver advertised stealth
          then rejected the stealth quote as "route not supported". The public
          route is fine, so name the real cause and offer Public rather than the
          misleading token-unsupported copy the generic error would show. */}
          {!routeBlocked &&
            !orderOutOfBounds &&
            !excessiveSlippage &&
            !flowOpen &&
            !stealthDestinationIssue &&
            stealthUnavailable && (
              <div className="error-display error-display--liquidity" role="status">
                <div className="error-content">
                  <span className="error-icon">{STATUS_GLYPH.liquidity}</span>
                  <div className="error-text">
                    <span className="error-title">No Stealth on this route</span>
                    {/* The solver's served reason, verbatim, when it sent one
                        (R16); our generic line otherwise. Capped like every
                        other upstream sentence this panel prints. */}
                    <span className="error-suggestion">
                      {sendRecipient
                        ? "Change the route in Transfer."
                        : stealthRefusalReason
                          ? truncateServedReason(stealthRefusalReason)
                          : "Try another route."}
                    </span>
                  </div>
                </div>
              </div>
            )}

          {highFeeCardOpen && highFeeReview && reviewedTerms && (
            <HighFeeReviewCard
              classicSend={classicSend}
              candidateD={candidateD}
              saysPay={highFeeReview.quote.fromAmount !== amountBigInt.toString()}
              highFeeReview={highFeeReview}
              reviewedTerms={reviewedTerms}
              acknowledge={intent.acknowledgeHighFee}
              signIn={intent.signInForHighFeeReview}
              loading={intent.isLoading || sliding}
              dismiss={() => {
                setDismissedHighFeeReview(highFeeReview);
                intent.dismissHighFeeReview(highFeeReview);
              }}
            />
          )}

          {/* Below-the-minimum decline: guidance, never a server error (Phase 3,
          pass-1 3.3). The served sentence already names the smallest amount
          that works; the CTA repeats it and one tap re-quotes at that amount.
          When the solver omitted the figure, the CTA goes figure-less rather
          than rendering a template with a missing number (R7). */}
          {!routeBlocked &&
            !orderOutOfBounds &&
            !excessiveSlippage &&
            !flowOpen &&
            !stealthUnavailable &&
            intent.error &&
            !reviewedTerms &&
            amountGuidance && (
              <div className="decline-guidance" role="status">
                {/* Upstream prose, capped like ErrorDisplay's generic path: the
                    served sentence is normally short, and a hostile or broken
                    solver reason must not become a wall of instruction-shaped
                    text inside this reassuring panel. */}
                <p className="decline-guidance__body">
                  {truncateServedReason(
                    typeof intent.error === "string" ? intent.error : intent.error.message,
                  )}
                </p>
                {/* A Transfer's amount is locked too, but the user typed it one step before. */}
                {policy.locks.includes("amount") ? (
                  <p className="decline-guidance__hint">This site sets the amount.</p>
                ) : increaseLabel !== null && !increasesOnMain ? (
                  <button
                    type="button"
                    className="btn btn--primary btn--sm decline-guidance__cta"
                    onClick={handleIncreaseToMinimum}
                  >
                    {increaseLabel}
                  </button>
                ) : null}
                {amountGuidance.fineprintUsd !== null &&
                  (sendRecipient || !amountGuidance.exceedsMaximum) && (
                    <p className="decline-guidance__fineprint">
                      Live minimum: about ${amountGuidance.fineprintUsd.toFixed(2)}.
                    </p>
                  )}
              </div>
            )}

          {/* A refused Canton quote: what to fix, never a generic failure. The
          venue refuses before any lock, so nothing moved. */}
          {!flowOpen && !QUOTE_BUSY_STATES.includes(intent.status) && cantonRefusal && (
            <div className="decline-guidance" role="status">
              <span className="decline-guidance__title">{cantonRefusal.title}</span>
              <p className="decline-guidance__body">{cantonRefusal.detail}</p>
              {cantonRefusal.requote && (
                <button
                  type="button"
                  className="btn btn--primary btn--sm decline-guidance__cta"
                  onClick={retryQuote}
                  disabled={intent.status === "quoting"}
                >
                  Get a new quote
                </button>
              )}
            </div>
          )}

          {/* Quote-phase error (pre-submit). Execution errors are shown in the flow
          modal, so suppress the inline copy whenever the modal is open, and past
          quoting: Close holds an order that was not sent, with the execute's error,
          and the machine ignores a re-quote there, so Retry would do nothing. The
          stealth-fallback notice above supersedes the generic error when it is a
          settlement-mode rejection, and the guidance blocks above supersede it
          on a below-the-minimum decline and on a refused Canton quote. */}
          {/* Mounted with no failure too: its live region has to be there before one is. */}
          <ErrorDisplay
            error={quoteErrorShown ? tagRefusal || intent.error : null}
            className={classicTagLookup ? "error-display--tag-lookup" : undefined}
            onRetry={retryQuote}
            retryBelow={quoteRetryLabel !== null}
            isRetrying={intent.status === "quoting"}
            originTokens={originTokens}
            errorCategory={quoteErrorCategory}
            liquidityHintUsd={liquidityGuidance?.hintUsd}
            onUseLiquidityHint={
              liquidityGuidance?.prefillAmount ? handleUseLiquidityHint : undefined
            }
            quoteFailure
            mayHaveMoved={intent.receipt.phase === "may-have-moved"}
            notExecuted={intent.notExecuted}
            action={
              // Max: the most this route fills, known once a quote over it
              // was declined; one tap re-quotes there.
              candidateD && !sendRecipient && maxRetryOffered && amountCapGuidance ? (
                <button
                  type="button"
                  className="cd-chip cd-chip--warn"
                  onClick={handleReduceToMaximum}
                  aria-label={`Set to the most this route fills: ${amountCapGuidance.displayAmount} ${fromLabel}`}
                  title="Set to the fillable maximum"
                >
                  Max
                </button>
              ) : undefined
            }
          />

          {/* Over-the-maximum decline: one tap re-quotes just under the served
          ceiling (amountAboveMaximumRetry), reusing the
          decline's own advice as the label. The quote still decides. */}
          {/* Candidate D offers it as Max in the message instead. */}
          {!candidateD && maxRetryOffered && amountCapGuidance && (
            <button
              type="button"
              className="btn btn--primary btn--sm decline-guidance__cta"
              onClick={handleReduceToMaximum}
            >
              {AMOUNT_TOO_LARGE_RETRY_LABEL}: {amountCapGuidance.displayAmount} {fromLabel}
            </button>
          )}

          {needsChainSwitch && fromChainId === robinhood.id && addRobinhood && (
            <div>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                disabled={addingRobinhood}
                onClick={() => void handleAddRobinhood()}
              >
                Add Robinhood to MetaMask
              </button>
              {waitingForRobinhood || robinhoodAddAcknowledged ? (
                <>
                  <p role="status">
                    {robinhoodAddAcknowledged
                      ? "Added. Checking the network…"
                      : "Waiting for MetaMask…"}
                  </p>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => recheckRobinhood?.()}
                  >
                    Check network again
                  </button>
                  {waitingForRobinhood && !robinhoodAddAcknowledged && (
                    <p>Approved it? Check again, or reconnect MetaMask.</p>
                  )}
                </>
              ) : (
                robinhoodNotice && <p role="status">{robinhoodNotice}</p>
              )}
            </div>
          )}

          {/* Submit. An open high-fee review's own action stands in for it. */}
          {!highFeeCardOpen && (
            <button
              type="button"
              className={`submit-btn ${intent.isLoading ? "loading" : ""} ${!isConnected ? "submit-btn--connect" : ""}`}
              data-state={
                isConnected && cta.action !== "useMax" && !mainRetry ? intent.status : undefined
              }
              aria-label={cta.spoken}
              // The set-up click asks for the Stealth key signature; the
              // settlement caption carries the warning that goes with it.
              aria-describedby={signsStealthKey ? settlementCaptionId : undefined}
              disabled={submitOff && !retryPressed}
              aria-disabled={(submitOff && retryPressed) || undefined}
              onBlur={() => setRetryPressed(false)}
              // A held Enter repeats the button's activation: never let a repeat
              // confirm the Stealth key setup it armed, or open what a retry brought.
              onKeyDown={(event) => {
                if (
                  (signsStealthKey || retryPressed) &&
                  event.repeat &&
                  (event.key === "Enter" || event.key === " ")
                )
                  event.preventDefault();
              }}
              onClick={
                submitOff
                  ? undefined
                  : !isConnected
                    ? connectWallet
                    : mainRetry
                      ? () => {
                          setRetryPressed(true);
                          mainRetry.run();
                        }
                      : setupAction
                        ? (retryEditedAmount ??
                          ((event: ReactMouseEvent<HTMLButtonElement>) => {
                            // The first click only arms the setup: no wallet request
                            // until the user confirms it with a separate click. A
                            // double-click's second click or one that follows the
                            // arming too fast is not that confirm.
                            if (signsStealthKey && !stealthSetupArmed) {
                              armStealthSetup();
                              return;
                            }
                            if (signsStealthKey && !stealthSetupConfirmable(event.detail)) return;
                            if (candidateD && signsStealthKey) setFirstStealthSwap(true);
                            void submitWithStealthSetup();
                          }))
                        : cta.action === "useMax"
                          ? fillBalance
                          : () => void handleMarketSubmit()
              }
            >
              {intent.isLoading && <span className="spinner spinner--small" />}
              {mainRetry
                ? mainRetry.label
                : sliding
                  ? cta.label
                  : setupAction && stealthSetupLoading
                    ? candidateD && signsStealthKey
                      ? "Sign 1 of 2 in your wallet"
                      : keyStatus === "locked"
                        ? "Unlocking Stealth..."
                        : "Setting up Stealth..."
                    : setupAction && retryEditedAmount
                      ? "Get Stealth quote"
                      : signsStealthKey && stealthSetupArmed
                        ? STEALTH_SETUP_CONFIRM
                        : cta.label}
            </button>
          )}
          {!classicSend && report}
        </div>
        {/* /trade-card__actions */}
      </div>
      {/* /trade-card__body */}

      {/* Swap flow modal: confirm -> in-wallet -> submitting -> bridging/settling
          -> done/failed, all in one surface. */}
      <SwapFlowModal
        open={flowOpen}
        compactApproval={candidateD && phone}
        // One object, not eighteen drilled fields. `useIntent`'s return
        // structurally satisfies IntentView, so a new intent field the flow
        // needs is a one-file edit instead of four -- and the modal can no
        // longer be handed an intent fact that disagrees with the intent
        // (see IntentView's note on attestedDeposit).
        intent={intent}
        fromAmount={amountBigInt.toString()}
        fromSymbol={fromToken.symbol}
        fromDecimals={fromToken.decimals}
        toSymbol={toToken.symbol}
        toDecimals={toToken.decimals}
        receivedAmount={outputAmount}
        fromChainId={fromChainId}
        toChainId={toChainId}
        destination={flowDestination}
        swapRecipientLabel={flowDestination.swapRecipientLabel}
        recipientValue={
          flowDestination.type === "stealth"
            ? (flowDestination.sendRecipient ?? flowDestination.swapRecipient)?.stealthMetaAddress
            : (flowDestination.sendRecipient ?? flowDestination.swapRecipient)?.address
        }
        stealthPayee={flowStealthPayee}
        isCrossChain={isCrossChain}
        expectedFillSeconds={expectedFillSeconds}
        fillStartedAt={fillStartedAt}
        startTime={executionStartTime || undefined}
        wallet={address}
        resumedDeposit={resumedDeposit}
        firstStealthSwap={firstStealthSwap}
        onConfirm={handleConfirmSwap}
        onCancelSign={handleCancelSign}
        onSignPull={intent.signPull}
        onRetry={retryQuote}
        onClose={() => {
          setFirstStealthSwap(false);
          handleCloseFlow();
        }}
        onOpenActivity={
          onOpenActivity &&
          (() => {
            setFirstStealthSwap(false);
            handleCloseFlow();
            onOpenActivity();
          })
        }
        onStartOver={() => {
          setFirstStealthSwap(false);
          handleStartOver();
        }}
        // Stealth ending only: close the flow, then hand off to the claims
        // surface (scan + Claims tab switch live in Trade's handler), unless the
        // host handles it (`onGoToClaims`, which leaves the receipt open behind
        // the claims it opens elsewhere). Public routes get no claims action, so
        // the prop stays absent there. Gated on the dispatched order's own
        // destination, like the modal ending.
        onGoToClaims={
          flowDestination.type !== "stealth" || flowStealthPayee === "other" || claimInXochiApp
            ? undefined
            : (onGoToClaims ??
              (() => {
                handleCloseFlow();
                onStealthSettled?.();
              }))
        }
      />

      {look === "candidate-d" && onConnectRequest === undefined && (
        <CandidateDWalletPicker
          open={walletPickerOpen}
          onClose={() => setWalletPickerOpen(false)}
        />
      )}

      {/* Wrap / Unwrap modal (opened from the contextual nudge) */}
      <WrapModal open={showWrap} onClose={() => setShowWrap(false)} />
    </div>
  );
}
