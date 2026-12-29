/**
 * useSwapAmount
 *
 * The amount half of the swap panel's view-model: what the user is paying,
 * what the wallet actually holds, what the quote says arrives, and every bound
 * that can refuse the size (balance, the solver's stable USD minimum, the price
 * impact ceiling, the served minimum). Split out of the 1666-line
 * `useSwapPanel` closure (DEBT-014 step 3) and constructed after the route and
 * settlement groups, because every figure here is denominated in their legs and
 * read off their quote.
 *
 * Owns the pay amount, the wrap-modal flag, the balance readers and the price
 * feed. It also holds the input-driven re-quote, which is the one effect that
 * turns an edited amount into a request.
 *
 * Deliberately does NOT own the legs, the quote (`useIntent`) or the CTA
 * verdict: the button text weighs these bounds against wallet and flow state,
 * so it belongs to the flow group downstream. `setAmount` is exported for the
 * two writers outside this group -- a leg change clears it, and a restored
 * order (retry prefill, resumed swap) fills it.
 */

import {
  useState,
  useMemo,
  useEffect,
  useCallback,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { AmountSide } from "@xochi/client";
import { formatEther } from "viem";
import { useToast } from "../../components/Toast.js";
import { parseAmountToNumber, usePrices } from "../../hooks/usePrices.js";
import { usePublicBalances } from "../../hooks/usePublicBalances.js";
import type { PickerWallet } from "../../lib/heldTokens.js";
import {
  useRecipientBalance,
  type UseRecipientBalanceReturn,
} from "../../hooks/useRecipientBalance.js";
import type { UseIntentReturn } from "../../hooks/useIntent.js";
import {
  formatTokenAmount,
  parseTokenAmount,
  formatPayout,
  formatSmallAmount,
  payoutFieldDecimals,
} from "../../utils/format.js";
import { type Token, isChainId } from "../../types/intent.js";
import { UI } from "../../constants.js";
import { MAX_PRICE_IMPACT_PERCENT, type SelectableChainId } from "@xochi/client";
import { WETH_ADDRESSES } from "@xochi/client";
import type { SolverCapabilities } from "@xochi/signer";
import { orderBounds } from "@xochi/client";
import type { ResumedSwap } from "./resumeSwap.js";
import { selectPayoutSource } from "./resumeSwap.js";
import { ZKMONEY_CAP_DAI } from "./zkMoney.js";
import { calculatePriceImpact, excessiveLossCopy, type LossCopy } from "../../lib/priceImpact.js";
import { isAmountTooSmall } from "../../lib/errorCategory.js";
import {
  amountTooLargeGuidance,
  amountTooSmallGuidance,
  declineMatchesOrigin,
  liquidityCeilingGuidance,
  type AmountTooLargeGuidance,
  type AmountTooSmallGuidance,
  type LiquidityCeilingGuidance,
} from "../../lib/declineGuidance.js";
import { showsWalletDestinationBalance } from "../../lib/balances.js";
import { minimumOrderNotice } from "./orderMinimum.js";

// Show the wrap nudge only when native ETH is worth wrapping (above gas dust).
const WRAP_NUDGE_MIN_WEI = 2_000_000_000_000_000n; // 0.002 ETH

export interface UseSwapAmountParams {
  fromChainId: SelectableChainId;
  toChainId: SelectableChainId;
  fromToken: Token;
  toToken: Token;
  capabilities: SolverCapabilities;
  /**
   * The route is refused, or not yet confirmed by the live matrix: no point
   * requesting a quote the solver drops (see `RouteCheck`).
   */
  routeBlocked: boolean;
  isNonEvmDest: boolean;
  intent: UseIntentReturn;
  /** A restored swap carries the only payout figure it will ever have. */
  resumed: ResumedSwap | null;
  /** Recipient of the payout, for the destination-side balance lookup. */
  payoutAddress: string | undefined;
  /** A required-but-unusable recipient also suppresses the re-quote. */
  recipientInvalid: boolean;
  /** Choosing the same Stealth keys again still requests a new one-time payout. */
  stealthSelectionRevision?: number;
  onAmountEdit?: () => void;
  isConnected: boolean;
  /** The wallet's actual chain; undefined or unconfigured balances remain unknown. */
  connectedChainId: number | undefined;
  /** Confirm modal open: the input is frozen, so skip the input-driven quote. */
  flowOpen: boolean;
  /** The pay amount the panel opens on, read once at mount (frame URL parameter). */
  initialAmount?: string;
  /**
   * The host locked the amount (`lock=amount`): the user cannot type, max or
   * bump it. Restores (`setAmount`) still write it.
   */
  amountLocked?: boolean;
  /**
   * The selected route serves a receive-amount quote (`exact_output`, item
   * 404), so the receive field takes input. False everywhere else.
   */
  exactOutputAvailable?: boolean;
  /** The selected route's own limit on one order, in USD. */
  routeMaximumUsd?: number;
  /** The payout is to a zk.money tag, which takes `ZKMONEY_CAP_DAI` per send. */
  zkMoneyDestination: boolean;
}

/** The slider's half of the pay amount, in units of the last decimal the field shows. */
export interface PaySlider {
  /** The right end: the whole balance as `Max` fills it; 0n with none known, or none the field can write. */
  high: bigint;
  /** The amount in the field; undefined while it holds none. */
  amount: bigint | undefined;
  textOf: (value: bigint) => string;
  onAmount: (value: bigint) => void;
  /** The drag was a scroll: the fields read as before it (`text`), and nothing is asked. */
  onCancel: (text: string) => void;
  onDrag: (dragging: boolean) => void;
}

export interface UseSwapAmountResult {
  amount: string;
  slider: PaySlider;
  /**
   * The amount is being dragged. Until it is let go nothing is asked, dropped
   * or refused for it: the quote (`holdQuotes`) and the bounds stay as they were.
   */
  sliding: boolean;
  /** The quote on screen is an older amount's, kept (dimmed) under the slider's. */
  quoteOutslid: boolean;
  /** Let go over an older amount's refusal, its own request not yet sent. */
  slideAsks: boolean;
  handleAmountChange: (raw: string) => void;
  /** Fill the whole balance. */
  fillBalance: () => void;
  amountBigInt: bigint;
  /** Origin balance, or null when it is not known (non-EVM origin, read pending or failed). */
  currentBalance: bigint | null;
  destinationBalance: bigint | null;
  recipientBalance: UseRecipientBalanceReturn;
  nativeEthDisplay: string;
  showWrapNudge: boolean;
  showWrap: boolean;
  setShowWrap: Dispatch<SetStateAction<boolean>>;
  outputAmount: string;
  /** The same payout for the narrow receive field (payoutFieldDecimals). */
  payoutField: string;
  insufficientBalance: boolean;
  orderOutOfBounds: boolean;
  orderBoundsNotice: string | null;
  excessiveSlippage: boolean;
  /** What to say while `excessiveSlippage` is set. */
  lossCopy: LossCopy;
  amountGuidance: AmountTooSmallGuidance | null;
  handleIncreaseToMinimum: () => void;
  /**
   * Over-the-maximum decline retry (`amount_too_large` with a served ceiling).
   * Null where the balance is the smaller: the form then offers that alone.
   */
  amountCapGuidance: AmountTooLargeGuidance | null;
  handleReduceToMaximum: () => void;
  /** Liquidity decline naming what the route takes (Riddler#1601): "Use $X". */
  liquidityGuidance: LiquidityCeilingGuidance | null;
  handleUseLiquidityHint: () => void;
  /** Write the pay amount from outside this group (leg change, order restore). */
  setAmount: Dispatch<SetStateAction<string>>;
  /**
   * Which field the quote is anchored on (item 404): `pay` quotes the pay
   * amount as the input; `receive` quotes the typed receive amount as the
   * payout and fills the pay field with the input the solver sized.
   */
  anchor: AmountSide;
  /** Base units of the field the quote is anchored on (pay or receive); 0n when empty. */
  anchoredAmount: bigint;
  /** The receive amount as typed; meaningful while `anchor` is `receive`. */
  receiveAmount: string;
  /** The receive field takes input: the route serves exact-output and the amount is not locked. */
  receiveEditable: boolean;
  handleReceiveChange: (raw: string) => void;
  /**
   * Anchor on the receive side with `text` (a flip that moves the entered
   * token there). Where the route turns out not to serve exact-output, the
   * pay field gets `fallbackPay` instead and the quote stays exact-input.
   */
  anchorReceive: (text: string, fallbackPay: string) => void;
  /** The reads above, for the token picker's "Your tokens"; null while disconnected. */
  pickerWallet: PickerWallet | null;
  /** The pay amount's USD value at a live price, or null without one (never a fallback price). */
  liveUsd: number | null;
}

/**
 * The text `Max` writes into the pay field, and the slider with it: its right
 * end is the whole balance's.
 */
export const presetAmountText = (amount: bigint, decimals: number): string =>
  formatTokenAmount(amount, decimals, PRESET_DECIMALS);

const PRESET_DECIMALS = 6;

/** `live`, or while `held` what it was before. */
export function useHeld<T>(live: T, held: boolean): T {
  const last = useRef(live);
  if (!held) last.current = live;
  return last.current;
}

export function useSwapAmount({
  fromChainId,
  toChainId,
  fromToken,
  toToken,
  capabilities,
  routeBlocked,
  isNonEvmDest,
  intent,
  resumed,
  payoutAddress,
  recipientInvalid,
  stealthSelectionRevision,
  onAmountEdit,
  isConnected,
  connectedChainId,
  flowOpen,
  initialAmount = "",
  amountLocked = false,
  exactOutputAvailable = false,
  routeMaximumUsd,
  zkMoneyDestination,
}: UseSwapAmountParams): UseSwapAmountResult {
  const { showToast } = useToast();
  const { estimateUsd, prices, livePrices, lossCheckPrices } = usePrices();
  const { readBalanceOf, isLoading: balancesLoading, isError: balancesError } = usePublicBalances();

  const [amount, setPayText] = useState(initialAmount);
  const [showWrap, setShowWrap] = useState(false);
  // Receive-amount entry (item 404). The pay field stays the one source of the
  // input everything downstream reads (`amountBigInt`); on the receive anchor
  // it is written from the served input, never typed.
  const [anchor, setAnchor] = useState<AmountSide>("pay");
  const [receiveAmount, setReceiveText] = useState("");
  const receiveFallback = useRef<string | null>(null);
  const [sliding, setSliding] = useState(false);
  /** The text the slider wrote last. */
  const [slidText, setSlidText] = useState<string | null>(null);
  /** The refused amount the last drag began at, until its own request leaves. */
  const [slidFrom, setSlidFrom] = useState<string | null>(null);
  // On the answer too: a quick one can land before "loading" is ever rendered.
  useEffect(() => setSlidFrom(null), [intent.isLoading, intent.error, intent.quote]);
  /** The fields as a drag found them; null while there is none. */
  const beforeSlide = useRef<{
    anchor: AmountSide;
    receive: string;
    fallback: string | null;
  } | null>(null);
  // Every external writer names a pay amount, so it re-anchors on the pay side.
  const setAmount: Dispatch<SetStateAction<string>> = useCallback(
    (value) => {
      onAmountEdit?.();
      receiveFallback.current = null;
      setAnchor("pay");
      setPayText(value);
    },
    [onAmountEdit],
  );
  const receiveEditable = exactOutputAvailable && !amountLocked;
  const receiveBigInt = useMemo(() => {
    try {
      if (!receiveAmount || receiveAmount === "0") return 0n;
      return parseTokenAmount(receiveAmount, toToken.decimals);
    } catch {
      return 0n;
    }
  }, [receiveAmount, toToken.decimals]);

  const amountBigInt = useMemo(() => {
    try {
      if (!amount || amount === "0") return 0n;
      return parseTokenAmount(amount, fromToken.decimals);
    } catch {
      return 0n;
    }
  }, [amount, fromToken.decimals]);

  // The client may guide on the solver's stable minimum, but it never enforces
  // a maximum. Destination inventory changes as quotes reserve float and top-ups
  // land, so only the quote-time solver inventory gate can state the current cap.
  const minimumOrderUsd = orderBounds(capabilities).min;
  const liveBoundsNotice = useMemo(() => {
    if (amountBigInt === 0n) return null;
    return minimumOrderNotice(estimateUsd(amount, fromToken.symbol) ?? 0, minimumOrderUsd);
  }, [amount, amountBigInt, fromToken.symbol, minimumOrderUsd, estimateUsd]);
  const orderBoundsNotice = useHeld(liveBoundsNotice, sliding);
  const orderOutOfBounds = orderBoundsNotice !== null;

  // All-in cost of the returned quote vs the live market rate (fees + fixed
  // network minimum + slippage). Used to protect the user from executing a trade
  // that loses most of its value -- typically a dust order the fixed network
  // minimum eats. A client-side estimate against gross output that needs a
  // price feed, unlike the server's `cost_bps`, which is measured against input.
  // Live prints only (xochi#568): a fallback or stale price is not a market rate,
  // so off one the guard reads no impact rather than refusing on a fake gap.
  //
  // Paired with the amount the HELD quote was requested at, never the live
  // field: mid-edit the live amount belongs to the next quote, and pairing it
  // with this one's output grades a fill nobody is about to sign.
  // A refused quote states its own: `quotedFromAmount` is still the last
  // solvable quote's.
  // The same token on both sides trades one for one: no rate needed. These two
  // rates are the check's alone: they can be hours old, and that 1 is no price.
  const sameToken = fromToken.symbol === toToken.symbol;
  const fromRate = sameToken ? 1 : lossCheckPrices[fromToken.symbol]?.price;
  const toRate = sameToken ? 1 : lossCheckPrices[toToken.symbol]?.price;
  const refused = intent.quote?.canSolve === false;
  const refusedFromAmount = refused ? intent.quote?.fromAmount : undefined;
  const priceImpactPct = useMemo(() => {
    if (!intent.quote?.toAmount || amountBigInt === 0n) return 0;
    // A payout of nothing is a total loss at any rate. A refused quote's 0 only
    // means it names no payout, and its own reason is what to show.
    if (Number(intent.quote.toAmount) <= 0) return refused ? 0 : 100;
    return calculatePriceImpact(
      refusedFromAmount ?? intent.quotedFromAmount ?? amountBigInt.toString(),
      intent.quote.toAmount,
      fromToken.decimals,
      toToken.decimals,
      fromRate,
      toRate,
    );
  }, [
    intent.quote?.toAmount,
    refused,
    refusedFromAmount,
    intent.quotedFromAmount,
    amountBigInt,
    fromToken.decimals,
    toToken.decimals,
    fromRate,
    toRate,
  ]);
  const fromLivePrice = livePrices[fromToken.symbol]?.price;
  // Hard stop: never let the user sign a fill worse than the protection ceiling.
  const excessiveSlippage = useHeld(
    intent.quote != null && priceImpactPct > MAX_PRICE_IMPACT_PERCENT,
    sliding,
  );
  // Held with the check it explains: a slide never changes its words.
  const lossCopy = useHeld(excessiveLossCopy(priceImpactPct, intent.quote?.costBps), sliding);

  // Clearing an input revokes pre-dispatch allocation identity without quoting
  // zero. Never clear an issued deposit or an in-flight settlement this way.
  const anchoredAmount = anchor === "receive" ? receiveBigInt : amountBigInt;
  useEffect(() => {
    if (
      !flowOpen &&
      !sliding &&
      anchoredAmount === 0n &&
      (intent.status === "idle" ||
        intent.status === "quoting" ||
        intent.status === "quoted" ||
        intent.status === "expired" ||
        intent.status === "failed")
    ) {
      intent.requestQuote("0");
    }
  }, [anchoredAmount, flowOpen, sliding, intent.status, intent.requestQuote]);

  // An amount outside the route's bounds is never quoted, so a quote held for
  // an earlier amount would still show its payout and fee: clear it. Pay side
  // only: the bounds are on the pay amount, and on the receive anchor every
  // edit re-quotes (the solver refuses an out-of-bounds size itself), so the
  // quote shown is always the typed amount's.
  const holdsQuote = intent.quote != null;
  useEffect(() => {
    if (
      !flowOpen &&
      !sliding &&
      anchor === "pay" &&
      orderOutOfBounds &&
      holdsQuote &&
      intent.quotedAmount !== amountBigInt.toString() &&
      (intent.status === "quoting" ||
        intent.status === "quoted" ||
        intent.status === "expired" ||
        intent.status === "failed")
    ) {
      intent.requestQuote("0");
    }
  }, [
    anchor,
    orderOutOfBounds,
    holdsQuote,
    amountBigInt,
    flowOpen,
    sliding,
    intent.quotedAmount,
    intent.status,
    intent.requestQuote,
  ]);

  // Quotes work even when disconnected (read-only exploration). Skip routes the
  // solver structurally cannot fill and amounts below its stable minimum. A maximum
  // is quote-time inventory state and must always round-trip to the solver.
  // A drag asks once, when it lets go of something else than it took.
  const asks = [
    anchor,
    receiveBigInt,
    receiveEditable,
    amountBigInt,
    routeBlocked,
    orderOutOfBounds,
    recipientInvalid,
    stealthSelectionRevision,
    intent.requestQuote,
    flowOpen,
  ];
  const asked = useRef<readonly unknown[]>([]);
  const slid = useRef(false);
  useEffect(() => {
    if (sliding) {
      slid.current = true;
      return;
    }
    const unmoved = slid.current && asks.every((input, i) => Object.is(input, asked.current[i]));
    slid.current = false;
    asked.current = asks;
    if (unmoved) return;
    // Under an open confirm modal the amount is not editable, so skip the
    // input-driven re-quote. The refresh timer keeps the quote live in SILENT mode
    // (see `paused: flowOpen` above) -- this guard just avoids a redundant
    // full re-quote here.
    if (flowOpen) return;
    if (anchor === "receive") {
      // The pay field is the quote's answer here, so its bounds wait for it;
      // the solver refuses an out-of-bounds size itself.
      if (receiveBigInt > 0n && receiveEditable && !routeBlocked && !recipientInvalid) {
        intent.requestQuote(receiveBigInt.toString(), "receive");
      }
      return;
    }
    if (amountBigInt > 0n && !routeBlocked && !orderOutOfBounds && !recipientInvalid) {
      intent.requestQuote(amountBigInt.toString());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sliding, ...asks]);

  // After the effects above: what they ask for replaces what came due meanwhile.
  useEffect(() => {
    if (!sliding) intent.holdQuotes(false);
  }, [sliding, intent.holdQuotes]);

  // A route that does not serve exact-output cannot hold a receive anchor: the
  // flip's exact-input stand-in (or the input already shown) becomes the pay
  // amount, and the quote is exact-input again.
  useEffect(() => {
    if (anchor !== "receive" || receiveEditable) return;
    onAmountEdit?.();
    const fallback = receiveFallback.current;
    receiveFallback.current = null;
    setAnchor("pay");
    if (fallback !== null) setPayText(fallback);
  }, [anchor, receiveEditable, onAmountEdit]);

  // The served input for the typed receive amount fills the pay field, exactly
  // (every decimal: the field is what `amountBigInt` reads, and that has to be
  // the amount the wallet signs).
  const { quotedSide, quotedAmount, quotedFromAmount } = intent;
  useEffect(() => {
    if (anchor !== "receive") return;
    if (
      quotedSide !== "receive" ||
      quotedAmount !== receiveBigInt.toString() ||
      !quotedFromAmount ||
      intent.quote?.canSolve !== true
    ) {
      return;
    }
    const text = formatTokenAmount(
      BigInt(quotedFromAmount),
      fromToken.decimals,
      fromToken.decimals,
    );
    setPayText((prev) => (prev === text ? prev : text));
  }, [
    anchor,
    quotedSide,
    quotedAmount,
    quotedFromAmount,
    receiveBigInt,
    intent.quote?.canSolve,
    fromToken.decimals,
  ]);

  // On-chain balances are EVM-only. A non-EVM (Tron) origin has no readable EVM
  // balance here -- the user sends the deposit from an external Tron wallet -- so
  // it is null, never a 0 the user could read as an empty wallet, and a non-EVM
  // id never reaches the EVM balance reader. A pending or failed read is null
  // for the same reason.
  const currentBalance = useMemo(
    () => (isChainId(fromChainId) ? readBalanceOf(fromChainId, fromToken.address) : null),
    [readBalanceOf, fromChainId, fromToken.address],
  );

  /**
   * What the connected wallet already holds of the DESTINATION token on the
   * destination chain, or null when that is not a thing we can state.
   *
   * Read from the same `usePublicBalances` source as the origin above, and
   * deliberately not from `useRecipientBalance` (which the recipient field uses).
   * Two reasons. It is already fetched: that hook reads every enabled public
   * asset in isolated per-chain queries, so the destination leg costs no extra
   * request and refreshes on the same interval. The two sides of the panel agree
   * rather than drift by a poll. And it is the user's OWN wallet, already read
   * client-side for every chain, so it raises none of the correlation concern
   * that put the recipient lookup behind the worker.
   *
   * Null, not 0n, when the payout does not go to the connected wallet:
   *
   *  - a non-EVM destination pays a typed address, and that address's balance is
   *    a different fact, already stated under the recipient field in its own
   *    words ("This address holds ..."). Showing it in the header where the
   *    origin says YOUR balance would attribute a stranger's holdings to the
   *    user.
   *  - a disconnected wallet has no balance to report.
   *
   * The distinction matters because 0n renders as a confident "0.00 USDC" and
   * null renders as "--". A wallet we did not read is not a wallet we read as
   * empty.
   */
  const destinationBalance = useMemo(
    () =>
      showsWalletDestinationBalance(isConnected, isNonEvmDest, toChainId)
        ? readBalanceOf(toChainId, toToken.address)
        : null,
    [isConnected, isNonEvmDest, readBalanceOf, toChainId, toToken.address],
  );

  // Guard: never submit more than the origin balance. Balances are EVM-only; on a
  // non-EVM deposit origin (Tron) the user pays from an external wallet, so the
  // guard stays off. On an EVM origin an unread balance still blocks: submit is
  // allowed only against a balance we have seen (the CTA says which case it is).
  const insufficientBalance =
    isConnected &&
    isChainId(fromChainId) &&
    amountBigInt > 0n &&
    amountBigInt > (currentBalance ?? 0n);

  // Contextual wrap nudge: when the user is paying with WETH but holds native
  // ETH on the connected chain, explain why Xochi needs WETH and offer a wrap
  // shortcut. Native ETH can't be gaslessly pulled (no permit), so the protocol
  // moves WETH; most people don't know that until they hit it.
  const nativeEthBalance = useMemo(
    () =>
      isConnected && connectedChainId !== undefined
        ? readBalanceOf(connectedChainId, "native")
        : null,
    [isConnected, readBalanceOf, connectedChainId],
  );
  const wethOnConnectedChain = isChainId(connectedChainId) && !!WETH_ADDRESSES[connectedChainId];
  const showWrapNudge =
    isConnected &&
    fromToken.symbol === "WETH" &&
    wethOnConnectedChain &&
    nativeEthBalance !== null &&
    nativeEthBalance > WRAP_NUDGE_MIN_WEI;
  const nativeEthDisplay = useMemo(
    () =>
      nativeEthBalance === null
        ? "--"
        : parseFloat(parseFloat(formatEther(nativeEthBalance)).toFixed(4)).toString(),
    [nativeEthBalance],
  );

  const fillBalance = (): void => {
    if (amountLocked) return;
    if (!isConnected) {
      showToast(UI.CONNECT_PROMPT, "error");
      return;
    }
    if (currentBalance === null) {
      showToast(`The ${fromToken.symbol} balance hasn't loaded`, "error");
      return;
    }
    setAmount(presetAmountText(currentBalance, fromToken.decimals));
  };

  // Reject sign characters outright: a trade amount is never negative, so a
  // stray "-" (typed or pasted) is stripped before it reaches state rather than
  // relying on the downstream `amountBigInt > 0n` guard to swallow it.
  const handleAmountChange = (raw: string): void => {
    if (amountLocked) return;
    setAmount(raw.replace(/[-+]/g, ""));
  };

  // Typing a receive amount anchors the quote on it (exact-output). The pay
  // field clears until the served input fills it, so a figure for the old
  // question never sits beside the new one.
  const handleReceiveChange = (raw: string): void => {
    if (!receiveEditable) return;
    onAmountEdit?.();
    receiveFallback.current = null;
    setAnchor("receive");
    setReceiveText(raw.replace(/[-+<]/g, ""));
    setPayText("");
  };

  // The field shows six decimals of a token at most, so the slider counts in the
  // last of them: every stop is written whole and the right end is `Max`'s text.
  const unit = 10n ** BigInt(Math.max(0, fromToken.decimals - PRESET_DECIMALS));
  const textOf = (value: bigint): string => presetAmountText(value * unit, fromToken.decimals);
  const slider: PaySlider = {
    high: (currentBalance ?? 0n) / unit,
    // Rounded up, so an amount just over the balance is over the right end.
    amount: amountBigInt > 0n ? (amountBigInt + unit - 1n) / unit : undefined,
    textOf,
    onAmount: (value) => {
      if (amountLocked) return;
      const text = textOf(value);
      setSlidText(text);
      // A drag is one edit, made when it lets go: a scroll makes none.
      if (beforeSlide.current === null) {
        setAmount(text);
        return;
      }
      receiveFallback.current = null;
      setAnchor("pay");
      setPayText(text);
    },
    onCancel: (text) => {
      const before = beforeSlide.current;
      if (before === null) return;
      beforeSlide.current = null;
      receiveFallback.current = before.fallback;
      setSlidText(null);
      setAnchor(before.anchor);
      setReceiveText(before.receive);
      setPayText(text);
    },
    onDrag: (dragging) => {
      if (dragging) {
        beforeSlide.current = {
          anchor,
          receive: receiveAmount,
          fallback: receiveFallback.current,
        };
        setSlidFrom(intent.error ? amount : null);
        // Now, not after a render: a reply could land in between.
        intent.holdQuotes(true);
      } else if (beforeSlide.current !== null) {
        beforeSlide.current = null;
        onAmountEdit?.();
      }
      setSliding(dragging);
    },
  };
  const quoteOutslid =
    sliding ||
    (slidText === amount &&
      anchor === "pay" &&
      quotedFromAmount !== null &&
      quotedFromAmount !== amountBigInt.toString());

  const slideAsks = slidFrom !== null && slidFrom !== amount;

  const anchorReceive = useCallback(
    (text: string, fallbackPay: string): void => {
      onAmountEdit?.();
      receiveFallback.current = fallbackPay;
      setAnchor("receive");
      setReceiveText(text);
      setPayText("");
    },
    [onAmountEdit],
  );

  const recipientBalance = useRecipientBalance(toChainId, toToken.address, payoutAddress);

  // An unsolvable quote has NO payout, which is different from a payout of zero.
  // `mapQuoteResponse` defaults an absent `to_amount` to "0" to keep the domain
  // type non-optional, so reading it directly renders a fabricated "Receive
  // 0" next to the decline notice. Gate on `canSolve` and show nothing instead:
  // we were not quoted zero, we were not quoted at all.
  //
  // A RESUMED swap is the one case with a real payout and no quote to read it
  // from: the record captured the served `to_amount` at submit time.
  //
  // Two conditions guard that fallback, and both are load-bearing. It is reached
  // only when there is NO quote object -- not an `||` chain over `canSolve`, or a
  // later DECLINED quote (canSolve false, no payout) would render the resumed
  // payout beside the decline notice, reintroducing what #389 removed. And it
  // applies only while the resumed intent is still the one on screen, so the
  // figure cannot survive a reset and reappear against a pair that was never
  // quoted (which is the same fabricated-payout class by a different route).
  const { outputAmount, payoutField } = useMemo(() => {
    const raw = selectPayoutSource(intent.quote, resumed, intent.intentId);
    if (!raw) return { outputAmount: "", payoutField: "" };
    try {
      const payout = BigInt(raw);
      return {
        outputAmount: formatPayout(payout, toToken.decimals),
        payoutField: formatSmallAmount(
          payout,
          toToken.decimals,
          payoutFieldDecimals(payout, toToken.decimals),
        ),
      };
    } catch {
      return { outputAmount: "", payoutField: "" };
    }
  }, [intent.quote, resumed, intent.intentId, toToken.decimals]);
  // On the receive anchor the field shows what was typed, never a reformatted
  // payout: the served payout is that same number, exactly.
  const receiveField = anchor === "receive" ? receiveAmount : payoutField;

  // Below-the-minimum decline guidance (Phase 3, R7). Built from the served
  // machine key and figures on the declined quote itself, so it can never
  // appear beside a different error, and the CTA number is always the one the
  // server just recommended. The render gate is two-track: the categorizer
  // verdict the other notices use (isAmountTooSmall), OR "the error on screen
  // is this quote's own decline prose" -- the decline path stores quote.error
  // in intent.error verbatim, so identity keys the gate to the machine
  // category checked inside amountTooSmallGuidance even when the solver
  // rewords the sentence out of the classifier's vocabulary. Either track
  // still stops a stale declined quote from resurrecting the block under a
  // new error: a newer error no longer matches the held quote's prose.
  const amountGuidance = useMemo(() => {
    const message =
      typeof intent.error === "string" ? intent.error : (intent.error?.message ?? null);
    const isQuoteOwnDecline = message !== null && message === intent.quote?.error;
    return isAmountTooSmall(intent.error) || isQuoteOwnDecline
      ? amountTooSmallGuidance({
          quote: intent.quote,
          fromSymbol: fromToken.symbol,
          fromPriceUsd: prices[fromToken.symbol],
          maximumUsd: Math.min(orderBounds(capabilities).max, routeMaximumUsd ?? Infinity),
        })
      : null;
  }, [intent.error, intent.quote, fromToken.symbol, prices, capabilities, routeMaximumUsd]);

  // One tap onto the served minimum: fills the pay field through the ordinary
  // input path, so the debounced re-quote and every validation run exactly as
  // if the user had typed it.
  const handleIncreaseToMinimum = (): void => {
    if (amountGuidance?.prefillAmount) handleAmountChange(amountGuidance.prefillAmount);
  };

  // Over-the-maximum decline retry, gated like the minimum's: only while the
  // error on screen is this quote's own decline, so a held quote never offers
  // its ceiling beside a different error.
  const amountCapGuidance = useMemo(() => {
    const message =
      typeof intent.error === "string" ? intent.error : (intent.error?.message ?? null);
    if (message === null || message !== intent.quote?.error) return null;
    // The decline's bounds are in its own origin token's units: offer them
    // only while the form still names that chain and token.
    const declined = intent.declinedRequest;
    if (declined === null || !declineMatchesOrigin(declined, fromChainId, fromToken.address)) {
      return null;
    }
    const quote = intent.quote;
    const guidance = amountTooLargeGuidance({
      // A limit over the tag's cap would offer an amount the tag refuses next.
      quote:
        zkMoneyDestination && quote && (quote.maxOrderUsd ?? quote.maxFromAmount) !== undefined
          ? { ...quote, maxOrderUsd: Math.min(quote.maxOrderUsd ?? Infinity, ZKMONEY_CAP_DAI) }
          : quote,
      fromSymbol: fromToken.symbol,
      fromDecimals: fromToken.decimals,
      // A live print only: an old price would size the retry wrong. USD
      // stables still read $1 inside amountTooLargeGuidance.
      fromPriceUsd: fromLivePrice,
      fromAmount: declined.fromAmount,
    });
    // One `Max` at a time, the one that can work: over the balance, this is not it.
    return guidance &&
      currentBalance !== null &&
      parseTokenAmount(guidance.prefillAmount, fromToken.decimals) > currentBalance
      ? null
      : guidance;
  }, [
    intent.error,
    intent.quote,
    intent.declinedRequest,
    fromChainId,
    fromToken.address,
    fromToken.symbol,
    fromToken.decimals,
    fromLivePrice,
    currentBalance,
    zkMoneyDestination,
  ]);

  const handleReduceToMaximum = (): void => {
    if (amountCapGuidance) handleAmountChange(amountCapGuidance.prefillAmount);
  };

  // Liquidity decline with a route ceiling. `intent.liquidityHintUsd` is held
  // only for the quote key on screen (useIntent), and the hint is USD, so it
  // needs no origin match; the pre-fill converts it at the live price (a USD
  // stable reads $1) and rounds down.
  const liquidityGuidance = useMemo(() => {
    if (!intent.error) return null;
    return liquidityCeilingGuidance({
      errorCategory: intent.quote?.errorCategory,
      hintUsd: intent.liquidityHintUsd,
      fromSymbol: fromToken.symbol,
      fromDecimals: fromToken.decimals,
      fromPriceUsd: fromLivePrice,
    });
  }, [
    intent.error,
    intent.quote,
    intent.liquidityHintUsd,
    fromToken.symbol,
    fromToken.decimals,
    fromLivePrice,
  ]);

  // Fills the pay field through the ordinary input path, so the debounced
  // re-quote runs as if the user had typed the amount.
  const handleUseLiquidityHint = (): void => {
    if (liquidityGuidance?.prefillAmount) handleAmountChange(liquidityGuidance.prefillAmount);
  };

  const pickerWallet: PickerWallet | null = isConnected
    ? { readBalanceOf, livePrices, isLoading: balancesLoading, isError: balancesError }
    : null;

  const liveUsd =
    fromLivePrice === undefined || amountBigInt === 0n
      ? null
      : parseAmountToNumber(amount) * fromLivePrice;

  return {
    pickerWallet,
    liveUsd,
    amount,
    slider,
    sliding,
    quoteOutslid,
    slideAsks,
    handleAmountChange,
    fillBalance,
    amountBigInt,
    currentBalance,
    destinationBalance,
    recipientBalance,
    nativeEthDisplay,
    showWrapNudge,
    showWrap,
    setShowWrap,
    outputAmount,
    payoutField: receiveField,
    insufficientBalance,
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
    setAmount,
    anchor,
    anchoredAmount,
    receiveAmount,
    receiveEditable,
    handleReceiveChange,
    anchorReceive,
  };
}
