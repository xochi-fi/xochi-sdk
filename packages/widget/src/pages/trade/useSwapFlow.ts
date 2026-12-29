/**
 * useSwapFlow
 *
 * The dispatch half of the swap panel's view-model: submitting the order,
 * driving the flow modal, restoring an order the tab lost, recording what ran,
 * and the single CTA sentence that weighs every other group's verdict. Split
 * out of the 1666-line `useSwapPanel` closure (DEBT-014 step 3) and
 * constructed LAST, because it reads all three groups upstream -- the legs, the
 * amount bounds, the settlement mode and the quote -- and writes back into them
 * on the two restore paths (retry prefill, resumed swap) through the narrow
 * setters they export.
 *
 * Owns the executed order's own destination (bound at confirm, never re-read
 * from the live toggle), the execution clock, and the local activity capture.
 *
 * Deliberately does NOT own the quote (it receives the intent), the flow-modal
 * flag (`flowOpen` also makes the quote refresh silent and suppresses the
 * re-quote, so the composition holds it) or the restored payout record (`resumed`, read
 * by the amount group for its payout line).
 */

import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useSwitchChain } from "wagmi";
import { useToast } from "../../components/Toast.js";
import type { UseIntentReturn } from "../../hooks/useIntent.js";
import { hasPaymentProgress } from "../../lib/fillTiming.js";
import { GLYPH } from "../../lib/glyphs.js";
import { formatTokenAmount } from "../../utils/format.js";
import { type SettlementType } from "../../types/index.js";
import {
  type IntentDestination,
  type Token,
  getStatusLabel,
  isChainId,
} from "../../types/intent.js";
import { UI } from "../../constants.js";
import type { LossCopy } from "../../lib/priceImpact.js";
import {
  tokenLabel,
  EXTENDED_CHAIN_NAMES,
  NOT_EXECUTED_SUBSTATUS,
  type ExpandedRoutePolicy,
  type SelectableChainId,
} from "@xochi/client";
import { listedTokenInfo } from "../../lib/tokenInfo.js";
import { findTokenBySymbol } from "./config.js";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import { rememberRecipient } from "../../lib/recipient/recent.js";
import { rememberSendIntent } from "../send/sendRetry.js";
import { planResume, shouldCaptureToActivity } from "./resumeSwap.js";
import type { ResumePlan, ResumedSwap } from "./resumeSwap.js";
import { presetAmountText } from "./useSwapAmount.js";
import type { RouteCheck, SwapRouteLegs } from "./useSwapRoute.js";
import type { SettlementFix } from "../../lib/settlementAvailability.js";
import type { DepositActivity, SwapActivityItem } from "../../types/activity.js";
import {
  upsertLocalSwap,
  listLocalSwaps,
  subscribeLocalActivity,
  toActivityStatus,
  findResumableSwap,
  dismissResumableSwap,
  reconcileLocalSwap,
  applyLocalSwapReconcile,
} from "../../lib/localActivity.js";
import { intentAPI } from "../../lib/intentAPI.js";
import { verifyStoredDeposit } from "@xochi/client";
import { DEPOSIT_ATTESTATION_PIN } from "../../config.js";
import { useLook } from "../../hooks/useLook.js";
import { normalizeZkMoneyTag, zkMoneyTagValid } from "./zkMoney.js";
import type { SendRecipientDisplay } from "../send/sendCopy.js";
import type { StealthRecipient } from "../send/stealthRecipient.js";

// The submit button's label while the selected privacy mode is unavailable.
// "wallet" never shows here: the disconnected branch outranks it, and "setup"
// never does either: Stealth key setup runs inside the swap action itself.
const SETTLEMENT_FIX_BUTTON: Record<SettlementFix, string> = {
  wallet: "Connect wallet",
  setup: "Set up Stealth",
  quote: "Updating quote...",
  destination: "Choose a Stealth destination",
  route: "Try another route",
  unavailable: "Mode unavailable",
  route_loading: "Loading routes",
  route_unavailable: "Retry route data",
  public_only: "Choose another network",
};

// Intent statuses at or past submission -- only these are logged to the local
// activity feed, so a quote the user never executes never becomes a "swap".
const CAPTURED_STATUSES: ReadonlySet<string> = new Set([
  "awaiting_deposit",
  "executing",
  "bridging",
  "settling",
  "completed",
  "refunded",
  "failed",
]);

/**
 * Retry prefill from a history row. The panel resolves the token addresses back
 * to selectable Token objects on their chains and formats the raw amount. The
 * `nonce` makes each Retry click distinct so a repeated click re-applies, while
 * the effect never runs on unrelated re-renders (so it can't clobber typing).
 */
export interface SwapPrefill {
  nonce: number;
  /**
   * Selectable, not EVM-only: a history row can now carry a Tron leg, and Retry
   * is offered on any failed/refunded/expired row. Typing these as `ChainId`
   * would make every Tron retry take the "chain you can't reload" branch.
   */
  fromChainId: SelectableChainId;
  toChainId: SelectableChainId;
  fromToken: string;
  toToken: string;
  fromAmount: string;
  /** Decimal Base USDC shortfall, never an origin amount. */
  cashOutDeficit?: string;
  fromSend?: true;
  swapRecipientRetry?: { input?: string; zkMoneyDestination?: boolean };
  sendRecipientDisplay?: SendRecipientDisplay;
  /**
   * Settlement mode of the original order, restored on retry (Phase 6).
   * Absent on rows captured before the field existed, which reads as public.
   */
  settlement?: SettlementType;
  recipientTag?: string;
  refundAddress?: string;
  /**
   * Another person's stealth meta-address, from Send > Stealth: public keys
   * only, and only with `settlement: "stealth"`. Absent pays the wallet's own
   * keys.
   */
  stealthRecipient?: StealthRecipient;
  /** A history row's marker that its order paid someone else's keys. */
  stealthPayee?: "other";
}

export interface UseSwapFlowParams {
  prefill: SwapPrefill | null | undefined;
  sendRecipient?: ResolvedRecipient;
  intent: UseIntentReturn;
  isConnected: boolean;
  address: string | undefined;
  /** The wallet's actual chain (`useAccount().chainId`); may be one wagmi has no config for. */
  connectedChainId: number | undefined;
  /** Route facts and the restore write. */
  fromChainId: SelectableChainId;
  toChainId: SelectableChainId;
  fromToken: Token;
  toToken: Token;
  routeCheck: RouteCheck;
  expandedRoute?: ExpandedRoutePolicy;
  snapshotRoute: () => SwapRouteLegs;
  applyRoute: (legs: SwapRouteLegs) => void;
  /** Amount facts and the restore write. */
  amount: string;
  amountBigInt: bigint;
  /** The amount is being dragged (`useSwapAmount`): nothing is submitted. */
  sliding: boolean;
  /** It was let go, and its request has not left yet: the button's words stay. */
  slideAsks: boolean;
  insufficientBalance: boolean;
  /** Origin balance; null while it is not known. */
  currentBalance: bigint | null;
  /** The balance is one the "Max" CTA can write (`PaySlider.high`). */
  balanceFills: boolean;
  /** The route's own Max is offered instead (`amountCapGuidance`). */
  routeMaxOffered: boolean;
  excessiveSlippage: boolean;
  lossCopy: LossCopy;
  orderOutOfBounds: boolean;
  setAmount: (value: string) => void;
  anchorReceive: (value: string, fallback: string) => void;
  /** Settlement facts and the restore writes. */
  selectedSettlement: SettlementType | null;
  settlement: SettlementType;
  /** The selected mode's fix; non-null blocks submit until the user acts. */
  settlementFix: SettlementFix | null;
  destination: IntentDestination;
  swapRecipientLabel?: string;
  swapRecipient?: ResolvedRecipient | null;
  swapRecipientRetryInput?: string;
  restoreSwapRecipient?: (retry: SwapPrefill["swapRecipientRetry"]) => void;
  hostRecipientCurrent?: boolean;
  recipientMissing: boolean;
  recipientInvalid: boolean;
  restoreSettlement: (next: SettlementType | null) => void;
  clearRecipient: () => void;
  restoreRecipientTag: (tag: string) => void;
  restoreRefundAddress: (address: string) => void;
  /** The live form's payee: someone else's meta-address (`"other"`) or the wallet's own keys. */
  stealthPayee: "self" | "other";
  restoreStealthRecipient: (next: StealthRecipient | null) => void;
  /** Flow-modal state, held by the composition (it also pauses the quote). */
  flowOpen: boolean;
  setFlowOpen: (open: boolean) => void;
  /** The restored swap record, read here and by the amount group's payout. */
  resumed: ResumedSwap | null;
  setResumed: Dispatch<SetStateAction<ResumedSwap | null>>;
}

/** How long a "Switch to" tap waits for the wallet to report the origin chain. */
export const SWITCH_SUBMIT_WINDOW_MS = 30_000;

/** The submit button: what it says and what a click on it does. */
export interface SwapCta {
  label: string;
  /** Said for the label to a screen reader. */
  spoken?: string;
  /** "useMax" fills the pay field with the balance instead of submitting. */
  action: "submit" | "useMax";
  /** The quote failed, and nothing before that has the button. */
  quoteFailed?: boolean;
}

type ActivityRecipientDisplay = Pick<
  SwapActivityItem["data"],
  "sendRecipientDisplay" | "swapRecipientLabel" | "swapRecipientRetryInput"
>;

type FlowDestination = IntentDestination &
  ActivityRecipientDisplay & {
    sendRecipient?: ResolvedRecipient;
    swapRecipient?: ResolvedRecipient | null;
  };

export interface UseSwapFlowResult {
  handleMarketSubmit: () => Promise<void>;
  handleConfirmSwap: () => void;
  handleCancelSign: () => void;
  /** The amount on screen differs from the held quote's; submit waits for the re-quote. */
  quoteStale: boolean;
  handleCloseFlow: () => void;
  handleStartOver: () => void;
  flowReopenable: boolean;
  flowDestination: FlowDestination;
  /** Whose keys the modal's Stealth ending describes, bound like `flowDestination`. */
  flowStealthPayee: "self" | "other";
  executionStartTime: number | null;
  fillStartedAt?: number;
  expectedFillSeconds?: number;
  resumedDeposit: DepositActivity | null;
  /** The one CTA, from one precedence chain: label and action cannot disagree. */
  cta: SwapCta;
  needsChainSwitch: boolean;
}

export function useSwapFlow({
  prefill,
  sendRecipient,
  intent,
  isConnected,
  address,
  connectedChainId,
  fromChainId,
  toChainId,
  fromToken,
  toToken,
  routeCheck,
  expandedRoute,
  snapshotRoute,
  applyRoute,
  amount,
  amountBigInt,
  sliding,
  slideAsks,
  insufficientBalance,
  currentBalance,
  balanceFills,
  routeMaxOffered,
  excessiveSlippage,
  lossCopy,
  orderOutOfBounds,
  setAmount,
  anchorReceive,
  selectedSettlement,
  settlement,
  settlementFix,
  destination,
  swapRecipientLabel,
  swapRecipient,
  swapRecipientRetryInput,
  restoreSwapRecipient,
  hostRecipientCurrent = true,
  recipientMissing,
  recipientInvalid,
  restoreSettlement,
  clearRecipient,
  restoreRecipientTag,
  restoreRefundAddress,
  stealthPayee,
  restoreStealthRecipient,
  flowOpen,
  setFlowOpen,
  resumed,
  setResumed,
}: UseSwapFlowParams): UseSwapFlowResult {
  const look = useLook();
  const { showToast } = useToast();
  const { switchChainAsync } = useSwitchChain();

  const [executionStartTime, setExecutionStartTime] = useState<number | null>(null);
  const owner = intent.quotedAddress ?? address;
  const readTiming = () => listLocalSwaps(owner).find((row) => row.id === intent.intentId)?.data;
  const storedFillStartedAt = useSyncExternalStore(
    subscribeLocalActivity,
    () => readTiming()?.fillStartedAt,
    () => undefined,
  );
  const [observedPayment, setObservedPayment] = useState<{
    owner: string | undefined;
    id: string;
    startedAt: number;
  }>();
  const liveFillStartedAt =
    observedPayment?.owner === owner && observedPayment?.id === intent.intentId
      ? observedPayment?.startedAt
      : undefined;
  const fillStartedAt = storedFillStartedAt ?? liveFillStartedAt;
  const paymentObserved = hasPaymentProgress(intent.status, intent.substatus);
  useLayoutEffect(() => {
    if (!intent.intentId || liveFillStartedAt !== undefined || !paymentObserved) return;
    setObservedPayment({
      owner,
      id: intent.intentId,
      startedAt: storedFillStartedAt ?? Date.now(),
    });
  }, [intent.intentId, liveFillStartedAt, owner, paymentObserved, storedFillStartedAt]);
  const expectedFillSeconds =
    intent.quote?.expectedFillSeconds ?? readTiming()?.expectedFillSeconds;
  // The destination the EXECUTED order was dispatched with, bound at confirm
  // time and held until the intent resets. The modal's ending (stealth claim
  // note vs explorer link) must describe the order that ran, never the live
  // toggle: flowReopenable invites closing the modal and returning to the
  // form, where nothing stops the settlement mode changing mid-flight. Read
  // through `flowDestination` below; null whenever no order is in flight. A
  // resumed order was never confirmed here, so its bound copy is the record's
  // (`resumedDestination` below).
  const [executedDestination, setExecutedDestination] = useState<FlowDestination | null>(null);
  // Bound and released with `executedDestination`: who the dispatched Stealth
  // order pays, which the live form can no longer change.
  const [executedPayee, setExecutedPayee] = useState<"self" | "other" | null>(null);

  /**
   * True while the panel is showing a RESUMED intent, i.e. one restored from the
   * stored record rather than quoted in this session.
   *
   * Derived from the id rather than tracked as its own boolean, so it cannot get
   * out of step: the moment `intent.intentId` changes or clears, this is false.
   */
  const isResumedIntent = resumed !== null && resumed.intentId === intent.intentId;

  // Tag labels on a held quote describe its accepted recipient, not edits to
  // the form behind the modal. The quote remains the funding authority.
  const sendRecipientDisplay =
    sendRecipient && prefill?.fromSend ? prefill.sendRecipientDisplay : undefined;
  const quotedDestination: FlowDestination = {
    ...destination,
    recipientTag: intent.quote ? intent.quote.recipientTag : destination.recipientTag,
    ...(sendRecipientDisplay && { sendRecipientDisplay, sendRecipient }),
    ...(swapRecipientLabel && { swapRecipientLabel, swapRecipientRetryInput, swapRecipient }),
  };

  /**
   * Deposit facts for a RESUMED deposit swap, so the flow modal can rebuild the
   * one screen the user has to act on. Null for everything else.
   *
   * Gated on `isResumedIntent`, which keys it to the intent id, for the same
   * reason `selectPayoutSource` is: an address that outlived its swap would be
   * rendered against a trade that never had one, and this address is the thing
   * the user is about to send real funds to.
   */
  const resumedDeposit = isResumedIntent ? resumed.deposit : null;

  /**
   * The destination a RESUMED order was dispatched with, from its record. Plays
   * the part `executedDestination` plays for an order confirmed in this session,
   * since a resumed one never passes through confirm. Keyed to the intent id via
   * `isResumedIntent`, like the deposit facts above, so it stops applying the
   * moment the resumed intent resets.
   */
  const resumedDestination = isResumedIntent ? resumed.destination : null;

  // Apply a Retry prefill from a history row. Runs once per distinct nonce (an
  // explicit Retry click), so it never fires on ordinary re-renders and cannot
  // clobber mid-typing edits. Resolves each token address to a selectable Token
  // on its chain; if a leg cannot be resolved (unknown/unsupported token or a
  // non-EVM chain), it leaves the panel untouched and tells the user.
  const appliedPrefillNonce = useRef<number | null>(null);
  const routeBeforeSend = useRef<
    (SwapRouteLegs & { selectedSettlement: SettlementType | null }) | null
  >(null);
  useEffect(() => {
    if (!prefill || prefill.nonce === appliedPrefillNonce.current) return;
    appliedPrefillNonce.current = prefill.nonce;
    if (
      prefill.fromAmount === "" &&
      (flowOpen ||
        intent.receipt.phase === "may-have-moved" ||
        !["idle", "quoting", "quoted", "expired", "failed"].includes(intent.status))
    ) {
      showToast("Finish your current swap first.", "error");
      return;
    }

    const fromInfo = listedTokenInfo(prefill.fromToken, prefill.fromChainId);
    const toInfo = listedTokenInfo(prefill.toToken, prefill.toChainId);
    const nextFromToken = fromInfo
      ? findTokenBySymbol(prefill.fromChainId, fromInfo.symbol)
      : undefined;
    const nextToToken = toInfo ? findTokenBySymbol(prefill.toChainId, toInfo.symbol) : undefined;
    if (!nextFromToken || !nextToToken) {
      showToast("Couldn't reload that trade. Set it up again.", "error");
      return;
    }
    const recipientTag =
      typeof prefill.recipientTag === "string"
        ? normalizeZkMoneyTag(prefill.recipientTag)
        : undefined;
    if (
      prefill.recipientTag !== undefined &&
      (recipientTag === undefined ||
        !zkMoneyTagValid(recipientTag) ||
        prefill.toChainId !== 1 ||
        nextToToken.symbol !== "DAI" ||
        (prefill.settlement !== undefined && prefill.settlement !== "public"))
    ) {
      showToast("Couldn't reload that trade. Set it up again.", "error");
      return;
    }
    // A history row that paid someone else's keys keeps no keys to pay again,
    // and retrying it as-is would pay this wallet's own keys instead.
    if (
      prefill.stealthPayee === "other" &&
      prefill.stealthRecipient === undefined &&
      !prefill.swapRecipientRetry
    ) {
      showToast("Start that Stealth send again from Send.", "error");
      return;
    }
    if (prefill.stealthRecipient !== undefined && prefill.settlement !== "stealth") {
      showToast("Couldn't reload that trade. Set it up again.", "error");
      return;
    }

    routeBeforeSend.current = prefill.fromSend
      ? (routeBeforeSend.current ?? { ...snapshotRoute(), selectedSettlement })
      : null;
    intent.reset();
    // Restore the order's selected mode even if its route is no longer
    // authorized. It stays selected with its fix shown; no quote is requested
    // until that exact mode is eligible. Shielded remains listed so the flag
    // flip does not require changing the restore path.
    //
    // Pre-live a restored Shielded stays selected and reads "Unavailable";
    // no shielded quote is ever requested, and the server gate would refuse
    // one anyway, fail-closed, before persisting or calling the solver.
    //
    // This IS reachable, unlike an earlier note here claiming otherwise: the
    // prefill mode comes from an activity row, and server history maps
    // settlement_type straight through, so prod D1 can hand back a shielded
    // row from the window when shielded rode the stealth flag.
    restoreSettlement(
      prefill.settlement === "stealth"
        ? "stealth"
        : prefill.settlement === "shielded"
          ? "shielded"
          : "public",
    );
    clearRecipient();
    restoreSwapRecipient?.(prefill.swapRecipientRetry);
    restoreStealthRecipient(prefill.stealthRecipient ?? null);
    restoreRecipientTag(recipientTag ?? "");
    restoreRefundAddress(prefill.refundAddress ?? "");
    applyRoute({
      fromChainId: prefill.fromChainId,
      toChainId: prefill.toChainId,
      fromToken: nextFromToken,
      toToken: nextToToken,
      zkMoneyDestination:
        recipientTag !== undefined || prefill.swapRecipientRetry?.zkMoneyDestination === true,
    });
    if (prefill.cashOutDeficit !== undefined) {
      anchorReceive(prefill.cashOutDeficit, "");
      return;
    }
    if (prefill.fromAmount === "") {
      setAmount("");
      return;
    }
    try {
      setAmount(
        formatTokenAmount(
          BigInt(prefill.fromAmount),
          nextFromToken.decimals,
          nextFromToken.decimals,
        ),
      );
    } catch {
      setAmount("");
    }
    // Keyed on the prefill nonce (the real guard); intent/setters are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill, showToast]);

  // Restore the flow modal for a swap this tab lost.
  //
  // On mobile, deep-linking to the wallet backgrounds the tab and the OS often
  // evicts it. The in-memory intent dies with it, so on return the user lands on
  // a blank trade form and it reads as "the app didn't register that I signed",
  // even though the solver settled server-side. The swap itself was never at
  // risk: the local activity log persists it and polls it to terminal. What was
  // missing was the VIEW, so this rebuilds it from that same record.
  //
  // Order matters. The panel legs go first because the modal reads its amounts
  // and symbols from the panel, not the intent, so adopting the intent first
  // would paint the real status over the DEFAULT pair for a frame. Then the
  // intent is adopted, which re-arms the status poll in useIntent.
  //
  // Only from a clean panel (idle, no modal), only once per wallet, and only
  // for a dispatched, non-terminal, undismissed, recent record. See xochi#339.
  //
  // And only for an intent the Worker still has. A record is written at
  // `executing` before the execute request goes out, so an execute the Worker
  // never accepted leaves a record over a quote row the sweep deletes. Resuming
  // that adopted an id whose every status poll 404s: a modal holding for the
  // poll's whole ceiling with a 404 in the console every 4 s. One status read
  // first, and a 404 hands the record to `reconcileLocalSwap` instead of the
  // modal. Any other answer (a status, a transient failure) resumes as before.
  const resumedForAddress = useRef<string | null>(null);
  // The panel as it is now, read after the status probe: the user may have
  // started a new quote, opened a flow, or switched wallet while it was out.
  const resumeGateRef = useRef({ address, flowOpen, status: intent.status });
  resumeGateRef.current = { address, flowOpen, status: intent.status };
  useEffect(() => {
    if (!address || resumedForAddress.current === address) return;
    if (flowOpen || intent.status !== "idle") return;

    // planResume returns null on a leg it cannot render faithfully, in which
    // case the panel is left alone; the feed still shows and advances the swap.
    const record = findResumableSwap(address);
    const plan = planResume(record);
    if (!plan || !record) return;
    resumedForAddress.current = address;

    void intentAPI
      .getIntentStatus(plan.intentId)
      .catch((err: unknown) => {
        // Not an answer: resume, and leave it to the poll, as before the probe.
        console.error("[useSwapFlow] resume status probe failed", err);
        return null;
      })
      .then((polled) => {
        if (polled && "notFound" in polled) {
          applyLocalSwapReconcile(address, record.id, reconcileLocalSwap(record, polled));
          return;
        }
        const gate = resumeGateRef.current;
        if (gate.address !== address || gate.flowOpen || gate.status !== "idle") return;
        resume(record, plan);
      });
    // Guarded by the ref + the idle check; intent/setters are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, flowOpen, intent.status]);

  const resume = (record: SwapActivityItem, plan: ResumePlan): void => {
    if (!address) return;
    const display = record.data as ActivityRecipientDisplay | undefined;
    const send = display?.sendRecipientDisplay;
    const swapLabel = display?.swapRecipientLabel;

    applyRoute({
      fromChainId: plan.fromChainId,
      toChainId: plan.toChainId,
      fromToken: plan.fromToken,
      toToken: plan.toToken,
      zkMoneyDestination: plan.destination.recipientTag !== undefined,
    });
    setAmount(plan.amount);
    // The served quote is gone and is never synthesized, so the modal's "you
    // receive" would be blank on the success view. Carry the payout the record
    // captured at submit time instead -- a real served number, not an estimate.
    // Stored WITH its intent id so it cannot outlive the swap it describes.
    //
    // The deposit block starts NULL and is only filled in once proven, below.
    // A deposit address restored from storage is a value the user sends real
    // funds to by hand, and localStorage is same-origin mutable state, so it
    // gets the same treatment a live one gets rather than being trusted because
    // it was ours once. Starting null also means no unproven address can flash
    // on screen while the check runs.
    const destination: FlowDestination = {
      ...plan.destination,
      sendRecipientDisplay:
        (send?.mode === "Stealth" || send?.mode === "Shielded") &&
        typeof send.label === "string" &&
        send.label.length <= 255
          ? send
          : undefined,
      swapRecipientLabel:
        typeof swapLabel === "string" && swapLabel.length <= 255 ? swapLabel : undefined,
    };
    setResumed({
      intentId: plan.intentId,
      toAmount: plan.toAmount,
      deposit: null,
      destination,
      stealthPayee: plan.stealthPayee,
    });
    // Elapsed counts from the original submit, not from now: a user ten minutes
    // into a settling swap must not be told they just started.
    setExecutionStartTime(plan.startedAt);

    // Re-prove the stored deposit binding BEFORE anything reads it.
    //
    // `verifyStoredDeposit` (@xochi/client) runs the SAME signature check a live
    // quote gets (`@xochi/signer`'s `verifyDepositAttestation`), plus two binding checks a live quote does not need: the
    // attestation must name this record's intent, and it must name the wallet
    // the record is filed under. The second is what stops a transplant, since an
    // attacker can obtain a perfectly genuine attestation for their OWN deposit
    // quote and paste it into someone else's record; what they cannot do is make
    // it name the victim's wallet.
    //
    // The ADOPT waits on it, and that ordering is the point. The deposit
    // deadline goes across with the adopt because it is what the status poll
    // sizes its ceiling from, and it is a field of the very binding under
    // question: handing it over first meant the poll ran on an unproven number
    // that nothing rolled back when the proof failed, so the poll would keep
    // checking against a deadline sitting beside a countdown built from a
    // different one. Verification is pure local secp256k1 with no RPC, so the
    // wait is a microtask, not a round trip.
    //
    // On failure the deposit block stays null and the deadline is not adopted:
    // the swap still resumes and keeps polling on the flat ceiling, and the
    // modal renders the unavailable view rather than an address. Fail-closed,
    // and loud, because an address that will not verify is either tampering or a
    // bug and both need a human. A record written by a build from before the
    // cutover (camelCase fields) is neither: the client renames it and proves it
    // like any other, and what is adopted is the binding it PROVED
    // (`result.stored`), never `plan.deposit`, which is whatever shape storage
    // held. `verifyStoredDeposit` reads the record as `unknown` and refuses any
    // shape or field type it does not recognise, so a stored record cannot
    // throw out of this chain.
    const adopt = (deposit: DepositActivity | null): void => {
      // `address` is the wallet the record was filed under, and becomes the
      // adopted intent's owner. Without it the panel's activity write would fall
      // back to the live wallet and leak this swap into the next account
      // switched to.
      intent.resume(
        plan.intentId,
        plan.status,
        address,
        deposit?.attested.deposit_deadline ?? null,
        { amount: plan.amountBaseUnits, side: "pay" },
      );
      if (deposit) {
        setResumed((prev) =>
          prev && prev.intentId === plan.intentId ? { ...prev, deposit } : prev,
        );
      }
      setFlowOpen(true);
    };

    Promise.resolve()
      .then(() =>
        verifyStoredDeposit(plan.deposit, DEPOSIT_ATTESTATION_PIN.signer || null, {
          intentId: plan.intentId,
          owner: address,
        }),
      )
      .then((result) => {
        if (result.ok) {
          adopt(result.stored);
          return;
        }
        if (plan.deposit) {
          console.error(
            "[useSwapFlow] Refusing a stored deposit binding that does not verify; " +
              "resuming without a deposit address.",
            { intentId: plan.intentId, kind: result.kind, reason: result.reason },
          );
        }
        adopt(null);
      });
  };

  const recentSwapId = useRef<string | null>(null);

  // Log a submitted swap to the local activity feed. Trading is wallet-first, so
  // the Member-gated history endpoint returns nothing here; persisting locally is
  // what makes the feed reflect the user's own trades. Keyed on intentId+status,
  // so it upserts as the swap advances (executing -> completed) and never logs a
  // quote the user only previewed.
  useEffect(() => {
    // Key the write by the address that OWNED the swap (the account the quote was
    // bound to), never the live wallet. Otherwise an A->B account switch mid-flight
    // would write A's swap (amounts, intent ids, tx hashes) into B's activity log --
    // on a shared device B would see A's trades. Falls back to the live address only
    // before a quote lands (no owner yet).
    const owner = intent.quotedAddress ?? address;
    // Whether to write at all is `shouldCaptureToActivity` (resumeSwap.ts), which
    // documents why a resumed intent must be excluded: it would overwrite the
    // record it was restored FROM with nulls.
    if (
      !shouldCaptureToActivity({
        hasOwner: Boolean(owner),
        hasIntentId: Boolean(intent.intentId),
        isCapturedStatus: CAPTURED_STATUSES.has(intent.status),
        isResumedIntent,
      })
    ) {
      return;
    }
    // Narrowing for TypeScript; both were just checked above.
    if (!owner || !intent.intentId) return;
    // No EVM-only gate here any more. `SwapActivity` types both legs as
    // `SelectableChainId`, so a Tron leg is representable and gets written like
    // any other.
    //
    // What the old `isChainId` skip cost: everything downstream of this write is
    // what survives losing the tab. The activity row, the background status poll
    // in `useLocalActivity`, and `findResumableSwap`, which reopens the flow
    // modal after a mobile eviction (xochi#339). Skipping meant a swap had none
    // of the three and existed only in the memory of one tab. Tron DESTINATION
    // is live, so that was dropping production swaps, and Tron ORIGIN is the
    // flow where losing the tab is the NORMAL case, because the user has to
    // leave the browser for a Tron wallet to send at all.
    if (intent.intentId && executedDestination?.sendRecipientDisplay) {
      rememberSendIntent(intent.intentId, executedDestination.sendRecipientDisplay);
      if (intent.status === "completed" && executedDestination.sendRecipient) {
        rememberRecipient(executedDestination.sendRecipient);
      }
    }
    if (
      executedDestination?.swapRecipient &&
      recentSwapId.current !== intent.intentId &&
      (intent.status !== "failed" || intent.receipt.phase === "may-have-moved")
    ) {
      recentSwapId.current = intent.intentId;
      rememberRecipient(executedDestination.swapRecipient);
    }
    upsertLocalSwap(owner, {
      id: intent.intentId,
      type: "swap",
      timestamp: Date.now(),
      status: toActivityStatus(intent.status),
      intentStatus: intent.status,
      // Null (no status read of this intent yet) writes nothing: a capture write
      // must not clear a withheld verdict the feed's own poll stored.
      ...(intent.legsWithheld === null ? {} : { legsWithheld: intent.legsWithheld }),
      data: {
        fromChainId,
        toChainId,
        fromToken: fromToken.address,
        toToken: toToken.address,
        fromAmount: amountBigInt.toString(),
        toAmount: intent.quote?.toAmount ?? null,
        expectedFillSeconds: intent.quote?.expectedFillSeconds,
        fillStartedAt,
        tier: intent.tierName,
        feeRate: intent.quote?.xochiFeeRate ? parseFloat(intent.quote.xochiFeeRate) : 0,
        txHash: intent.txHash,
        receivingTxHash: intent.receivingTxHash,
        settlementTxHash: intent.settlementTxHash,
        settlementChainId: intent.settlementChainId,
        // Persist only the SDK's safe execution verdict. A quote refusal also
        // has phase `failed`, but must not gain the feed's execution retry.
        substatus:
          intent.status === "failed"
            ? intent.notExecuted
              ? NOT_EXECUTED_SUBSTATUS
              : null
            : intent.substatus,
        // The dispatched order's own mode (bound at confirm), never the live
        // toggle: this effect re-runs on later status/tx-hash transitions, and
        // the toggle can change in between (close the flow, tap Public, or
        // change the route).
        // Re-capturing with the live value would strip a completed stealth
        // row's "Go to claims" action, or fabricate one on a public row. The
        // live value is only the fallback for a capture no confirm preceded.
        settlementType: executedDestination
          ? executedDestination.type === "stealth"
            ? "stealth"
            : "public"
          : settlement,
        recipientTag: executedDestination?.recipientTag ?? intent.quote?.recipientTag,
        ...({
          sendRecipientDisplay: executedDestination?.sendRecipientDisplay,
          swapRecipientLabel: executedDestination?.swapRecipientLabel,
          swapRecipientRetryInput: executedDestination?.swapRecipientRetryInput,
        } satisfies ActivityRecipientDisplay),
        // The marker only, never the keys (see SwapActivity.stealthPayee).
        ...((executedDestination ? executedPayee : stealthPayee) === "other" && {
          stealthPayee: "other" as const,
        }),
        isCrossChain: fromChainId !== toChainId,
        // The VERIFIED deposit binding, stored verbatim, so a resumed swap gets
        // a usable screen back rather than a modal with no address on it.
        //
        // Not a set of loose display fields: localStorage is same-origin
        // mutable state, so whatever is written here has to be re-provable on
        // the way back out, and only the signed fields plus their signature
        // are. `verifyStoredDeposit` is what does that proving.
        //
        // Written only while the quote is still in hand. Once the panel is
        // resumed there IS no quote, and `shouldCaptureToActivity` refuses the
        // write entirely for that case, so this cannot blank an existing block.
        deposit: intent.attestedDeposit,
      },
    });
    // Snapshot the panel state at capture; only re-run when the owner, intent
    // identity, status, or either leg's tx hash changes (upsert is idempotent by
    // id). The fill hash can land a poll after status flips to completed, so
    // track it too or the destination-leg link would be lost.
    // `isResumedIntent` is tracked so the guard above re-evaluates if the panel
    // stops showing a resumed intent while the same effect inputs hold.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    intent.quotedAddress,
    address,
    isResumedIntent,
    intent.intentId,
    intent.status,
    intent.substatus,
    intent.notExecuted,
    intent.legsWithheld,
    intent.txHash,
    intent.receivingTxHash,
    intent.settlementTxHash,
    intent.settlementChainId,
  ]);

  // Close the confirm modal if the account or chain changes while it is open.
  // The intent hook resets the carried quote on the same change (it was bound to
  // the prior wallet); closing the modal keeps the two surfaces in lockstep so a
  // reviewing user can't confirm a quote that no longer matches their wallet.
  useEffect(() => {
    if (flowOpen) setFlowOpen(false);
    // Intentionally keyed only on the wallet context; flowOpen is read, not tracked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, connectedChainId]);

  // Signing binds the EIP-712 domain to the origin chain. Switch once a trade
  // is ready to sign, or before deriving Stealth's chain-scoped keys.
  // Deposit origins never switch. Read the connection's own chain, not
  // wagmi's last configured one (xochi#539).
  const wrongChain = isConnected && isChainId(fromChainId) && connectedChainId !== fromChainId;
  // What a "Switch to" tap was made on. Any edit after the tap (even one undone
  // later), or a wallet that reports the chain only after
  // SWITCH_SUBMIT_WINDOW_MS, drops the tap, so a later switch made by hand
  // never opens the review without a tap of its own.
  const switchForm = JSON.stringify([
    address ?? null,
    fromChainId,
    toChainId,
    fromToken.address,
    toToken.address,
    amount,
    settlement,
    destination,
    stealthPayee,
    swapRecipient?.input ?? null,
    sendRecipient?.input ?? null,
  ]);
  // Origin chain a "Switch to" tap moved the wallet to; that tap submits too.
  const submitAfterSwitch = useRef<{ chainId: number; at: number } | null>(null);
  useEffect(() => {
    submitAfterSwitch.current = null;
  }, [switchForm]);
  // Bumped by each successful switch so the submit effect re-runs even when
  // the wallet reported the chain before the switch promise settled.
  const [switches, setSwitches] = useState(0);
  const needsChainSwitch =
    wrongChain &&
    (settlementFix === "setup" || (intent.canSign && !insufficientBalance && !excessiveSlippage));

  // An order is in flight but the flow modal was closed. The panel then owes
  // the user exactly one thing: the way back in. The CTA reopens the modal and
  // restores current status (trade-widget-mvp.md Phase 5). awaiting_deposit is
  // included on purpose: closing the deposit screen otherwise stranded the
  // deposit address behind a disabled button for the whole acceptance window.
  // A `may-have-moved` ending read with the modal closed is reopenable too: the
  // machine refuses every quote until Reset, and that ending's Close is the reset.
  const flowReopenable =
    !flowOpen &&
    (intent.status === "executing" ||
      intent.status === "bridging" ||
      intent.status === "settling" ||
      intent.status === "awaiting_deposit" ||
      intent.receipt.phase === "may-have-moved");

  // The amount on screen is not the amount the held quote was priced at: the
  // field changed and the replacement quote is still in its debounce or fetch.
  // The held quote stays signable through that window (the machine keeps it
  // `quoted`), so without this a second tap on the CTA -- e.g. right after "Max"
  // rewrote the amount -- would open the confirm flow on the OLD amount.
  // The tag used by review and signing must still match the active zk.money route.
  const tagQuoteStale =
    destination.recipientTag !== undefined &&
    intent.quote?.canSolve === true &&
    intent.quote.recipientTag !== destination.recipientTag;
  const quoteStale =
    tagQuoteStale ||
    (intent.quotedFromAmount !== null && intent.quotedFromAmount !== amountBigInt.toString());

  const hasCurrentSettlementAuthority =
    hostRecipientCurrent &&
    routeCheck.status === "supported" &&
    settlementFix === null &&
    !recipientInvalid &&
    !tagQuoteStale;

  // Invalidate only a quote that is still provably pre-dispatch. During a
  // wallet prompt, cancelSign arbitrates the race with execute: false means the
  // machine already advanced and this hook must not reset or close its order.
  const invalidateHeldQuote = useCallback((): boolean => {
    let cancellable =
      intent.status === "pending" || intent.status === "quoting" || intent.status === "quoted";
    if (intent.status === "signing") cancellable = intent.cancelSign();
    if (!cancellable) return false;

    intent.reset();
    setFlowOpen(false);
    setExecutionStartTime(null);
    setExecutedDestination(null);
    setExecutedPayee(null);
    return true;
  }, [intent.status, intent.cancelSign, intent.reset, setFlowOpen]);

  // Revoke host-directed quotes even outside review. cancelSign guards dispatch.
  useLayoutEffect(() => {
    if (!hostRecipientCurrent) invalidateHeldQuote();
  }, [hostRecipientCurrent, invalidateHeldQuote]);

  // Close the review once the expanded route it was quoted on changes or loses
  // authority. Layout timing: `useIntent` cancels an open wallet prompt in a later
  // effect, after which `cancelSign` can no longer tell it from a dispatched order.
  const reviewedRoute =
    expandedRoute && JSON.stringify([expandedRoute, hasCurrentSettlementAuthority]);
  useLayoutEffect(() => {
    if (flowOpen) invalidateHeldQuote();
    // Keyed only on the route; flowOpen is read, not tracked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewedRoute]);

  // During review, also drop a quote whose route, mode or amount changed.
  useEffect(() => {
    if (hostRecipientCurrent && flowOpen && (!hasCurrentSettlementAuthority || quoteStale)) {
      invalidateHeldQuote();
    }
  }, [
    hostRecipientCurrent,
    flowOpen,
    hasCurrentSettlementAuthority,
    quoteStale,
    invalidateHeldQuote,
  ]);

  const handleMarketSubmit = useCallback(async (): Promise<void> => {
    // Reopen, never re-submit: while an order is in flight the CTA is a view
    // action, and every guard below belongs to submitting a NEW order. Checked
    // before the wallet guard: the progress view reads public status, so a
    // session that drops mid-fill keeps the way back in.
    if (flowReopenable) {
      setFlowOpen(true);
      return;
    }
    if (sliding) return;
    if (!isConnected) {
      showToast(UI.CONNECT_PROMPT, "error");
      return;
    }
    // The selected privacy mode is unavailable. It stays selected (the user's
    // choice is never switched for them) and the button names its fix.
    if (settlementFix !== null && !(settlementFix === "setup" && needsChainSwitch)) return;
    // Wrong network: switch to the origin chain inside this tap, then carry on
    // once the wallet reports it (the effect below). The held quote survives
    // the switch. Never switched without a tap.
    if (needsChainSwitch && isChainId(fromChainId)) {
      try {
        await switchChainAsync({ chainId: fromChainId });
        submitAfterSwitch.current = { chainId: fromChainId, at: Date.now() };
        setSwitches((n) => n + 1);
      } catch {
        showToast(`Switch to ${EXTENDED_CHAIN_NAMES[fromChainId]}`, "error");
      }
      return;
    }
    if (!hasCurrentSettlementAuthority) {
      invalidateHeldQuote();
      return;
    }
    if (intent.canAllocateDepositRoute) {
      if (insufficientBalance) {
        showToast(`Not enough ${tokenLabel(fromToken.symbol)}`, "error");
        return;
      }
      if (excessiveSlippage) {
        showToast(lossCopy.line, "error");
        return;
      }
      setExecutedDestination(quotedDestination);
      setExecutedPayee(stealthPayee);
      if (await intent.allocateDepositRoute()) {
        setFlowOpen(true);
      } else {
        setExecutedDestination(null);
        setExecutedPayee(null);
      }
      return;
    }
    if (!intent.canSign) {
      showToast("Get a quote first", "error");
      return;
    }
    if (quoteStale) {
      showToast("Updating quote…", "info");
      return;
    }
    if (insufficientBalance) {
      showToast(`Not enough ${tokenLabel(fromToken.symbol)}`, "error");
      return;
    }
    if (excessiveSlippage) {
      showToast(lossCopy.line, "error");
      return;
    }
    setFlowOpen(true);
  }, [
    sliding,
    isConnected,
    flowReopenable,
    needsChainSwitch,
    fromChainId,
    switchChainAsync,
    intent.canSign,
    quoteStale,
    quotedDestination,
    stealthPayee,
    intent.canAllocateDepositRoute,
    intent.allocateDepositRoute,
    insufficientBalance,
    fromToken.symbol,
    excessiveSlippage,
    lossCopy.line,
    settlementFix,
    hasCurrentSettlementAuthority,
    invalidateHeldQuote,
    showToast,
    setFlowOpen,
  ]);

  // The tap that switched the network also submits, on the first render that
  // sees the wallet on the origin chain. Declared after the wallet-context
  // effect above, so that effect has already run for this chain change and
  // cannot close the flow this opens. A late chain report drops the pending
  // tap; a form edit already has (above).
  useEffect(() => {
    const pending = submitAfterSwitch.current;
    if (pending === null) return;
    if (pending.chainId !== fromChainId || Date.now() - pending.at > SWITCH_SUBMIT_WINDOW_MS) {
      submitAfterSwitch.current = null;
      return;
    }
    if (connectedChainId !== pending.chainId || needsChainSwitch) return;
    submitAfterSwitch.current = null;
    void handleMarketSubmit();
  }, [switches, connectedChainId, fromChainId, needsChainSwitch, handleMarketSubmit]);

  // Leaving Send discards a held quote and clears the payee from the shared Swap form.
  // A dispatched order keeps the display data captured with its execution destination.
  useEffect(() => {
    const previousRoute = routeBeforeSend.current;
    if (previousRoute && prefill == null) {
      const cancelled = invalidateHeldQuote();
      if (executedDestination && !cancelled) return;
      routeBeforeSend.current = null;
      restoreSettlement(previousRoute.selectedSettlement);
      clearRecipient();
      restoreSwapRecipient?.(undefined);
      restoreStealthRecipient(null);
      restoreRecipientTag("");
      applyRoute(previousRoute);
      setAmount("");
    }
  }, [
    prefill,
    invalidateHeldQuote,
    executedDestination,
    restoreSettlement,
    clearRecipient,
    restoreSwapRecipient,
    restoreStealthRecipient,
    restoreRecipientTag,
    applyRoute,
    setAmount,
    anchorReceive,
  ]);

  // Confirm in the modal -> sign. Recheck exact route and settlement authority
  // here, at the dispatch boundary, rather than trusting the panel button that
  // opened the modal. Outcomes (executing/failed/completed) flow back through
  // intent status and the modal renders them; no toast, no closing here.
  const handleConfirmSwap = useCallback((): void => {
    if (!hasCurrentSettlementAuthority || !intent.canSign || quoteStale) {
      invalidateHeldQuote();
      return;
    }
    // The quote refreshed under the open review and now loses too much: back to
    // the panel, which holds that quote and says why.
    if (excessiveSlippage) {
      setFlowOpen(false);
      return;
    }
    // Only the quote this review shows: one that landed since is drawn first.
    if (!intent.sign(intent.quote)) return;
    setExecutionStartTime(Date.now());
    setExecutedDestination(quotedDestination);
    setExecutedPayee(stealthPayee);
  }, [
    hasCurrentSettlementAuthority,
    intent.canSign,
    quoteStale,
    excessiveSlippage,
    intent.sign,
    intent.quote,
    invalidateHeldQuote,
    setFlowOpen,
    quotedDestination,
    stealthPayee,
  ]);

  // A dismissed wallet prompt has not dispatched anything. End the machine's
  // ceremony immediately and release the destination snapshot so the same
  // reviewed quote can be signed again or the form can be edited safely.
  const handleCancelSign = useCallback((): void => {
    // Ignored once the execute is out: that order keeps its destination.
    if (!intent.cancelSign()) return;
    setExecutionStartTime(null);
    setExecutedDestination(null);
    setExecutedPayee(null);
  }, [intent]);

  // Single close for the flow modal.
  //
  // Terminal phases reset outright. The `pending` phase -- the "Still confirming,
  // you can safely close this" screen -- ALSO resets, because the panel otherwise
  // stays welded to an intent that may never terminalize: `settling` is in both
  // LOADING_STATES and QUOTE_BUSY_STATES, so the submit button sits disabled on
  // "Settling..." and every new quote request is suppressed for the rest of the
  // session. A stealth swap held at `settling` (xochi#353) therefore told the user
  // it was safe to close and then silently took trading away from them, with a
  // page reload as the only exit.
  //
  // Losing the modal's copy of the intent is safe here precisely because the
  // screen we are closing says so: the swap is already recorded in the local
  // activity log, which polls it to a terminal state on its own and toasts on
  // completion (useLocalActivity). Mid-flight phases that still need the modal
  // (signing, submitting) are untouched.
  //
  // `may-have-moved` resets like `failed`: it is terminal, the poll has stopped,
  // and the machine refuses every quote until Reset, so holding it would weld
  // the panel the same way. The swap stays in the local activity log, which is
  // where that screen sends the user. `not-sent` does NOT reset: its signed
  // request stays executable until it expires (an embedding page the signature
  // passed through can still send it), so a new order beside it could execute
  // both. The panel keeps watching it, and "View order progress" reopens it.
  const handleCloseFlow = useCallback((): void => {
    setFlowOpen(false);
    // Closing is an explicit "I am done watching this one". Record it so the
    // resume effect never reopens this swap on a later load, even while it is
    // still in flight -- otherwise an unrelated reload would put the modal back
    // in the user's face. Written against the account that OWNED the swap, for
    // the same reason the activity log is (an A->B switch must not write into
    // B's storage). Dismissal is per intent id, so a NEW swap still resumes.
    //
    // The status goes with it because the id alone is not enough to tell the two
    // closes apart: it is minted at QUOTE time and reused by execute, so backing
    // out of the confirm modal and then swapping for real happens under ONE id.
    // `dismissResumableSwap` keeps that rule, and only records a dispatched swap.
    const owner = intent.quotedAddress ?? address;
    if (intent.intentId) dismissResumableSwap(owner, intent.intentId, intent.status);
    // The machine's receipt phase, the same one SwapFlowModal renders, so
    // `settling` while reconciling reads as `pending` here too -- otherwise the
    // `pending` branch below could never run and the user would be closing the
    // "safe to close" screen while the panel decided they were mid-flight.
    const phase = intent.receipt.phase;
    if (
      phase === "success" ||
      phase === "refunded" ||
      phase === "failed" ||
      phase === "may-have-moved" ||
      phase === "pending"
    ) {
      intent.reset();
      setExecutionStartTime(null);
      setExecutedDestination(null);
      setExecutedPayee(null);
      // `resumed` needs no clearing here: it is keyed to the intent id, so the
      // reset above already stops it applying. Left to be dropped on the next
      // resume rather than cleared on one of several exit paths, since missing
      // one of those is what let a stale payout render in the first place.
    }
  }, [intent, address, setFlowOpen]);

  /**
   * Abandon a deposit swap whose window has closed and free the panel to quote
   * again.
   *
   * Deliberately NOT what `handleCloseFlow` does. That one holds the intent at
   * the deposit phase on purpose, because a deposit may still be in flight and
   * dropping the intent would drop the only thing watching for it. The cost is
   * that the panel stays in `awaiting_deposit`, which suppresses re-quoting, so
   * the closed-window copy telling the user to start again asked for something
   * the state machine refuses.
   *
   * Past the deadline that trade-off flips: the window is closed, a late deposit
   * is refunded rather than filled, and there is no fill left to watch for. So
   * this resets unconditionally and the user gets a working panel back. It is
   * user-initiated, which is the same distinction the #857 refresh budget draws:
   * a fresh quote mints a fresh deposit address, and that is the point here
   * rather than an accident of an idle tab.
   */
  const handleStartOver = useCallback((): void => {
    setFlowOpen(false);
    const owner = intent.quotedAddress ?? address;
    if (intent.intentId) dismissResumableSwap(owner, intent.intentId, intent.status);
    intent.reset();
    setExecutionStartTime(null);
    setExecutedDestination(null);
    setExecutedPayee(null);
  }, [intent, address, setFlowOpen]);

  // In flight with the modal closed: the CTA is the way back into the
  // progress view, so it must read as one (Phase 5), and it outranks the
  // status label the loading branch below would print on a dead button. It
  // also outranks the connect prompt: the progress view reads public status
  // and needs no wallet, so a session that drops mid-fill must not swap the
  // way back in for "Connect wallet".
  //
  // An amount over the balance has exactly one next step, so the CTA names it
  // and performs it rather than stating the problem on a dead button -- but only
  // when there is a balance to fill. An unread balance is not an empty one, and
  // a Max of 0 (nothing there, or less than the field can write) would erase the
  // typed amount; both keep a dead CTA that says which case it is. Where the
  // route's most is the smaller, its own Max stands alone, by the decline.
  const useMaxCta: SwapCta | null = balanceFills
    ? {
        label: "Max",
        spoken: `Max: ${presetAmountText(currentBalance ?? 0n, fromToken.decimals)} ${tokenLabel(fromToken.symbol)}`,
        action: "useMax",
      }
    : null;
  const tagDestination = destination.recipientTag !== undefined;
  // A name fits the button; an address does not, and Confirm shows it to check.
  const namedSwapLabel =
    tagDestination || !swapRecipientLabel
      ? undefined
      : /^(0x|st:eth:|T[1-9A-HJ-NP-Za-km-z]{4})/.test(swapRecipientLabel)
        ? "Review swap"
        : `Swap to ${swapRecipientLabel}`;
  const ctaChoice: string | SwapCta = flowReopenable
    ? "View order progress"
    : !isConnected
      ? intent.quote?.preview && intent.quote.canSolve
        ? "Connect wallet to continue"
        : UI.CONNECT_WALLET
      : intent.isLoading
        ? getStatusLabel(intent.status)
        : routeCheck.status === "unsupported"
          ? "Route not supported"
          : orderOutOfBounds && !sliding
            ? "Adjust amount"
            : settlementFix !== null && settlementFix !== "setup"
              ? SETTLEMENT_FIX_BUTTON[settlementFix]
              : recipientMissing
                ? tagDestination
                  ? look === "candidate-d"
                    ? "Enter zk.money tag"
                    : "Enter tag"
                  : "Add recipient address"
                : recipientInvalid
                  ? tagDestination
                    ? "Check the tag"
                    : "Check recipient address"
                  : sliding || slideAsks
                    ? intent.quote
                      ? "Updating quote..."
                      : "Getting quote..."
                    : !amount || amountBigInt === 0n
                      ? "Enter amount"
                      : insufficientBalance && !routeMaxOffered
                        ? (useMaxCta ??
                          (currentBalance === null ? "Balance not loaded" : "Insufficient balance"))
                        : excessiveSlippage
                          ? lossCopy.title
                          : needsChainSwitch
                            ? `Switch to ${EXTENDED_CHAIN_NAMES[fromChainId]}`
                            : intent.canAllocateDepositRoute
                              ? intent.error
                                ? "Try reserving route again"
                                : (namedSwapLabel ?? "Review & reserve route")
                              : intent.error
                                ? { label: "Quote failed", action: "submit", quoteFailed: true }
                                : intent.canSign || settlementFix === "setup"
                                  ? quoteStale && intent.canSign
                                    ? "Updating quote..."
                                    : sendRecipientDisplay
                                      ? `Send ${formatTokenAmount(amountBigInt, fromToken.decimals, fromToken.decimals)} ${tokenLabel(fromToken.symbol)} with ${sendRecipientDisplay.mode}`
                                      : tagDestination
                                        ? "Review swap"
                                        : (namedSwapLabel ??
                                          (fromChainId !== toChainId &&
                                          fromToken.symbol === toToken.symbol
                                            ? `Bridge ${tokenLabel(fromToken.symbol)}`
                                            : `Swap ${tokenLabel(fromToken.symbol)} ${GLYPH.flow} ${tokenLabel(toToken.symbol)}`))
                                  : intent.quote?.quoteKind === "preview"
                                    ? "Indicative quote only"
                                    : intent.quote?.quoteKind === "firm"
                                      ? "Execution unavailable"
                                      : "Getting quote...";
  const cta: SwapCta =
    typeof ctaChoice === "string" ? { label: ctaChoice, action: "submit" } : ctaChoice;

  return {
    handleMarketSubmit,
    cta,
    quoteStale,
    handleConfirmSwap,
    handleCancelSign,
    handleCloseFlow,
    handleStartOver,
    flowReopenable,
    // What the flow modal renders: the dispatched order's own destination
    // while one is in flight (bound at confirm, or restored from the record on
    // a resume), the live form's otherwise. Never the live toggle for an
    // executed order (see executedDestination above).
    flowDestination: executedDestination ?? resumedDestination ?? quotedDestination,
    flowStealthPayee:
      executedPayee ?? (isResumedIntent ? (resumed.stealthPayee ?? "self") : null) ?? stealthPayee,
    executionStartTime,
    fillStartedAt,
    expectedFillSeconds,
    resumedDeposit,
    needsChainSwitch,
  };
}
