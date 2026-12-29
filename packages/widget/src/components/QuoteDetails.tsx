/**
 * QuoteDetails Component
 *
 * The compact quote panel. At rest it states the payout and the failure
 * outcome in one headline, the all-in gap to market in one line, the route and
 * privacy, the payment path, and the rate. The rate line opens the drawer:
 * fees, the spread, the total against market, the market reference, the fee
 * split and the tier note.
 *
 * Two cost measurements, labelled apart: the gap to market (an estimate from
 * the price feed, the only figure that sees the exchange rate, so it is
 * all-in) and "Fees" (the server's `cost_bps`, which sees fees and network
 * cost only, so it is never called a total or all-in). Every figure derives
 * from the one quote this component is handed. Each appears only when its own
 * input is available.
 */

import type {
  QuoteResponse,
  SelectableChainId,
  PermitType,
  OriginApproval,
  SettlementType,
} from "../types/intent.js";
import { paysNoGas, resolvePaymentMethod } from "../types/intent.js";
import { formatTokenAmount, payoutDisplayDecimals, safeBigInt } from "../utils/format.js";
import { tokenLabel, EXTENDED_CHAIN_NAMES, QUOTE_REFRESH_BUFFER_MS } from "@xochi/client";
import { getFeeSchedule, getNextTier } from "@xochi/client";
import { decimalRatio } from "../lib/declineGuidance.js";
import { usePrices } from "../hooks/usePrices.js";
import {
  calculatePriceImpact,
  servedCostSeverity,
  marketGapSeverity,
  impliedRate,
  formatImpliedRate,
  formatCostPct,
  formatGapPct,
  formatMarketRate,
  formatPriceAge,
  marketGapAmount,
  marketRate,
  stablePairShortfallPct,
  type LossCopy,
} from "../lib/priceImpact.js";
import { quoteRefreshCountdown } from "../lib/quoteCountdown.js";
import { quoteCost } from "../lib/quoteCost.js";
import { formatUsd, approxUsd, splitUsd, decomposeMarketGap } from "../lib/receiptCost.js";
import { paymentSummary, paymentWords } from "../lib/paymentSummary.js";
import { InfoTip } from "./InfoTip.js";
import { GLYPH } from "../lib/glyphs.js";
import { MarketImpact, SeverityMark } from "./QuoteSeverity.js";
import {
  payoutHeadline,
  SHIELDED_DESCRIPTION,
  SHIELDED_ENTRY_NOTE,
} from "../pages/trade/settlementCopy.js";
import { ZKMONEY_ARRIVAL_NOTE } from "../pages/trade/zkMoney.js";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import type { WidgetLook } from "../look.js";
import defiLlamaIcon from "../assets/defillama.svg?no-inline";

// A stablecoin pair should settle near 1:1. Past this shortfall we flag the rate:
// the gap is either a mispriced quote or heavy embedded settlement gas on a small
// L1 stealth order. Surfaced, never blocked (a legitimate expensive L1 stealth
// fill is a real choice), so the user always sees what the trade truly costs.
const STABLE_PAIR_WARN_PCT = 2;

// Tooltip for the market reference: where the number comes from and what it is
// not. Kept out of the row itself so the row reads as one plain fact.
const MARKET_SOURCE_NOTE = "DeFi Llama spot price, before fees. Not a tradable price.";

// ============================================================
// Types
// ============================================================

interface QuoteDetailsProps {
  quote: QuoteResponse;
  fromAmount: string;
  fromSymbol: string;
  fromDecimals: number;
  toSymbol: string;
  toDecimals: number;
  fromChainId: SelectableChainId;
  toChainId: SelectableChainId;
  permitType?: PermitType;
  /** Whether the pull needs an approval transaction first (usePermit, on-chain allowance). */
  approval: OriginApproval;
  /** The settlement the user selected, confirmed here against the quote. */
  settlement: SettlementType;
  /** Trust score; used to derive the fee anatomy when the quote omits it. */
  trustScore: number;
  /**
   * Whether credentials change the fee tier (Xochi's TRUST_ECONOMICS_LIVE flag,
   * served on /api/capabilities). The "a higher tier would pay less" line is
   * shown only while it is on. Defaults to off: an omitted prop must never
   * promise a fee benefit.
   */
  trustEconomicsLive?: boolean;
  /**
   * Seconds until the quote hard-expires (useIntent.quoteExpiresIn). The panel
   * auto-reprices before expiry, so the timer counts down to that refresh.
   */
  quoteExpiresIn?: number | null;
  /**
   * The zk.money tag this quote pays (no `@`). Arrival fees are disclosed separately.
   */
  recipientTag?: string;
  swapRecipientLabel?: string;
  sendRecipientLabel?: string;
  /** The Send payee and route are already displayed above the receipt. */
  sendMode?: "Stealth" | "Shielded";
  /**
   * The widget's look (`look.ts`). Candidate D lays the same figures out as
   * the artboard's rows (`CdQuoteRows` below); classic is unchanged.
   */
  look: WidgetLook;
  /** The fired loss check. Candidate D: its line leads the card, with only the fee beside it. */
  loss?: LossCopy;
}

function WarnIcon() {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 1.5 11 10.5H1Z" />
      <path d="M6 5v2.4" />
      <circle cx="6" cy="8.9" r="0.35" fill="currentColor" />
    </svg>
  );
}

// ============================================================
// Component
// ============================================================

export function QuoteDetails({
  quote,
  fromAmount,
  fromSymbol,
  fromDecimals,
  toSymbol,
  toDecimals,
  fromChainId,
  toChainId,
  permitType,
  approval,
  settlement,
  trustScore,
  trustEconomicsLive = false,
  quoteExpiresIn,
  recipientTag,
  swapRecipientLabel,
  sendRecipientLabel,
  sendMode,
  look,
  loss,
}: QuoteDetailsProps) {
  const { prices, livePrices } = usePrices();
  // Live prints only: `prices` may hold a dollar coin's assumed $1, and an assumed
  // price would read as a gap to market (xochi#568). Every market comparison below
  // reads these, not `prices`.
  const fromLive = livePrices[fromSymbol];
  const toLive = livePrices[toSymbol];
  const fromMarketPrice = fromLive?.price;
  const toMarketPrice = toLive?.price;
  // The drawer is collapsed by default: the gap line answers "what does this
  // cost", and the breakdown is one tap on the rate line away.
  const [feeOpen, setFeeOpen] = useState(false);

  // Candidate D: a refresh can draw another card (stopped, or usable again) and take
  // away the (i) that has keyboard focus. The new card's (i) gets it. With none there,
  // the card itself does: the next Tab goes on from it, and Enter presses nothing.
  const card = useRef<HTMLDivElement>(null);
  const infoFocusLost = useRef(false);
  const onFocusLost = () => {
    infoFocusLost.current = true;
  };
  useLayoutEffect(() => {
    if (!infoFocusLost.current) return;
    infoFocusLost.current = false;
    const box = card.current;
    if (box === null) return;
    const info =
      box.querySelector<HTMLElement>(".cd-info:not(.cd-quote__row--fee *)") ??
      box.querySelector<HTMLElement>(".cd-info");
    if (info === null) {
      box.tabIndex = -1;
      box.addEventListener("blur", () => box.removeAttribute("tabindex"), { once: true });
    }
    (info ?? box).focus({ preventScroll: true });
  });

  // The quote auto-reprices ~QUOTE_REFRESH_BUFFER_MS before it expires, so the
  // timer counts down to that refresh instant, not hard expiry.
  const refresh = quoteRefreshCountdown(quoteExpiresIn, QUOTE_REFRESH_BUFFER_MS / 1000);

  // Parse amounts
  const expanded = quote.quoteKind !== undefined;
  const toAmount = safeBigInt(
    quote.preview
      ? (quote.expectedToAmount ?? quote.toAmount)
      : (quote.guaranteedToAmount ?? quote.toAmount),
  );

  // Compare quote rate against live market rate. Client-side and price-feed
  // dependent, and the only figure here that can see an adverse fill: the served
  // `cost_bps` is gas plus solver margin over input and never observes the rate.
  // It grades its own line (marketGapSeverity) and is not subordinate to fees.
  const priceImpact = calculatePriceImpact(
    fromAmount,
    quote.toAmount,
    fromDecimals,
    toDecimals,
    fromMarketPrice,
    toMarketPrice,
  );

  // Honest settlement confirmation, read from the quote's own options rather than
  // just the user's pick. Public is always available; stealth is tier-gated and
  // the quote reports availability + reason. This surfaces whether the order
  // actually settles with Stealth, including the case where stealth was requested
  // but this quote can't honor it.
  const stealthOption = quote.settlementOptions?.find((o) => o.type === "stealth");
  const wantsPrivate = settlement === "stealth";
  const privateConfirmed = wantsPrivate && (stealthOption?.available ?? false);
  const privateBlocked = wantsPrivate && stealthOption !== undefined && !stealthOption.available;
  const settlementState = privateConfirmed ? "private" : privateBlocked ? "blocked" : "public";
  const settlementDesc = privateConfirmed
    ? swapRecipientLabel
      ? "Goes to the recipient’s one-time stealth address."
      : "Goes to your one-time stealth address."
    : privateBlocked
      ? `${stealthOption?.reason ?? "Stealth settlement unavailable"}.`
      : "Goes to your wallet, visible onchain.";

  // Every cost figure on this panel (fee anatomy, its denomination, the served
  // fees and their dollar companion) comes from one pure derivation, which the
  // configurator's "What users see" panel also reads.
  const {
    assetClass,
    rateAssetClass,
    fees,
    feeAmount,
    servedBps,
    feesUsd: feesUsdValue,
    feesLabel,
    inputTokens,
  } = quoteCost(quote, {
    fromAmount,
    fromSymbol,
    fromDecimals,
    toSymbol,
    toDecimals,
    trustScore,
    fromPriceUsd: prices[fromSymbol],
  });

  // Tier lever: what this exact trade would cost one tier up.
  //
  // The trust discount carves ONLY the venue + routing layers (economics.md
  // Part 1: the solver spread and the gas floor are a never-discounted cost
  // floor), so the delta is those two layers against the next tier's schedule
  // and nothing else. Quoting the headline difference instead would promise a
  // saving on the floor, which no tier ever gets. The next tier, not the top
  // one: it is the step a wallet can actually take next.
  //
  // Informational, with no call to action: per #148 the UI must not advertise a
  // verify action it cannot yet fulfill. It states the saving and stops. Shown
  // only while trust economics is live (xochi#656): until then no wallet can
  // reach a lower tier, so the saving is not on offer. Hidden at the top tier
  // and when the figure rounds to under a cent, because "save about $0.00" is
  // an argument against upgrading.
  const nextTier = getNextTier(trustScore);
  const leverDeltaBps = (() => {
    if (nextTier === null) return 0;
    const current = getFeeSchedule(trustScore, assetClass);
    const next = getFeeSchedule(nextTier.min, assetClass);
    return Math.max(0, current.venueBps + current.routingBps - (next.venueBps + next.routingBps));
  })();
  // Off the INPUT, where Riddler computes every layer (`fee_policy.ex`), and in
  // the panel's one dollar rounding rule.
  const inputPrice = prices[fromSymbol];
  const leverSavingsUsd =
    inputTokens !== null && inputPrice && leverDeltaBps > 0
      ? (inputTokens * inputPrice * leverDeltaBps) / 10_000
      : null;
  const leverSavingsLabel =
    leverSavingsUsd !== null && Math.round(leverSavingsUsd * 100) >= 1
      ? formatUsd(leverSavingsUsd)
      : null;
  // Only when the served rate is the local tier's own rate: otherwise the server
  // charged a different tier and "next tier is cheaper" may be false. A
  // promo-priced quote (xochi#584) already carries a discount the schedule does
  // not know, so the lever would overstate the saving; it is withheld.
  const showTierLever =
    trustEconomicsLive &&
    rateAssetClass !== null &&
    nextTier !== null &&
    leverSavingsLabel !== null &&
    !quote.promo;

  // When a small order is charged the flat network minimum, total_fee exceeds the
  // sum of the bps layers. Surface that gap as its own line so the itemized fee
  // always reconciles to the total (0 with the derived breakdown).
  const minAdjustment =
    safeBigInt(fees.totalFee) -
    (safeBigInt(fees.solverFee) +
      safeBigInt(fees.venueFee) +
      safeBigInt(fees.routingFee) +
      safeBigInt(fees.priceImpact));

  // Implied rate, read straight off the amounts (no price feed needed). This is
  // the honest "what am I actually getting" number: it exposes a bad conversion
  // even for a token the price feed does not carry, such as USDG. On a stablecoin
  // pair it should sit near 1:1; a material shortfall is flagged.
  const rate = impliedRate(fromAmount, quote.toAmount, fromDecimals, toDecimals);
  const fromChainName = EXTENDED_CHAIN_NAMES[fromChainId];
  const toChainName = EXTENDED_CHAIN_NAMES[toChainId];
  const rateLabel = formatImpliedRate(rate, fromSymbol, toSymbol, fromChainName, toChainName);
  const stableShortfall = stablePairShortfallPct(
    fromSymbol,
    toSymbol,
    fromAmount,
    quote.toAmount,
    fromDecimals,
    toDecimals,
  );
  const rateFlagged = stableShortfall !== null && stableShortfall > STABLE_PAIR_WARN_PCT;

  // Who gets what, only for a SERVED breakdown: the derived fallback is the
  // client's own estimate, and itemizing it under the served Fees row would put
  // two sources in one sum. The rows split the Fees row's own dollar figure by
  // their base-unit amounts (splitUsd), so they add up to it to the cent and no
  // layer is priced on its own. Without a dollar figure every row reads in the
  // fee token instead.
  const splitLayers: { label: string; amount: bigint; impact?: true }[] = [
    { label: `Solver (${formatCostPct(fees.solverFeeBps)})`, amount: safeBigInt(fees.solverFee) },
    { label: `Xochi (${formatCostPct(fees.venueFeeBps)})`, amount: safeBigInt(fees.venueFee) },
    {
      label: `Routing (${formatCostPct(fees.routingFeeBps)})`,
      amount: safeBigInt(fees.routingFee),
    },
    ...(fees.priceImpactBps > 0
      ? [
          {
            label: `Price impact fee (${formatCostPct(fees.priceImpactBps)})`,
            amount: safeBigInt(fees.priceImpact),
            impact: true as const,
          },
        ]
      : []),
    ...(minAdjustment > 0n ? [{ label: "Network minimum top-up", amount: minAdjustment }] : []),
  ];
  const splitDollars = splitUsd(
    feesUsdValue,
    splitLayers.map((layer) => layer.amount),
  );
  const splitRows = splitLayers.map((layer, i) => ({
    ...layer,
    value: splitDollars?.[i] ?? feeAmount(layer.amount.toString()),
  }));
  // What the sender keeps of any price improvement: the complement of the
  // surplus share the fee schedule takes.
  const keepPct = 100 - fees.surplusSharePct;

  // Same-asset cross-chain: never a sub-1 rate. "1 USDC = 0.99 USDC" reads as
  // a bad FX conversion when the 0.01 is really the route's cost, which the
  // exact payout beside the pay amount already shows (deviation D3). A rate
  // line and the market comparison render only for cross-asset pairs.
  const sameAsset = fromSymbol === toSymbol;

  // The headline payout, the figure the user signs for. formatTokenAmount
  // truncates, so the display can never overstate the exact payout.
  const payoutLabel = formatTokenAmount(
    toAmount,
    toDecimals,
    quote.guaranteedToAmount ? toDecimals : payoutDisplayDecimals(toAmount, toDecimals),
  );

  // Gap to market: the only figure here that sees everything given up against
  // spot -- the fees, the solver's pricing spread, and any difference between
  // the solver's price source and the feed.
  //
  // Absent (no live feed price for either leg) means no comparison at all: no
  // line, never a zero, which would read as a free trade.
  //
  // Only a payout BELOW market is stated. A fill at or above the feed is not a
  // fact the feed can vouch for (two price sources a few bps apart), and next
  // to a fees row it reads as a contradiction, so it renders nothing.
  const spotRate = sameAsset ? null : marketRate(fromMarketPrice, toMarketPrice);
  const gapTokens =
    spotRate === null
      ? null
      : marketGapAmount(
          fromAmount,
          quote.toAmount,
          fromDecimals,
          toDecimals,
          fromMarketPrice,
          toMarketPrice,
        );
  const hasGap = !expanded && gapTokens !== null && gapTokens > 0;
  const gapUsdValue = hasGap && toMarketPrice ? gapTokens * toMarketPrice : null;
  const gapUsd = formatUsd(gapUsdValue);
  const marketLabel = formatMarketRate(spotRate, fromSymbol, toSymbol);
  // The market row names how old its reference is: the older of the two
  // prints, since the gap is only as fresh as its stalest input.
  const spotAgeLabel =
    fromLive && toLive
      ? formatPriceAge(
          Math.floor(Date.now() / 1000) - Math.min(fromLive.updatedAt, toLive.updatedAt),
        )
      : null;
  // The drawer's decomposition of the same gap: Fees + Spread = Total, from
  // the same quote and the same figures the gap line shows.
  const gapParts = hasGap
    ? decomposeMarketGap({
        gapPct: priceImpact,
        gapUsd: gapUsdValue,
        feeBps: servedBps,
        feesUsd: feesUsdValue,
      })
    : null;

  // One grade per figure, each from the number it shows. Neither silences the
  // other: they measure different risks (fees and gas against input, versus the
  // gap to market mid), so a normal fee schedule must not mute a badly priced
  // fill. See the costSeverity block in priceImpact.ts.
  const servedSeverity = servedCostSeverity(servedBps);
  const gapSeverity = hasGap ? marketGapSeverity(priceImpact) : "normal";
  // The fees row lives in the drawer because the gap line includes it. With no
  // gap line to carry it (same-asset, or no feed), a GRADED fee stays at rest,
  // labelled as fees and nothing more.
  const feesAlertAtRest = !hasGap && servedBps !== null && servedSeverity !== "normal";

  // Resolve payment method: a deposit route first (the solver's own value is
  // wrong there), then the server value, then permit inference.
  const paymentMethod = resolvePaymentMethod(
    quote.paymentMethod,
    permitType,
    quote.gasless,
    quote.depositAddress,
  );
  const paymentLine = paymentSummary(paymentMethod, Boolean(quote.pullAuthorization), approval);

  // The route and the privacy the order ACTUALLY settles with: a stealth
  // request this quote cannot honour settles public, and says so.
  const routeLabel =
    fromChainId === toChainId ? fromChainName : `${fromChainName} ${GLYPH.flow} ${toChainName}`;
  const payee = sendRecipientLabel ?? swapRecipientLabel ?? (recipientTag && `@${recipientTag}`);
  const privacyLabel =
    recipientTag !== undefined ? "Shielded" : privateConfirmed ? "Stealth" : "Public";

  if (look === "candidate-d") {
    // Only the layers the served breakdown carries, and only those with an
    // amount (D7): nothing is synthesised from the local schedule.
    const servedLines =
      servedBps !== null && quote.feeBreakdown !== undefined
        ? splitRows.filter((row) => row.amount > 0n)
        : [];
    // Classic's own label: the served figure includes network cost.
    const feeTitle = (
      <span className="cd-fit">
        <span>Fee</span>
        <span> (incl. network)</span>
      </span>
    );
    // The stablecoin shortfall, said once: what it is and what to do. Costs are named
    // only where they are the cause: what the check found, or at least half of it.
    const shortfallFromCosts = loss
      ? loss.cause === "costs"
      : servedBps !== null && stableShortfall !== null && servedBps / 100 >= stableShortfall / 2;
    const shortfallAdvice = !rateFlagged
      ? null
      : [
          `You get about ${stableShortfall?.toFixed(1)}% less than you send${
            shortfallFromCosts ? ", mostly network cost." : "."
          }`,
          shortfallFromCosts &&
            // The panel gives the reason alone where the step is not one to take.
            (loss === undefined || loss.line !== loss.reason) &&
            (sendMode ? "Increase it in Send." : "Increase the amount."),
        ]
          .filter(Boolean)
          .join(" ");
    // One line at most above the rows (review round 3 NIT 3: the tallest
    // quote still fits 1280x720), its detail behind an (i):
    // - the gap to market (graded, or plain at rest), its parts, the rate,
    //   the market reference and any shortfall advice in the note;
    // - else, on a same-asset stablecoin pair paying out short, the shortfall
    //   (a cross-asset pair says it on its Rate row).
    // Graded fees with no gap line are marked on the Fee row itself.
    const warnLine = hasGap
      ? {
          graded: gapSeverity !== "normal",
          word: gapSeverity === "severe" ? "High, below market: " : "Below market: ",
          text: formatGapPct(priceImpact),
          more: gapUsd ? ` (${approxUsd(gapUsd)})` : "",
          label: "About the gap to market",
        }
      : rateFlagged && (sameAsset || !rateLabel)
        ? {
            graded: true,
            word: "Payout short: ",
            text: `${stableShortfall?.toFixed(1)}%`,
            more: " under the amount sent",
            label: "About the shortfall",
          }
        : null;
    const warnNote = hasGap ? (
      <>
        <dl className="cd-quote__parts">
          <dt>Fees</dt>
          <dd>{feesLabel}</dd>
          {gapParts?.spread && (
            <>
              <dt>Spread</dt>
              <dd>{gapParts.spread}</dd>
            </>
          )}
          {gapParts && (
            <>
              <dt>Total vs market</dt>
              <dd>{gapParts.total}</dd>
            </>
          )}
          {!sameAsset && rateLabel && (
            <>
              <dt>Rate</dt>
              <dd>{rateLabel}</dd>
            </>
          )}
          {marketLabel && (
            <>
              <dt>Market</dt>
              <dd>
                {marketLabel}
                {spotAgeLabel && ` · ${spotAgeLabel}`}
              </dd>
            </>
          )}
        </dl>
        <p>{MARKET_SOURCE_NOTE}</p>
        {shortfallAdvice !== null && <p>{shortfallAdvice}</p>}
      </>
    ) : (
      <p>{shortfallAdvice}</p>
    );
    const feesGraded = feesAlertAtRest;
    const feeFlag = feesGraded && (
      <>
        <WarnIcon />
        <span className="cd-quote__warn-word">
          {servedSeverity === "severe" ? "High" : "Above usual"}
        </span>
      </>
    );
    // A tag's quote has one line for its cost. A warning (the gap to market, or
    // the flagged rate) has the fee at its end: whole, or as a percentage on a phone.
    const flagsRate = !hasGap && !sameAsset && Boolean(rateLabel) && rateFlagged;
    const foldsFee = recipientTag !== undefined && (warnLine?.graded === true || flagsRate);
    const foldedFeeLabel = (
      <>
        Fee<span className="sr-only"> (incl. network)</span>
      </>
    );
    // 23 characters are what a desktop line has left beside the warning.
    const shortFee = servedBps !== null && (feesLabel?.length ?? 0) > 23;
    const foldedFee = shortFee ? (
      formatCostPct(servedBps)
    ) : (
      <>
        <span className="cd-quote__fee-full">{feesLabel}</span>
        <span
          className="cd-quote__fee-short"
          data-tight={feesGraded && servedSeverity !== "severe" ? "" : undefined}
        >
          {servedBps === null ? feesLabel : formatCostPct(servedBps)}
        </span>
      </>
    );
    const rateNote = (
      <>
        {marketLabel && (
          <p>
            Market: {marketLabel}
            {spotAgeLabel && ` · ${spotAgeLabel}`}
          </p>
        )}
        {marketLabel && <p>{MARKET_SOURCE_NOTE}</p>}
        {shortfallAdvice !== null && <p>{shortfallAdvice}</p>}
        {foldsFee && <p>Fee (incl. network) {feesLabel}</p>}
      </>
    );
    // A blocked swap: why, and what it costs; the rest is behind the one (i).
    if (loss !== undefined) {
      const tagged = recipientTag !== undefined;
      const hasNote = tagged || warnLine !== null || Boolean(rateLabel);
      return (
        <div ref={card} className="quote-details cd-quote">
          {sendMode === "Shielded" && (
            <p className="cd-quote__note cd-quote__privacy">{SHIELDED_DESCRIPTION}</p>
          )}
          <p className="cd-quote__warn cd-quote__loss">
            <WarnIcon />
            <span role="status">
              {/* The main button shows the title. */}
              <span className="sr-only">{loss.title}. </span>
              {loss.line}
            </span>
            {hasNote && (
              <InfoTip
                label={tagged ? "About Shielded" : (warnLine?.label ?? "About the rate")}
                onFocusLost={onFocusLost}
              >
                {tagged && (
                  <p>
                    {SHIELDED_DESCRIPTION} {SHIELDED_ENTRY_NOTE} {ZKMONEY_ARRIVAL_NOTE}
                  </p>
                )}
                {warnLine !== null ? (
                  warnNote
                ) : (
                  <>
                    {rateLabel && <p>{rateLabel}</p>}
                    {rateNote}
                  </>
                )}
              </InfoTip>
            )}
          </p>
          <dl className="cd-quote__rows">
            <div className="cd-quote__row cd-quote__row--fee">
              <dt>{foldsFee ? foldedFeeLabel : feeTitle}</dt>
              <dd>{shortFee ? formatCostPct(servedBps) : feesLabel}</dd>
            </div>
          </dl>
        </div>
      );
    }
    return (
      <div ref={card} className="quote-details cd-quote">
        {/* The To well already shows what the wallet receives: a headline only
            when someone else is paid, and not for a tag, which To names too. */}
        {payee && recipientTag === undefined && (
          <p className="cd-quote__head">{`${payee} receives ${payoutLabel} ${tokenLabel(toSymbol)}`}</p>
        )}
        {/* Trade says this under Shielded; Transfer has no such line. */}
        {sendMode === "Shielded" && (
          <p className="cd-quote__note cd-quote__privacy">{SHIELDED_DESCRIPTION}</p>
        )}
        {recipientTag !== undefined && (
          <p className="cd-quote__gap">
            <span>{ZKMONEY_ARRIVAL_NOTE}</span>
            <InfoTip label="About Shielded" onFocusLost={onFocusLost}>
              <p>
                {SHIELDED_DESCRIPTION} {SHIELDED_ENTRY_NOTE}
              </p>
              {/* The one (i) of a tag's quote: two, a line apart, take each other's taps. */}
              {warnLine?.graded && warnNote}
              {!hasGap && !sameAsset && rateLabel && (rateFlagged ? rateNote : <p>{rateLabel}</p>)}
              {warnLine !== null && !warnLine.graded && (
                <p>
                  {warnLine.word}
                  {warnLine.text}
                  {warnLine.more}
                </p>
              )}
            </InfoTip>
          </p>
        )}
        {/* "New Stealth address" on the To card says this for one's own. */}
        {(settlementState === "blocked" || (settlementState === "private" && swapRecipientLabel)) &&
          sendMode === undefined && (
            <p className={`cd-quote__note cd-quote__note--${settlementState}`}>{settlementDesc}</p>
          )}

        {warnLine !== null && (recipientTag === undefined || warnLine.graded) && (
          <p className={warnLine.graded ? "cd-quote__warn" : "cd-quote__gap"}>
            {warnLine.graded && <WarnIcon />}
            <span className="cd-fit">
              <span>
                <span className="cd-quote__warn-word">{warnLine.word}</span>
                {warnLine.text}
              </span>
              {warnLine.more && <span>{warnLine.more}</span>}
            </span>
            {recipientTag === undefined && (
              <InfoTip label={warnLine.label} onFocusLost={onFocusLost}>
                {warnNote}
              </InfoTip>
            )}
            {foldsFee && (
              <span className="cd-quote__warn-fee">
                {foldedFeeLabel} {foldedFee}
              </span>
            )}
          </p>
        )}

        <dl className="cd-quote__rows">
          {!foldsFee && (
            <div className="cd-quote__row cd-quote__row--fee">
              <dt>
                {feeTitle}
                {/* Who the fee pays: the served layers, in the (i)'s note, so
                  the card never grows for them. */}
                {servedLines.length > 0 && (
                  <>
                    {" "}
                    <InfoTip label="Fee breakdown" onFocusLost={onFocusLost}>
                      <dl>
                        {servedLines.map((row) => (
                          <Fragment key={row.label}>
                            <dt>{row.label}</dt>
                            <dd>{row.value}</dd>
                          </Fragment>
                        ))}
                      </dl>
                      {keepPct > 0 && keepPct < 100 && (
                        <p>You keep {keepPct}% of any price improvement.</p>
                      )}
                    </InfoTip>
                  </>
                )}
              </dt>
              <dd className={feesGraded ? "cd-quote__graded" : undefined}>
                {feeFlag}
                {feesLabel}
              </dd>
            </div>
          )}
          {/* A tag's flagged rate shares its line with the fee it folds, whose own
              flag stays in sight. */}
          {foldsFee && !hasGap && (
            <div className="cd-quote__row cd-quote__row--fee cd-quote__row--pair">
              <dt>{foldedFeeLabel}</dt>
              <dd className={feesGraded ? "cd-quote__graded" : undefined}>
                {feeFlag}
                {foldedFee}
              </dd>
              <dt className="sr-only">Exchange Rate</dt>
              <dd className="cd-quote__graded cd-quote__pair-rate">
                <WarnIcon />
                {rateLabel}
              </dd>
            </div>
          )}
          {/* The rate, when there is no gap line to carry it: a cross-asset
              order at or above market, or with no live feed. A stablecoin
              shortfall is flagged here, its advice behind the (i). */}
          {!hasGap && !sameAsset && rateLabel && recipientTag === undefined && (
            <div className="cd-quote__row">
              <dt>
                <span className="cd-fit">
                  <span />
                  <span>Exchange Rate</span>
                </span>
              </dt>
              <dd className={rateFlagged ? "cd-quote__graded" : undefined}>
                {rateFlagged && <WarnIcon />}
                {rateLabel}
                {(marketLabel || shortfallAdvice !== null) && (
                  <InfoTip label="About the rate" onFocusLost={onFocusLost}>
                    {rateNote}
                  </InfoTip>
                )}
              </dd>
            </div>
          )}
          {/* No Route row: the two sides name their networks and the
              segments the mode. */}
          {(() => {
            const words = paymentWords(paymentMethod, Boolean(quote.pullAuthorization), approval);
            return (
              // Plain "Gasless" (nothing to approve) is the row no width shows (swap.css).
              <div
                className="cd-quote__row cd-quote__row--payment"
                data-routine={words === "Gasless" ? "" : undefined}
              >
                <dt>Payment</dt>
                <dd>{words}</dd>
              </div>
            );
          })()}
        </dl>

        {showTierLever && nextTier && leverSavingsLabel && (
          <p className="cd-quote__note">
            {nextTier.name} tier (score {nextTier.min}+): {approxUsd(leverSavingsLabel)} less
          </p>
        )}
        {refresh && (
          <span className="quote-countdown" role="timer" aria-label={refresh.spoken}>
            {refresh.text}
          </span>
        )}
      </div>
    );
  }

  const blameCosts = (() => {
    if (loss) return loss.cause === "costs";
    if (!sendMode) return true;
    if (!rateFlagged || servedBps === null) return false;
    // Compare both amounts at the same scale, preserving exact ties and fractional bps.
    const paid = safeBigInt(fromAmount) * 10n ** BigInt(toDecimals);
    const received = safeBigInt(quote.toAmount) * 10n ** BigInt(fromDecimals);
    const [bps, scale] = decimalRatio(servedBps);
    return 2n * bps * paid > (paid - received) * 10_000n * scale;
  })();

  // Use the held quote on both sides when the fee breakdown replaces the fields.
  const sendPromise = sendMode && quote.quoteKind !== "preview" && !quote.guaranteedToAmount;
  const sendPayout = `${payoutLabel} ${tokenLabel(toSymbol)}${sendMode === "Shielded" ? " on zk.money" : ""}`;

  return (
    <div className="quote-details" data-summary={sendPromise && feeOpen ? "" : undefined}>
      {/* The payout and the failure outcome in one sentence. "Exactly" is the
          payout contract (exact-output-or-revert with atomic refund; float
          payout pays the stored amount), so there is no floor to show. The
          timer is a role="timer" (aria-live off), so its per-second tick never
          floods the screen-reader queue. */}
      <div className="quote-headline">
        <p className="quote-headline__main">
          {sendPromise ? (
            <>
              {feeOpen && (
                <span className="send-payin">
                  {formatTokenAmount(safeBigInt(fromAmount), fromDecimals, fromDecimals)}{" "}
                  {tokenLabel(fromSymbol)} →{" "}
                </span>
              )}
              <span>{sendPayout},</span> <span>or a full refund.</span>
            </>
          ) : quote.quoteKind === "preview" ? (
            `Indicative payout ${payoutLabel} ${tokenLabel(toSymbol)}`
          ) : quote.guaranteedToAmount ? (
            `Minimum payout ${payoutLabel} ${tokenLabel(toSymbol)}`
          ) : payee ? (
            `${payee} receives ${payoutLabel} ${tokenLabel(toSymbol)}, or a full refund.`
          ) : (
            payoutHeadline(`${payoutLabel} ${tokenLabel(toSymbol)}`)
          )}
        </p>
        {refresh && (
          <span className="quote-countdown" role="timer" aria-label={refresh.spoken}>
            {refresh.text}
          </span>
        )}
      </div>
      {recipientTag !== undefined && (
        <>
          {!sendMode && (
            <p className="quote-meta">
              {SHIELDED_DESCRIPTION}
              <span className="shielded-deposit-note">{SHIELDED_ENTRY_NOTE}</span>
            </p>
          )}
          <p className="quote-meta">{ZKMONEY_ARRIVAL_NOTE}</p>
        </>
      )}

      {quote.routeCostBps !== undefined && (
        <p className="quote-meta">Route cost {formatCostPct(quote.routeCostBps)}</p>
      )}
      <MarketImpact bps={quote.marketImpactBps} />
      {hasGap && (
        <p className={`quote-gap ${gapSeverity === "normal" ? "" : gapSeverity}`}>
          <SeverityMark severity={gapSeverity} />
          {formatGapPct(priceImpact)} below market{gapUsd ? ` (${approxUsd(gapUsd)})` : ""}
        </p>
      )}

      {feesAlertAtRest && (
        <p className={`quote-gap ${servedSeverity}`}>
          <SeverityMark severity={servedSeverity} />
          Fees {feesLabel}
        </p>
      )}

      {/* Settlement confirmation: only when it adds something the toggle does not
          already say -- the quote confirms private settlement, or stealth was
          requested but this route can only settle public. */}
      {sendMode === "Shielded" ? null : sendMode === "Stealth" ? (
        privateConfirmed && <p className="quote-meta">One-time destination</p>
      ) : (
        <>
          {settlementState !== "public" && (
            <div className={`quote-settlement quote-settlement--${settlementState}`}>
              <p className="quote-settlement__desc">{settlementDesc}</p>
            </div>
          )}
          <p className={`quote-meta quote-route ${sameAsset && rateFlagged ? "warning" : ""}`}>
            {sameAsset && rateFlagged && "! "}
            <span>{routeLabel}</span> <span>{privacyLabel}</span>
          </p>
        </>
      )}

      {/* Gas state and what the wallet will ask for, per payment method. */}
      <p
        className={`quote-meta quote-payment ${paysNoGas(paymentMethod, approval) ? "quote-meta--gasless" : ""}`}
      >
        {sendMode && paymentMethod === "approval"
          ? paymentWords(paymentMethod, Boolean(quote.pullAuthorization), approval)
          : paymentLine}
      </p>

      {/* The rate line is the drawer toggle. Cross-asset pairs show the implied
          rate, computed from the amounts alone so it survives a missing price
          feed; same-asset routes print no rate at all (D3). */}
      <button
        type="button"
        className={`quote-row quote-fee-toggle ${rateFlagged ? "warning" : ""}`}
        onClick={() => setFeeOpen((v) => !v)}
        aria-expanded={feeOpen}
        aria-controls="quote-fee-layers"
      >
        <span className="quote-fee-toggle__label">
          {!sameAsset && rateLabel ? (
            <>
              {rateFlagged && "! "}
              {sendMode ? <span aria-hidden="true">{rateLabel}</span> : rateLabel}
              <span className="sr-only">{sendMode && rateLabel}, cost details</span>
            </>
          ) : (
            "Cost details"
          )}
        </span>
        {sendMode && " "}
        {sendMode && (
          <span className="send-fee">
            Fee <span className="sr-only">(incl. network)</span>{" "}
            {feeOpen && !feesAlertAtRest && <SeverityMark severity={servedSeverity} />}
            {feesLabel}
          </span>
        )}
        <span
          className={`quote-fee-toggle__more ${feeOpen ? "quote-fee-toggle__more--open" : ""}`}
          aria-hidden="true"
        >
          {GLYPH.more}
        </span>
      </button>
      {rateFlagged && (
        <p className="quote-rate-flag">
          You get about {stableShortfall?.toFixed(1)}% less than you send
          {!blameCosts
            ? "."
            : `, mostly network cost. ${sendMode ? "Increase it in Send." : "Increase the amount."}`}
        </p>
      )}

      <div className="quote-fee-layers" id="quote-fee-layers" hidden={!feeOpen}>
        {!sendMode && (
          <div
            className={`quote-row quote-row--fee-total ${feesAlertAtRest ? "" : servedSeverity}`}
          >
            <span className="quote-row-label">Fees (incl. network)</span>
            <span className="quote-row-value">
              {!feesAlertAtRest && <SeverityMark severity={servedSeverity} />}
              {feesLabel}
            </span>
          </div>
        )}
        {gapParts?.spread && (
          <div className="quote-row">
            <span className="quote-row-label">Spread</span>
            <span className="quote-row-value">{gapParts.spread}</span>
          </div>
        )}
        {gapParts && (!sendMode || gapParts.total !== feesLabel) && (
          <div className="quote-row quote-row--gap-total">
            <span className="quote-row-label">Total vs market</span>
            <span className="quote-row-value">{gapParts.total}</span>
          </div>
        )}

        {/* The reference the gap compares against, with how old it is. The
            oracle mark names the source as an accessible image. */}
        {marketLabel && (
          <div className="quote-row quote-row--market">
            <span className="quote-row-label">Market</span>
            <span className="quote-row-value quote-row-value--muted">
              {marketLabel}
              {spotAgeLabel && <small> {spotAgeLabel}</small>}{" "}
              <span
                className="quote-source"
                role="img"
                title={MARKET_SOURCE_NOTE}
                aria-label={MARKET_SOURCE_NOTE}
              >
                <img
                  className="quote-oracle-icon"
                  src={defiLlamaIcon}
                  alt=""
                  width={12}
                  height={12}
                />
              </span>
            </span>
          </div>
        )}

        {/* Anatomy only for a served total: an unknown total must not itemize
            into confident-looking layers. */}
        {servedBps !== null && quote.feeBreakdown !== undefined && (
          <div className="quote-fee-split" id="quote-fee-split">
            {!sendMode && <p className="quote-fee-split__title">Fee split</p>}
            {splitRows.map((row) => (
              <div
                key={row.label}
                className={`quote-row quote-row--layer${row.impact ? " quote-row--impact warning" : ""}`}
              >
                <span className="quote-row-label">{row.label}</span>
                <span className={`quote-row-value${row.impact ? "" : " quote-row-value--muted"}`}>
                  {row.value}
                </span>
              </div>
            ))}
          </div>
        )}

        {keepPct > 0 && keepPct < 100 && (
          <p className="quote-fee-note">You keep {keepPct}% of any price improvement.</p>
        )}

        {/* What trust is worth, in money, at the moment the fee is on screen.
            Trust is the fee dial, and a dial nobody can see is not one. */}
        {showTierLever && nextTier && leverSavingsLabel && (
          <p className="quote-tier-lever">
            {nextTier.name} tier (score {nextTier.min}+): {approxUsd(leverSavingsLabel)} less
          </p>
        )}
      </div>
    </div>
  );
}
