import type { HostCantonRecipient } from "@xochi/widget-lib";
/**
 * useSwapPanel
 *
 * View-model hook for SwapPanel: one flat object the (thin) SwapPanel component
 * renders, so the component is JSX-only and this side is logic-only.
 *
 * As of DEBT-014 step 3 this file is a COMPOSITION, not the logic. The 1666-line
 * single closure it used to be held twenty `useState`s in one scope, which meant
 * any reader had to hold all of them to change one. It is now four focused hooks
 * called in strict dependency order, each taking the previous ones' outputs as
 * explicit arguments:
 *
 *   useSwapRoute         chains, tokens, direction, route viability
 *   useSettlementGating  settlement mode, privacy gating, addresses, the quote
 *   useSwapAmount        amount entry, balances, payout, bounds
 *   useSwapFlow          submission, the flow modal, resume, the CTA
 *
 * The public view-model stays flat: flow actions are forwarded explicitly so
 * SwapPanel remains JSX-only and never reaches into a child hook.
 *
 * What stays here is what genuinely belongs to no single group: the wallet
 * facts, the trust score, the recipient selection, the help disclosure, and
 * the two cells more than one group reads (`flowOpen`, `resumed` -- see below).
 * Plus the cross-group wiring: the four `on*` transitions a leg change owes the
 * groups downstream of the route, and the one effect whose trigger and whose
 * target sit in different groups.
 */

import {
  classifyRecipientInput,
  resolveRecipient,
  type ResolvedRecipient,
} from "../../lib/recipient/index.js";
import { useRecipientDeps, useSendRecipient } from "../send/useSendRecipient.js";
import { recipientIssue, recipientLabel } from "./RecipientSheet.js";
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from "react";
import { useAccount } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useTrustScore } from "../../hooks/useTrustScore.js";
import { DEFAULT_SLIPPAGE_BPS, routeOrderMaximum } from "@xochi/client";
import { listedTokenInfo } from "../../lib/tokenInfo.js";
import type { ResumedSwap } from "./resumeSwap.js";
import { flipCarry, legKey, type AmountEntry, type EntryPayout } from "./flipCarry.js";
import type { SettlementType } from "../../types/index.js";
import { useSwapRoute } from "./useSwapRoute.js";
import { useSettlementGating } from "./useSettlementGating.js";
import { useSwapAmount } from "./useSwapAmount.js";
import { useSwapFlow, type SwapPrefill } from "./useSwapFlow.js";
import { useEmbedDefaults } from "./useEmbedDefaults.js";
import { TIMEOUTS } from "../../config.js";
import {
  policyHolds,
  sameEmbedDefaults,
  type EmbedDefaults,
  type EmbedPolicy,
} from "./embedParams.js";

export type { SwapPrefill } from "./useSwapFlow.js";

export function useSwapPanel(
  prefill: SwapPrefill | null | undefined,
  /** Fired once when a stealth swap settles, so the receive panel can auto-scan. */
  onStealthSettled?: () => void,
  sendRecipient?: ResolvedRecipient,
  hostCantonRecipient: HostCantonRecipient | null = null,
  preferStealthByDefault = false,
  enableHighFeeAcknowledgement = false,
  quotesSuspended = false,
) {
  // The wallet's ACTUAL chain, from the connection. Not `useChainId()`: wagmi
  // does not sync a connector chain it has no config for, so on an unlisted
  // network (Metatarz's 31337) that keeps the last configured chain and the
  // wrong-chain gate below would pass (xochi#539). Undefined = no connection.
  const { isConnected, address, chainId: connectedChainId, connector } = useAccount();
  const { openConnectModal } = useConnectModal();

  // Effective score (0 while trust economics is off), used for quote fees.
  const { trustScore } = useTrustScore();

  const [swapRecipient, setSwapRecipient] = useState<ResolvedRecipient | null>(null);
  const [stealthSelectionRevision, setStealthSelectionRevision] = useState(0);
  const [recipientRetry, setRecipientRetry] = useState<SwapPrefill["swapRecipientRetry"]>();
  const recipientDeps = useRecipientDeps();
  const [zkMoneyDraft, setZkMoneyDraft] = useState<{ value: string; revision: number } | null>(
    null,
  );
  const zkMoneyRevision = useRef(0);
  const [recipientRetryFailed, setRecipientRetryFailed] = useState(false);
  const restoreSwapRecipient = useCallback((retry: SwapPrefill["swapRecipientRetry"]) => {
    setRecipientRetryFailed(false);
    setRecipientRetry(retry);
  }, []);
  const [showExplainer, setShowExplainer] = useState(false);

  // Read by three groups, so it is held here rather than by the flow group that
  // opens and closes it: it makes the quote refresh silent (`paused` in the
  // settlement hook, which owns useIntent), it suppresses the input-driven re-quote in the
  // amount hook, and it gates the resume effect in the flow hook.
  const [flowOpen, setFlowOpen] = useState(false);

  // The RESUMED swap, if any: its intent id and the payout its record captured
  // at submit time. A resumed intent carries no quote (the served one is gone and
  // is never synthesized), so this is the only source for the modal's "you
  // receive" line. Null for any ordinary swap, where the live quote answers.
  //
  // Keyed BY INTENT ID, not held as a bare amount. A bare amount outlives the
  // swap it belongs to: it was cleared in exactly one place (the terminal branch
  // of handleCloseFlow), every resumable status is non-terminal, and the payout
  // fallback fires whenever there is no quote -- which is the state after any
  // reset. So a stale figure rendered as a live "You receive" beside a pair that
  // was never quoted, and got reformatted with a new token's decimals on a leg
  // change. Pairing it with the id means it stops applying the moment the intent
  // does, with no cleanup call to forget. See xochi#339 and #389.
  //
  const [resumed, setResumed] = useState<ResumedSwap | null>(null);

  // Opening route and mode resolve against capabilities; explicit URL choices
  // remain distinct from automatic privacy defaults.
  const embed = useEmbedDefaults();

  // The host's locks and allow-lists (xochi-widget#39), from the same resolved
  // parameters: the seed until the matrix first answers, then that settled
  // answer, pinned (set by the one-shot settle effect below) so a later matrix
  // change cannot move a lock mid-session.
  const [pinnedSettled, setPinnedSettled] = useState<EmbedDefaults | null>(null);
  const opened = pinnedSettled ?? embed.seed;
  const policy: EmbedPolicy = opened;
  const amountLocked = policy.locks.includes("amount");

  // A Retry from Activity restores a past order wholesale. One that a lock or
  // an allow-list would refuse is not applied: the panel starts over as the host
  // set it (below). A locked amount refuses every retry, since a retry restores
  // its amount. A refused Retry is discarded for good: its nonce is remembered,
  // so the policy settling later (seed to matrix answer) cannot admit it then.
  const refusedNonce = useRef<number | null>(null);
  const admittedPrefill = useMemo(() => {
    if (!prefill) return prefill;
    if (refusedNonce.current === prefill.nonce) return null;
    const fromToken = listedTokenInfo(prefill.fromToken, prefill.fromChainId);
    const toToken = listedTokenInfo(prefill.toToken, prefill.toChainId);
    if (!fromToken || !toToken) {
      refusedNonce.current = prefill.nonce;
      return null;
    }
    const legs = {
      fromChainId: prefill.fromChainId,
      toChainId: prefill.toChainId,
      fromSymbol: fromToken.symbol,
      toSymbol: toToken.symbol,
    };
    if (policyHolds(opened, legs, null)) return prefill;
    refusedNonce.current = prefill.nonce;
    return null;
  }, [prefill, opened]);
  const routeEdited = useRef(false);

  // The route group is constructed FIRST -- every other group is denominated in
  // its legs -- but a leg change invalidates state those later groups own. Each
  // callback below is that debt, paid explicitly. They run from event handlers,
  // never during render, so the consts they close over are initialized by the
  // time they are called.
  // The amount as the user entered it (typed, preset, restored), with the leg
  // it was entered on: the pay leg, or the receive leg for a receive amount
  // (item 404). A flip writes the fields without moving this, so the number
  // stays with its token on every press. `enteredPayout` is the last payout
  // quoted for a pay entry, the exact-input stand-in when the entered token
  // moves to a receive side whose route does not serve exact-output.
  const entered = useRef<AmountEntry | null>(null);
  const enteredPayout = useRef<EntryPayout | null>(null);
  const flipWrite = useRef<string | null>(null);

  const route = useSwapRoute({
    initial: embed.seed,
    policy,
    onOriginChange: () => {
      routeEdited.current = true;
      amounts.setAmount("");
      gating.intent.reset();
    },
    onDestinationChainChange: () => {
      routeEdited.current = true;
      setZkMoneyDraft(null);
      gating.clearRecipient();
      gating.intent.reset();
    },
    onDestinationTokenChange: () => {
      routeEdited.current = true;
      setZkMoneyDraft(null);
      gating.intent.reset();
    },
    onFlip: (nextFromToken, nextFromChainId) => {
      routeEdited.current = true;
      // A flip re-denominates from the amount the user ENTERED, never from the
      // last quote's output: feeding each output back in as the next input
      // compounded the fees, and every flip quoted a little less. The entry
      // keeps its token: moved to the pay side it is the input verbatim; moved
      // to the receive side it is the payout verbatim, quoted exact-output
      // where the new route serves it, else the exact-input stand-in below.
      const fromKey = legKey(route.fromChainId, route.fromToken);
      const carriedAmount = flipCarry({
        entry: entered.current,
        payout: enteredPayout.current,
        fromKey,
        nextFromKey: legKey(nextFromChainId, nextFromToken),
        fromDecimals: route.fromToken.decimals,
        nextFromDecimals: nextFromToken.decimals,
        quote: gating.intent.quote,
        quotedFromAmount: gating.intent.quotedFromAmount,
      });
      enteredPayout.current = carriedAmount.payout;
      const entry = entered.current;
      // Marks the carried text as a flip write, never an entry. On the receive
      // anchor it lands only if the route turns out not to serve exact-output
      // (the fallback); the entry-tracking effect consumes or clears it.
      flipWrite.current = carriedAmount.text;
      if (entry !== null && entry.key === fromKey) {
        amounts.anchorReceive(entry.text, carriedAmount.text);
      } else {
        amounts.setAmount(carriedAmount.text);
      }
      // Both leg-scoped inputs go, for the same reason. The recipient belongs to
      // the old destination; the refund address belongs to the old ORIGIN and is
      // origin-chain-VM-shaped (base58 on Tron, hex on EVM), so after a flip that
      // crosses VMs it is not merely stale, it is unspendable. Leaving it made the
      // panel fail its own `refundAddressError` check on a value the user never
      // typed for this route.
      gating.clearRecipient();
      setSwapRecipient(null);
      gating.clearRefund();
      gating.intent.reset();
    },
  });

  const editableZkMoney = route.zkMoneyDestination && !sendRecipient;
  const tagInput = editableZkMoney ? (zkMoneyDraft?.value.trim() ?? "") : "";
  // The field only accepts zk.money input. Never run other name or address
  // lookups for text entered here. A bare word is a tag here.
  const isTag = classifyRecipientInput(tagInput, "zkmoney") === "zkmoney";
  const tagLookup = useSendRecipient(
    isTag ? tagInput : "",
    route.toChainId,
    zkMoneyDraft?.revision,
    "zkmoney",
  );
  const resolvedTag = tagLookup.status === "resolved" ? tagLookup.recipient : null;
  useLayoutEffect(() => {
    // Preserve the usual settlement safeguards when leaving zk.money with
    // a selected recipient, just as when the recipient came from the sheet.
    if (editableZkMoney && zkMoneyDraft) setSwapRecipient(resolvedTag);
  }, [editableZkMoney, zkMoneyDraft, resolvedTag]);

  // Read by the failure report at the failing step; written after the amount group.
  const [diagnostics] = useState<{ usd: number | null }>(() => ({ usd: null }));
  // An executable Stealth quote from a deposit origin can itself allocate
  // a route. After any edit, hold pricing as well as review until a new click.
  // Observe edits at the writer so even a batched edit and undo revoke consent.
  const [setup, setSetup] = useState<"idle" | "edited" | { scope: object; ready: boolean }>("idle");
  // An armed (not yet confirmed) Stealth setup: see `armStealthSetup` below.
  const [armed, setArmed] = useState<{ scope: object; at: number } | null>(null);
  const onAmountEdit = useCallback(() => {
    setArmed(null);
    setSetup((current) => (typeof current === "object" ? "edited" : current));
  }, []);
  const gating = useSettlementGating({
    holdStealthQuote: setup === "edited",
    hostCantonRecipient,
    fromChainId: route.fromChainId,
    toChainId: route.toChainId,
    fromTokenAddress: route.expandedRoute?.fromAssetId ?? route.fromToken.address,
    toTokenAddress: route.expandedRoute?.toAssetId ?? route.toToken.address,
    expandedRoute: route.expandedRoute,
    capabilities: route.capabilities,
    routePrivacyModes: route.selectedPrivacyModes,
    stealthDestinationChainIds: route.stealthDestinationChainIds,
    capabilityState: route.capabilityState,
    capabilitiesFetching: route.capabilitiesFetching,
    capabilitiesLoading: route.capabilitiesLoading,
    isNonEvmDest: route.isNonEvmDest,
    isNonEvmOrigin: route.isNonEvmOrigin,
    zkMoneyDestination: route.zkMoneyDestination,
    isConnected,
    address,
    trustScore,
    slippageBps: DEFAULT_SLIPPAGE_BPS,
    swapRecipient: sendRecipient
      ? null
      : editableZkMoney && zkMoneyDraft
        ? resolvedTag
        : swapRecipient,
    flowOpen,
    onStealthSettled,
    initialSettlement: embed.settlementPreference,
    preferStealthByDefault,
    enableHighFeeAcknowledgement,
    quotesSuspended,
    openingSettled: pinnedSettled !== null,
    codes: embed.codes,
    diagnostics,
  });

  const destinationPickerMode: "public" | "stealth" =
    gating.settlement === "stealth" ? "stealth" : "public";
  const stealthDestinations = route.liveStealthDestinations;
  const stealthDestinationGuidance =
    destinationPickerMode === "stealth"
      ? {
          status: stealthDestinations.status,
          chainIds: stealthDestinations.chainIds,
          selectedPairSupported: stealthDestinations.selectedPairSupported,
        }
      : null;
  // Before Stealth is selected, name the networks its picker would offer for
  // this source: the same exact-route, trust and policy projection, live only.
  const stealthHintChainIds =
    destinationPickerMode === "public" && stealthDestinations.status === "live"
      ? stealthDestinations.chainIds
      : [];
  const destinationHandlers = useRef({
    mode: destinationPickerMode,
    chainChange: route.handleToChainChange,
    tokenChange: route.handleToTokenChange,
  });
  destinationHandlers.current = {
    mode: destinationPickerMode,
    chainChange:
      destinationPickerMode === "stealth"
        ? stealthDestinations.handleChainChange
        : route.handleToChainChange,
    tokenChange:
      destinationPickerMode === "stealth"
        ? stealthDestinations.handleTokenChange
        : route.handleToTokenChange,
  };
  const handleToChainChange: typeof route.handleToChainChange = (chainId) => {
    const current = destinationHandlers.current;
    if (current.mode === destinationPickerMode) current.chainChange(chainId);
  };
  const handleToTokenChange: typeof route.handleToTokenChange = (token) => {
    const current = destinationHandlers.current;
    if (current.mode === destinationPickerMode) current.tokenChange(token);
  };
  const originHandlers = useRef({
    mode: destinationPickerMode,
    chainChange: route.handleFromChainChange,
    tokenChange: route.handleFromTokenChange,
  });
  originHandlers.current = {
    mode: destinationPickerMode,
    chainChange:
      destinationPickerMode === "stealth"
        ? route.stealthOrigins.handleChainChange
        : route.handleFromChainChange,
    tokenChange:
      destinationPickerMode === "stealth"
        ? route.stealthOrigins.handleTokenChange
        : route.handleFromTokenChange,
  };
  const handleFromChainChange: typeof route.handleFromChainChange = (chainId) => {
    const current = originHandlers.current;
    if (current.mode === destinationPickerMode) current.chainChange(chainId);
  };
  const handleFromTokenChange: typeof route.handleFromTokenChange = (token) => {
    const current = originHandlers.current;
    if (current.mode === destinationPickerMode) current.tokenChange(token);
  };

  const amounts = useSwapAmount({
    fromChainId: route.fromChainId,
    toChainId: route.toChainId,
    fromToken: route.fromToken,
    toToken: route.toToken,
    capabilities: route.capabilities,
    routeBlocked: route.routeBlocked,
    isNonEvmDest: route.isNonEvmDest,
    intent: gating.intent,
    resumed,
    payoutAddress: gating.payoutAddress,
    stealthSelectionRevision,
    onAmountEdit,
    recipientInvalid: gating.recipientInvalid || recipientRetry !== undefined,
    isConnected,
    connectedChainId,
    flowOpen,
    initialAmount: embed.seed.amount,
    amountLocked,
    exactOutputAvailable: route.exactOutputAvailable,
    maximumUsd: routeOrderMaximum(route.capabilities, {
      origin: { chainId: route.fromChainId, token: route.fromToken.symbol },
      destination: route.zkMoneyDestination
        ? { kind: "zk_money", token: route.toToken.symbol }
        : { kind: "chain", chainId: route.toChainId, token: route.toToken.symbol },
    }),
  });

  const fromLegKey = legKey(route.fromChainId, route.fromToken);
  const toLegKey = legKey(route.toChainId, route.toToken);
  useEffect(() => {
    if (amounts.anchor === "receive") {
      // A receive entry; the pay field is the quote's answer, never an entry.
      // A flip write is spent once the receive anchor holds (exact-output
      // served): a later pay entry of the same text is a real entry.
      if (amounts.receiveEditable) flipWrite.current = null;
      const text = amounts.receiveAmount;
      if (entered.current?.key === toLegKey && entered.current.text === text) return;
      entered.current = text.trim() === "" ? null : { key: toLegKey, text };
      enteredPayout.current = null;
      return;
    }
    if (flipWrite.current !== null && flipWrite.current === amounts.amount) {
      flipWrite.current = null;
      return;
    }
    flipWrite.current = null;
    if (entered.current?.key === fromLegKey && entered.current.text === amounts.amount) return;
    entered.current =
      amounts.amount.trim() === "" ? null : { key: fromLegKey, text: amounts.amount };
    enteredPayout.current = null;
  }, [amounts.amount, amounts.anchor, amounts.receiveAmount, fromLegKey, toLegKey]);
  useEffect(() => {
    diagnostics.usd = amounts.liveUsd;
  }, [diagnostics, amounts.liveUsd]);

  const setZkMoneyInput = useCallback(
    (value: string) => {
      restoreSwapRecipient(undefined);
      gating.clearRecipient();
      gating.intent.reset();
      setSwapRecipient(null);
      setZkMoneyDraft({ value, revision: ++zkMoneyRevision.current });
    },
    [restoreSwapRecipient, gating.clearRecipient, gating.intent.reset],
  );

  const zkMoneyInput = zkMoneyDraft?.value ?? (gating.zkMoneyTag ? `@${gating.zkMoneyTag}` : "");
  const zkMoneyLookupPending = tagLookup.status === "looking";
  const zkMoneyTagNotFound = tagLookup.status === "not_found";
  const zkMoneyInputError =
    tagInput && !isTag
      ? "Enter a zk.money @tag or link."
      : tagLookup.status === "unavailable"
        ? "zk.money lookup unavailable."
        : zkMoneyTagNotFound
          ? "zk.money tag not found. Check the spelling."
          : tagLookup.status === "invalid"
            ? tagLookup.reason
            : null;

  const { clearRecipient } = gating;
  const clearSwapRecipient = useCallback(() => {
    clearRecipient();
    setZkMoneyDraft(null);
    setSwapRecipient(null);
  }, [clearRecipient]);

  const mode = route.zkMoneyDestination ? "shielded" : gating.settlement;
  const swapPayee =
    !sendRecipient &&
    !route.isNonEvmDest &&
    swapRecipient &&
    !(
      mode === "public" &&
      address &&
      swapRecipient.address?.toLowerCase() === address.toLowerCase()
    )
      ? route.zkMoneyDestination && gating.zkMoneyTag
        ? `@${gating.zkMoneyTag}`
        : (swapRecipient.name ?? recipientLabel(swapRecipient.input))
      : undefined;
  // The resolver returns zk.money aliases without their prefix.
  const swapRecipientRetryInput =
    swapRecipient?.kind === "zkmoney" && swapRecipient.shieldedAlias
      ? `@${swapRecipient.shieldedAlias}`
      : swapRecipient?.kind === "ens" ||
          swapRecipient?.kind === "gns" ||
          swapRecipient?.kind === "wns"
        ? swapRecipient.input
        : undefined;

  useEffect(() => {
    if (!recipientRetry || recipientRetryFailed) return;
    if (editableZkMoney) {
      setZkMoneyInput(recipientRetry.input ?? "");
      return;
    }
    const { input } = recipientRetry;
    if (!input || !recipientDeps) {
      setRecipientRetryFailed(true);
      return;
    }
    const controller = new AbortController();
    void resolveRecipient(input, recipientDeps, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.status === "resolved" && !recipientIssue(result.recipient, mode)) {
        setSwapRecipient(result.recipient);
        setRecipientRetry(undefined);
      } else {
        setRecipientRetryFailed(true);
      }
    });
    return () => controller.abort();
  }, [
    recipientRetry,
    recipientRetryFailed,
    recipientDeps,
    mode,
    address,
    editableZkMoney,
    setZkMoneyInput,
  ]);

  const flow = useSwapFlow({
    prefill: admittedPrefill,
    sendRecipient,
    intent: gating.intent,
    isConnected,
    address,
    connectedChainId,
    fromChainId: route.fromChainId,
    toChainId: route.toChainId,
    fromToken: route.fromToken,
    toToken: route.toToken,
    routeCheck: route.routeCheck,
    expandedRoute: route.expandedRoute,
    applyRoute: route.applyRoute,
    amount: amounts.amount,
    amountBigInt: amounts.amountBigInt,
    sliding: amounts.sliding,
    slideAsks: amounts.slideAsks,
    insufficientBalance: amounts.insufficientBalance,
    currentBalance: amounts.currentBalance,
    balanceFills: amounts.slider.high > 0n,
    routeMaxOffered: amounts.amountCapGuidance !== null,
    excessiveSlippage: amounts.excessiveSlippage,
    lossCopy: amounts.lossCopy,
    orderOutOfBounds: amounts.orderOutOfBounds,
    setAmount: amounts.setAmount,
    anchorReceive: amounts.anchorReceive,
    settlement: gating.settlement,
    settlementFix: gating.settlementFix,
    destination: gating.destination,
    hostRecipientCurrent: gating.hostRecipientCurrent,
    recipientMissing: gating.recipientMissing || recipientRetry !== undefined,
    recipientInvalid: gating.recipientInvalid || recipientRetry !== undefined,
    restoreSettlement: gating.restoreSettlement,
    clearRecipient: clearSwapRecipient,
    restoreSwapRecipient,
    swapRecipientRetryInput,
    swapRecipientLabel: swapPayee,
    swapRecipient: swapPayee ? swapRecipient : undefined,
    restoreRecipientTag: gating.setRecipientTag,
    restoreRefundAddress: gating.setRefundAddress,
    stealthPayee: gating.stealthRecipient ? "other" : "self",
    restoreStealthRecipient: gating.restoreStealthRecipient,
    flowOpen,
    setFlowOpen,
    resumed,
    setResumed,
  });

  // Stealth key setup rides the swap action in two clicks: the first only arms
  // the setup (no wallet request), the second confirms it and derives the keys
  // (the one setup signature). Once the Stealth quote those keys unlock is
  // signable the review opens as a normal submit would.
  // Any other outcome (an error, a quote that cannot be signed, leaving
  // Stealth) drops the continuation and leaves the panel showing why.
  // A pending setup belongs only to the selection that requested it, even
  // when the user changes networks and comes back before the prompt resolves.
  const setupScope = useMemo(
    () => ({}),
    [
      address,
      connector?.uid,
      connectedChainId,
      fromLegKey,
      toLegKey,
      amounts.anchor,
      swapRecipient,
      gating.settlement,
      gating.stealthRecipient?.encoded,
      gating.stealthSetupBlocked,
      stealthSelectionRevision,
    ],
  );
  // The armed setup belongs to the selection it was armed for: any amount edit
  // or change of scope (route, wallet, settlement) disarms it without a prompt.
  const stealthSetupArmed = armed !== null && armed.scope === setupScope;
  const armStealthSetup = useCallback(
    (): void => setArmed({ scope: setupScope, at: Date.now() }),
    [setupScope],
  );
  // A confirm is a separate, deliberate click: not the second click of a
  // double-click (`detail > 1`), and not one that lands within
  // `stealthSetupConfirmDelay` of arming (a fast pair, a held Enter's repeat).
  const stealthSetupConfirmable = useCallback(
    (clickDetail: number): boolean =>
      armed !== null &&
      armed.scope === setupScope &&
      clickDetail <= 1 &&
      Date.now() - armed.at >= TIMEOUTS.stealthSetupConfirmDelay,
    [armed, setupScope],
  );
  const submitWithStealthSetup = useCallback(async (): Promise<void> => {
    setArmed(null);
    const attempt = { scope: setupScope, ready: false };
    setSetup(attempt);
    const ok = await gating.setupStealth();
    // A late wallet response cannot reinstate a cancelled attempt.
    setSetup((current) =>
      current !== attempt ? current : ok ? { ...attempt, ready: true } : "idle",
    );
  }, [gating.setupStealth, setupScope]);
  const setupIntent = gating.intent;
  useEffect(() => {
    if (typeof setup !== "object" || !setup.ready) return;
    if (setup.scope !== setupScope || gating.settlement !== "stealth" || !isConnected || flowOpen) {
      setSetup("idle");
      return;
    }
    const waiting =
      setupIntent.isLoading ||
      gating.settlementFix === "setup" ||
      gating.settlementFix === "quote" ||
      flow.quoteStale ||
      (!setupIntent.quote && !setupIntent.error);
    if (waiting) return;
    setSetup("idle");
    if (
      gating.settlementFix === null &&
      !setupIntent.error &&
      (setupIntent.canSign || setupIntent.canAllocateDepositRoute)
    ) {
      void flow.handleMarketSubmit();
    }
  }, [
    setup,
    setupScope,
    gating.settlement,
    gating.settlementFix,
    isConnected,
    flowOpen,
    setupIntent.isLoading,
    setupIntent.quote,
    setupIntent.error,
    setupIntent.canSign,
    setupIntent.canAllocateDepositRoute,
    flow.quoteStale,
    flow.handleMarketSubmit,
  ]);

  const handleSettlementChange = (next: SettlementType): void => {
    if (route.zkMoneyDestination && next !== "shielded") {
      route.leaveZkMoneyDestination(next);
    }
    gating.handleSettlementChange(next);
  };

  const handleZkMoneySelect = (): void => {
    if (!route.zkMoneyOffered || route.zkMoneyDestination) return;
    route.selectZkMoneyDestination();
    gating.dismissSettlementNotice();
  };

  // Put the shielded line down once the user moves on. Its condition never
  // resolves on its own (the rail is not shipped, so unlike the stealth
  // destination nudge there is no state that answers it), so without this the
  // caption keeps describing an unselected mode for the rest of the session:
  // it would still be sitting over the amount field at signing time, in a live
  // region, on a trade that is settling publicly. Editing the trade is the
  // signal that the tap has been answered.
  //
  // Wired here rather than inside either hook because it crosses them: the edit
  // it watches for is the route's legs and the amount group's amount, and the
  // line it puts down belongs to the settlement group.
  useEffect(() => {
    // Not under a drag: the line leaving would move the form.
    if (!amounts.sliding) gating.dismissShieldedNotice();
  }, [
    route.fromChainId,
    route.toChainId,
    route.fromToken.address,
    route.toToken.address,
    amounts.amount,
    amounts.sliding,
    gating.dismissShieldedNotice,
  ]);

  // Re-check the frame URL parameters once the capability matrix has answered.
  // The panel opened on `seed`, resolved before the matrix arrived; the live
  // matrix can refuse a pair the fallback could not judge, or offer a chain the
  // fallback lacks. Applied once, and only over an untouched panel: anything
  // the user has already changed is theirs, and a resumed swap has already
  // replaced the seed.
  //
  // Apply route/amount independently of privacy: automatic mode promotion is
  // not a user edit, and hydration never replaces a chosen privacy mode.
  const embedSettled = useRef(false);
  useEffect(() => {
    const { seed, settled } = embed;
    if (embedSettled.current || settled === null) return;
    embedSettled.current = true;
    setPinnedSettled(settled);
    if (routeEdited.current || admittedPrefill || flow.executionStartTime !== null) return;
    if (sameEmbedDefaults(settled, seed)) return;
    const untouched = sameEmbedDefaults(
      {
        fromChainId: route.fromChainId,
        toChainId: route.toChainId,
        fromToken: route.fromToken,
        toToken: route.toToken,
        amount: amounts.amount,
        settlement: seed.settlement,
      },
      seed,
    );
    if (!untouched) return;
    gating.intent.reset();
    route.applyRoute(settled);
    amounts.setAmount(settled.amount);
    // Keyed on the matrix answering (`embed.settled`); the guard above makes it
    // one-shot, and the panel values are read only to see whether it is untouched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embed.settled]);

  // Hold the host's locks and allow-lists (xochi-widget#39). The handlers
  // refuse every change that would break them, but the restore paths do not
  // filter: a resumed swap shows its own order, and the matrix settling moves
  // what the frame opened on. So once the panel is at rest again (no flow open
  // or being resumed, no swap under way), a locked field that differs from what
  // the frame opened on, or a route outside the lists, restores the frame's
  // opening state wholesale, as a Retry prefill restores its own: legs, amount
  // and mode, and the leg-scoped inputs cleared. At most once per drift, so a
  // route the panel cannot take as-is never loops.
  const heldDrift = useRef<string | null>(null);
  const atRest =
    !flowOpen &&
    // A resume restores the legs first and opens its flow only once its
    // deposit binding is proven; the start time it sets marks that window.
    flow.executionStartTime === null &&
    (gating.intent.status === "idle" ||
      gating.intent.status === "quoting" ||
      gating.intent.status === "quoted");
  useEffect(() => {
    if (!atRest) return;
    const current = {
      fromChainId: route.fromChainId,
      toChainId: route.toChainId,
      fromSymbol: route.fromToken.symbol,
      toSymbol: route.toToken.symbol,
    };
    if (policyHolds(opened, current, amounts.amount)) {
      heldDrift.current = null;
      return;
    }
    const drift = JSON.stringify([current, amounts.amount]);
    if (heldDrift.current === drift) return;
    heldDrift.current = drift;
    gating.intent.reset();
    gating.clearRecipient();
    gating.clearRefund();
    route.applyRoute(opened);
    amounts.setAmount(opened.amount);
    // The route and amount are what it compares; the setters are stable and
    // the gating group is read only to reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    opened,
    atRest,
    route.fromChainId,
    route.toChainId,
    route.fromToken.symbol,
    route.toToken.symbol,
    amounts.amount,
  ]);

  // A re-quote from the flow or an error (Try again / New quote) prices the
  // panel's current route. A resumed swap can have put one there that the
  // host's policy refuses, and the hold waits for rest, so that retry starts
  // over instead: the flow closes, the intent resets, and the hold restores the
  // frame's own route before anything is priced.
  const retryQuote = (): void => {
    const legs = {
      fromChainId: route.fromChainId,
      toChainId: route.toChainId,
      fromSymbol: route.fromToken.symbol,
      toSymbol: route.toToken.symbol,
    };
    if (!policyHolds(opened, legs, amounts.amount)) flow.handleStartOver();
    else gating.intent.refreshQuote();
  };

  // A Retry the host's policy refused starts over, as `retryQuote` does for a
  // refused route: the flow closes, the intent resets, and the hold restores the
  // frame's own route. Once per refused click (nonce).
  const startedOverNonce = useRef<number | null>(null);
  const refusedRetry = prefill && admittedPrefill === null ? prefill.nonce : null;
  useEffect(() => {
    if (refusedRetry === null || startedOverNonce.current === refusedRetry) return;
    startedOverNonce.current = refusedRetry;
    flow.handleStartOver();
    // Keyed on the refused nonce; the start-over handler is read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refusedRetry]);

  // The opening destination is the static seed until the capability matrix
  // answers, and the settle effect above may move it then (a bare frame in
  // Stealth moves Arbitrum to a served Stealth chain). Until then the
  // destination is not known, so the panel shows none.
  const destinationSettling =
    pinnedSettled === null &&
    !routeEdited.current &&
    !admittedPrefill &&
    flow.executionStartTime === null;

  return {
    destinationSettling,
    settlement: gating.settlement,
    handleSettlementChange,
    submitWithStealthSetup,
    stealthSetupArmed,
    stealthSetupConfirmable,
    armStealthSetup,
    retryStealthQuote:
      setup === "edited" && gating.settlement === "stealth" && !gating.stealthRecipient
        ? () => setSetup("idle")
        : null,
    stealthSetupLoading: gating.stealthSetupLoading,
    stealthSetupBlocked: gating.stealthSetupBlocked,
    stealthSetupError: gating.stealthSetupError,
    shieldedClickable: gating.shieldedClickable,
    shieldedPreLive: gating.shieldedPreLive,
    notice: gating.notice,
    shieldedRefusalReason: gating.shieldedRefusalReason,
    shieldedRouteAvailable: gating.shieldedRouteAvailable,
    stealthSelectable: gating.stealthSelectable,
    stealthClickable: gating.stealthClickable,
    stealthFix: gating.stealthFix,
    shieldedFix: gating.shieldedFix,
    settlementFix: gating.settlementFix,
    stealthChains: gating.stealthChains,
    stealthDestinationSupported: gating.stealthDestinationSupported,
    stealthRouteAvailable: gating.stealthRouteAvailable,
    stealthRefusalReason: gating.stealthRefusalReason,
    trustScore,
    intent: gating.intent,
    fromToken: route.fromToken,
    toToken: route.toToken,
    fromChainId: route.fromChainId,
    toChainId: route.toChainId,
    amount: amounts.amount,
    slider: amounts.slider,
    sliding: amounts.sliding,
    quoteOutslid: amounts.quoteOutslid,
    handleAmountChange: amounts.handleAmountChange,
    fillBalance: amounts.fillBalance,
    currentBalance: amounts.currentBalance,
    destinationBalance: amounts.destinationBalance,
    pickerWallet: amounts.pickerWallet,
    isConnected,
    address,
    openConnectModal,
    showWrapNudge: amounts.showWrapNudge,
    nativeEthDisplay: amounts.nativeEthDisplay,
    showWrap: amounts.showWrap,
    setShowWrap: amounts.setShowWrap,
    swapTurns: route.swapTurns,
    isCrossChain: route.isCrossChain,
    outputAmount: amounts.outputAmount,
    payoutField: amounts.payoutField,
    receiveEditable: amounts.receiveEditable,
    handleReceiveChange: amounts.handleReceiveChange,
    anchor: amounts.anchor,
    anchoredAmount: amounts.anchoredAmount,
    amountBigInt: amounts.amountBigInt,
    isNonEvmDest: route.isNonEvmDest,
    swapRecipient,
    swapRecipientIssue: gating.swapRecipientIssue,
    recipientRetryFailed,
    recipientRetryPending: !!recipientRetry && !recipientRetryFailed,
    selectSwapRecipient: (recipient: ResolvedRecipient | null, mode?: SettlementType) => {
      restoreSwapRecipient(undefined);
      setSwapRecipient(recipient);
      if (gating.settlement === "stealth") setStealthSelectionRevision((n) => n + 1);
      gating.clearRecipient();
      gating.restoreStealthRecipient(null);
      gating.intent.reset();
      if (mode) handleSettlementChange(mode);
    },
    setHostRecipient: gating.setHostRecipient,
    recipientAddress: gating.recipientAddress,
    setRecipientAddress: gating.setRecipientAddress,
    recipientInvalid: gating.recipientInvalid || recipientRetry !== undefined,
    recipientMissing: gating.recipientMissing || recipientRetry !== undefined,
    recipientCheck: gating.recipientCheck,
    sentRecipient: gating.sentRecipient,
    cantonDestination: gating.cantonDestination,
    zkMoneyDestination: route.zkMoneyDestination,
    zkMoneyOffered: route.zkMoneyOffered,
    zkMoneyBlockedReason: route.zkMoneyBlockedReason,
    handleZkMoneySelect,
    zkMoneyInput,
    setZkMoneyInput,
    zkMoneyLookupPending,
    zkMoneyInputError,
    zkMoneyTagNotFound,
    zkMoneyLookupUnavailable: tagLookup.status === "unavailable",
    zkMoneyTag: gating.zkMoneyTag,
    zkMoneyTagError: gating.zkMoneyTagError,
    isNonEvmOrigin: route.isNonEvmOrigin,
    refundAddress: gating.refundAddress,
    setRefundAddress: gating.setRefundAddress,
    refundError: gating.refundError,
    refundInvalid: gating.refundInvalid,
    sourceChainIds: route.sourceChainIds,
    destinationPickerMode,
    stealthDestinationGuidance,
    stealthHintChainIds,
    destinationChainIds:
      destinationPickerMode === "stealth"
        ? stealthDestinations.chainIds
        : route.destinationChainIds,
    originTokensByChain: route.originTokensByChain,
    destinationTokensByChain:
      destinationPickerMode === "stealth"
        ? stealthDestinations.tokensByChain
        : route.destinationTokensByChain,
    classifyOriginToken:
      destinationPickerMode === "stealth"
        ? route.stealthOrigins.classifyToken
        : route.classifyOriginToken,
    classifyDestinationToken:
      destinationPickerMode === "stealth"
        ? stealthDestinations.classifyToken
        : route.classifyDestinationToken,
    originChainBlockedReason:
      destinationPickerMode === "stealth"
        ? route.stealthOrigins.chainBlockedReason
        : route.originChainBlockedReason,
    destinationChainBlockedReason:
      destinationPickerMode === "stealth"
        ? stealthDestinations.chainBlockedReason
        : route.destinationChainBlockedReason,
    routeCheck: route.routeCheck,
    routeBlocked: route.routeBlocked,
    orderOutOfBounds: amounts.orderOutOfBounds,
    orderBoundsNotice: amounts.orderBoundsNotice,
    excessiveSlippage: amounts.excessiveSlippage,
    lossCopy: amounts.lossCopy,
    amountGuidance: amounts.amountGuidance,
    handleIncreaseToMinimum: amounts.handleIncreaseToMinimum,
    amountCapGuidance: amounts.amountCapGuidance,
    handleReduceToMaximum: amounts.handleReduceToMaximum,
    liquidityGuidance: amounts.liquidityGuidance,
    handleUseLiquidityHint: amounts.handleUseLiquidityHint,
    stealthUnavailable: gating.stealthUnavailable,
    originTokens: route.originTokens,
    cta: flow.cta,
    needsChainSwitch: flow.needsChainSwitch,
    quoteStale: flow.quoteStale,
    insufficientBalance: amounts.insufficientBalance,
    handleMarketSubmit: flow.handleMarketSubmit,
    handleConfirmSwap: flow.handleConfirmSwap,
    handleCancelSign: flow.handleCancelSign,
    handleCloseFlow: flow.handleCloseFlow,
    handleStartOver: flow.handleStartOver,
    retryQuote,
    resumedDeposit: flow.resumedDeposit,
    handleSwapTokens: route.handleSwapTokens,
    flipBlockedReason: route.flipBlockedReason,
    handleFromChainChange,
    handleToChainChange,
    handleFromTokenChange,
    handleToTokenChange,
    thinDestination: route.thinDestination,
    canSwitchDestination:
      destinationPickerMode === "stealth"
        ? route.thinDestination !== null &&
          (stealthDestinations.tokensByChain.get(route.toChainId) ?? []).some(
            (token) => token.symbol === route.thinDestination?.preferred,
          )
        : route.canSwitchDestination,
    switchToPreferredDestination: () => {
      const tokensByChain =
        destinationPickerMode === "stealth"
          ? stealthDestinations.tokensByChain
          : route.destinationTokensByChain;
      const token = tokensByChain
        .get(route.toChainId)
        ?.find((candidate) => candidate.symbol === route.thinDestination?.preferred);
      if (token) handleToTokenChange(token);
    },
    recipientBalance: amounts.recipientBalance,
    showExplainer,
    setShowExplainer,
    flowOpen,
    flowReopenable: flow.flowReopenable,
    // What the flow modal renders: the dispatched order's own destination
    // while one is in flight, the live form's otherwise. Never the live
    // toggle for an executed order (see executedDestination in useSwapFlow).
    flowDestination: flow.flowDestination,
    flowStealthPayee: flow.flowStealthPayee,
    // Someone else's meta-address from Send, shown on the card while it holds.
    stealthRecipient: gating.stealthRecipient,
    clearStealthRecipient: () => gating.restoreStealthRecipient(null),
    // The host's locks and allow-lists, for the selectors and the amount field.
    policy,
    executionStartTime: flow.executionStartTime,
    fillStartedAt: flow.fillStartedAt,
    expectedFillSeconds: flow.expectedFillSeconds,
  };
}
