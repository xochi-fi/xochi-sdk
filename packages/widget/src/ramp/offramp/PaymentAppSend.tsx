/**
 * PaymentAppSend
 *
 * Trade/Cash out: cash Base USDC out to the user's own payment-app account
 * through a Peer maker deposit (W4, #177).
 *
 *   edit   -> Base USDC amount, payout currency, and live payment-app rails;
 *   review -> platform, currency, own-account payee (masked once entered),
 *             deposit amount, approximate payout and the public Base
 *             transaction; a stale estimate cannot be confirmed;
 *   order  -> explicit wallet approvals one at a time, then progress from
 *             chain and indexer facts, and withdrawal of unmatched USDC.
 *
 * The payee handle lives in this component's state until the review is
 * confirmed, then only in S5's provider-private store.
 */

import { useCapabilities } from "../../hooks/useCapabilities.js";
import { usePublicBalances } from "../../hooks/usePublicBalances.js";
import { cashOutFundingRoutes, embedOffer } from "../../pages/trade/embedParams.js";
import type { SwapPrefill } from "../../pages/trade/useSwapFlow.js";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useAccount, useConfig } from "wagmi";
import { skipToken, useQuery } from "@tanstack/react-query";
import { tokenLabel } from "@xochi/client";
import { formatBalance, formatTokenAmount, twoCents } from "../../utils/format.js";
import { TIMEOUTS } from "../../config.js";
import { hasStealthClaim } from "../../lib/stealthClaimMarks.js";
import { AmountSlider } from "../../components/AmountSlider.js";
import { InfoPopover } from "../../components/InfoPopover.js";
import { RampFacts, RAMP_PRIVACY_SUMMARY } from "../availability/RampDisclosure.js";
import { HoldButton } from "../../components/HoldButton.js";
import { userPresent } from "../../lib/userPresence.js";
import { shortAmount } from "../../components/ActivityRow.js";
import { AddressValue } from "../../components/AddressValue.js";
import { IconButton, IconLink, PencilIcon, RefreshIcon } from "../../components/Icons.js";
import { FlowArrow, RailMark, TokenMark } from "../../components/Marks.js";
import { Elapsed, StepProgress } from "../../components/StepProgress.js";
import { listLocalOfframps } from "./localOfframps.js";
import { RailChoice, RailPicker } from "../availability/RailTiles.js";
import type { RampOffer } from "@xochi/client";
import {
  formatRampTime,
  overallCard,
  parseRampAmount,
  preferredRail,
  RAIL_NAMES,
  railCard,
  type RailCard,
} from "../availability/model.js";
import {
  canaryCapError,
  canWithdraw,
  estimateSecondsLeft,
  formatEstimate,
  formatFiat,
  formatUsdc,
  CASH_OUT_SLOW_MS,
  CASH_OUT_STEPS,
  orderProgress,
  payeeError,
  usdcDecimal,
  WALLET_ACTION_LABELS,
} from "./model.js";
import { BASE_CHAIN_ID, createLiveOfframpPort, OfframpPortContext } from "./port.js";
import { Chevron } from "../../components/Chevron.js";
import { useOfframp, type OfframpOrder, type OfframpQuote } from "./useOfframp.js";
import { useOfframpRails, wantsAccount } from "./useOfframpRails.js";
import { lastRampRail, rememberRampRail } from "../availability/lastRail.js";
import { minimumPayout } from "../peer/marketRate.js";
import { isPayoutCurrency, SMALLEST_PURCHASE } from "../peer/payouts.js";
import { usePreferences } from "../../hooks/usePreferences.js";
import { baseTxUrl } from "../peer/TxReceipt.js";

type Flow = ReturnType<typeof useOfframp>;
type Drag = "beside" | "under" | undefined;

interface PaymentAppSendProps {
  /** Whether this surface is the visible one; hidden surfaces read nothing. */
  active: boolean;
  recoveryOnly?: boolean;
  /** Host payout default; else the display currency. Either only when this port pays it. */
  fiatCurrency?: string;
  onConnectRequest?: () => void;
  swapToBaseUsdcHref?: string;
  onFund?: (prefill: Omit<SwapPrefill, "nonce">) => void;
  /**
   * Wallets this tab paid a Xochi Stealth claim out to (lowercase, in memory).
   * Claims from earlier sessions come from stealthClaimMarks when storage works.
   */
  stealthClaimedTo?: ReadonlySet<string>;
}

function useOfframpPort() {
  const injected = useContext(OfframpPortContext);
  const config = useConfig();
  return useMemo(() => injected ?? createLiveOfframpPort(config), [injected, config]);
}

export function PaymentAppSend({
  active,
  recoveryOnly = false,
  fiatCurrency,
  onConnectRequest,
  swapToBaseUsdcHref,
  onFund,
  stealthClaimedTo,
}: PaymentAppSendProps) {
  const port = useOfframpPort();
  const { address } = useAccount();
  return (
    <WalletPaymentAppSend
      key={address}
      address={address}
      port={port}
      active={active}
      recoveryOnly={recoveryOnly}
      fiatCurrency={fiatCurrency}
      onConnectRequest={onConnectRequest}
      swapToBaseUsdcHref={swapToBaseUsdcHref}
      onFund={onFund}
      stealthLinked={
        !!address && (!!stealthClaimedTo?.has(address.toLowerCase()) || hasStealthClaim(address))
      }
    />
  );
}

function WalletPaymentAppSend({
  active,
  recoveryOnly = false,
  fiatCurrency,
  address,
  onConnectRequest,
  swapToBaseUsdcHref,
  onFund,
  port,
  stealthLinked,
}: PaymentAppSendProps & {
  address?: string;
  port: ReturnType<typeof useOfframpPort>;
  stealthLinked?: boolean;
}) {
  const flow = useOfframp(port, address, active, recoveryOnly);
  const [reviewDraft, setReviewDraft] = useState<ReviewDraft>();
  /** Bumped when a shown estimate lapses: the rails are read again and re-estimated. */
  const [lapses, setLapses] = useState(0);
  const lastLapse = useRef(0);
  /** An automatic renewal ran and no estimate has landed since. */
  const autoRenewed = useRef(false);
  const shownQuote = flow.view.kind === "review" ? flow.view.quote : undefined;
  useEffect(() => {
    autoRenewed.current = false;
  }, [shownQuote]);
  const [app, setApp] = useState<string>();
  /** The disclosures the hold names, behind the (i) beside the slider. */
  const termsId = useId();
  useEffect(() => {
    if (flow.view.kind !== "order") return;
    setReviewDraft(undefined);
    setApp(undefined);
  }, [flow.view.kind]);
  const [editAmount, setEditAmount] = useState("");
  /** The slider is held, on a line that had its payout beside the amount or under it. */
  const [drag, setDrag] = useState<Drag>();
  const currencies = port.payoutCurrencies();
  const [editCurrency, setEditCurrency] = useState<string>();
  // The host's currency, else the chosen display currency; still once an app or an amount is in.
  const { preferences } = usePreferences();
  const opening = fiatCurrency ?? preferences.currency;
  const [held, setHeld] = useState(opening);
  if (held !== opening && app === undefined && editAmount === "") setHeld(opening);
  const currency =
    currencies.find((code) => code === editCurrency) ??
    currencies.find((code) => code === held) ??
    currencies[0];
  // No app pays the display currency: USD, once Peer says an app pays that.
  // Never in place of a currency the host set or the user picked.
  const fallback =
    editCurrency === undefined && fiatCurrency === undefined && currency !== currencies[0]
      ? currencies[0]
      : undefined;
  // The line above the hold is all that says what it signs: any difference stops it.
  const repricing =
    shownQuote !== undefined &&
    (drag !== undefined ||
      shownQuote.offer.rail.id !== app ||
      shownQuote.intent.fiat.currency !== currency ||
      shownQuote.intent.exact.money.atomic !== parseRampAmount(editAmount));

  return (
    <section className="ramp-rails" aria-label="Cash out">
      {recoveryOnly && flow.view.kind !== "order" && (
        <p className="send-note" role="status">
          {flow.runtimeFailed ? "Status unavailable. Reload." : "Checking cash-out status…"}
        </p>
      )}
      {!recoveryOnly && flow.view.kind !== "order" && (
        <EditStep
          key={address}
          flow={flow}
          account={address}
          active={active}
          amountText={editAmount}
          setAmountText={setEditAmount}
          drag={drag}
          setDrag={setDrag}
          currency={currency}
          setCurrency={setEditCurrency}
          fallback={fallback}
          onFallback={setHeld}
          selected={app}
          setSelected={setApp}
          onConnectRequest={onConnectRequest}
          swapToBaseUsdcHref={swapToBaseUsdcHref}
          onFund={onFund}
          quote={shownQuote}
          termsId={termsId}
          repricing={repricing}
          lapses={lapses}
        />
      )}
      {!recoveryOnly && flow.view.kind === "review" && (
        <ReviewStep
          flow={flow}
          quote={flow.view.quote}
          termsId={termsId}
          repricing={repricing}
          draft={
            reviewDraft?.rail === flow.view.quote.offer.rail.id
              ? reviewDraft
              : { rail: flow.view.quote.offer.rail.id, payee: "" }
          }
          setDraft={setReviewDraft}
          stealthLinked={stealthLinked}
          onLapsed={(asked) => {
            // Renewed in place: the review stays (and what is typed in it)
            // while the rails are read again and the app re-estimated. On its
            // own only while someone is here, and never twice in a row at once
            // (an estimate stale on arrival would otherwise loop).
            // One automatic renewal per estimate that landed: a renewal that
            // brings none (or another lapse at once) waits for the user.
            const now = Date.now();
            if (
              !asked &&
              (!userPresent(now) || autoRenewed.current || now - lastLapse.current < 5_000)
            )
              return false;
            autoRenewed.current = !asked;
            lastLapse.current = now;
            setLapses((n) => n + 1);
            return true;
          }}
        />
      )}
      {flow.view.kind === "order" &&
        (flow.approvalHidden ? (
          <button type="button" className="send-secondary" onClick={flow.resumeApproval}>
            Resume approval
          </button>
        ) : (
          <OrderStep flow={flow} order={flow.view.order} recoveryOnly={recoveryOnly} />
        ))}
      {flow.notice && (
        <p className="send-field__error" role="alert">
          {flow.notice}
        </p>
      )}
    </section>
  );
}

/** A payout figure without its code: the currency control beside it says that. */
function payout({ atomic, asset }: OfframpQuote["preview"]["receive"]): string {
  if (asset.kind !== "fiat") return "Unknown";
  return formatEstimate(atomic, asset.currency, asset.decimals).replace(` ${asset.currency}`, "");
}

/** A figure being read, as wide as the one it replaces (`like`). */
function Pending({ like }: { like?: string }) {
  return (
    <span
      className="skeleton cash-pending"
      style={like === undefined ? undefined : { width: `${like.length}ch` }}
    />
  );
}

/** Whether an estimate has lapsed. Flips exactly at expiry: one timer, no ticking. */
function useLapsed(preview: OfframpQuote["preview"]): boolean {
  const port = useOfframpPort();
  const [now, setNow] = useState(() => port.now());
  const stale = estimateSecondsLeft(preview, now) === 0;
  useEffect(() => {
    if (stale) return;
    const at = Date.parse(preview.expires_at);
    const timer = setTimeout(() => setNow(port.now()), Math.max(0, at - port.now()) + 1);
    return () => clearTimeout(timer);
  }, [port, preview, stale]);
  return stale;
}

function EstimateFacts({
  quote,
  repricing,
  onChangeAccount,
}: {
  quote: OfframpQuote;
  repricing: boolean;
  /** Replaces the registered account; absent while the order is being confirmed. */
  onChangeAccount?: () => void;
}) {
  const { preview, registeredPayee } = quote;
  const stale = useLapsed(preview);
  const fiat = preview.receive.asset;
  const fees = preview.fees.filter((f) => BigInt(f.money.atomic) > 0n);
  // EUR and GBP follow the market: the floor the deposit is encoded with.
  const least =
    fiat.kind === "fiat" && isPayoutCurrency(fiat.currency)
      ? minimumPayout(fiat.currency, preview.receive.atomic)
      : undefined;
  // With its code: beside a USDC amount, a bare figure reads as the smallest order.
  const minimum =
    fiat.kind === "fiat" && least !== undefined
      ? formatFiat(least, fiat.currency, fiat.decimals)
      : undefined;
  return (
    <dl className="cash-facts">
      {minimum !== undefined && (
        <div>
          <dt>Minimum</dt>
          <dd>{repricing ? <Pending /> : minimum}</dd>
        </div>
      )}
      {fees.map(({ code, money }, i) => (
        <div key={i}>
          <dt>{code === "peer_fee" ? "Peer fee" : code === "maker_fee" ? "Rate fee" : "Fee"}</dt>
          <dd>{repricing ? <Pending /> : formatUsdc(money.atomic)}</dd>
        </div>
      ))}
      <div>
        <dt className="sr-only">Estimate</dt>
        <dd role="status">
          {repricing
            ? "Getting estimate…"
            : stale
              ? "Expired"
              : `Valid until ${formatRampTime(preview.expires_at)}`}
        </dd>
      </div>
      {registeredPayee !== undefined && (
        <div>
          <dt>Payout account</dt>
          <dd>{registeredPayee}</dd>
          <dd>
            <IconButton
              label="Use a different account"
              className="cash-facts__edit"
              disabled={!onChangeAccount}
              onClick={onChangeAccount}
            >
              <PencilIcon />
            </IconButton>
          </dd>
        </div>
      )}
    </dl>
  );
}

/** How long the ring stays; its fade in offramp.css ends with it. */
const SWITCHED_MS = 1_000;

function EditStep({
  flow,
  account,
  active,
  onConnectRequest,
  swapToBaseUsdcHref,
  onFund,
  amountText,
  setAmountText,
  drag,
  setDrag,
  currency,
  setCurrency,
  fallback,
  onFallback,
  selected,
  setSelected,
  quote,
  termsId,
  repricing,
  lapses,
}: {
  flow: Flow;
  account: string | undefined;
  active: boolean;
  /** The estimate under review: its figures show here, its account and hold below. */
  quote?: OfframpQuote;
  termsId: string;
  /** That review is still for the amount, currency or app just changed from. */
  repricing: boolean;
  /** Bumped when a shown estimate lapsed: read the rails again and re-estimate. */
  lapses: number;
  onConnectRequest?: () => void;
  swapToBaseUsdcHref?: string;
  onFund?: (prefill: Omit<SwapPrefill, "nonce">) => void;
  amountText: string;
  setAmountText: (value: string) => void;
  drag: Drag;
  setDrag: (drag: Drag) => void;
  currency: string;
  setCurrency: (value: string) => void;
  /** Shown instead of `currency` when only this one has an app. */
  fallback: string | undefined;
  onFallback: (value: string) => void;
  selected: string | undefined;
  setSelected: (rail: string | undefined) => void;
}) {
  const id = useId();
  const reviewing = quote !== undefined;
  const port = useOfframpPort();
  const settlement = useMemo(() => port.settlement(), [port]);
  const spendable = port.spendable;
  const balanceEnabled = active && !!account && !!settlement && !!spendable;
  // Returning from Swap must not reuse a fresh-looking pre-transfer balance.
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    if (!active) setVisit((v) => v + 1);
  }, [active]);
  const balanceRead = useQuery({
    queryKey: ["cash-out-balance", settlement?.asset_id, account, id, visit],
    gcTime: 0,
    queryFn:
      account && spendable
        ? async () => {
            const read = await spendable(account);
            if (typeof read === "bigint") return read;
            if (read.locked < 0n || read.balance < 0n) throw new Error("balance_unavailable");
            return read.balance > read.locked ? read.balance - read.locked : 0n;
          }
        : skipToken,
    enabled: balanceEnabled,
    staleTime: TIMEOUTS.balanceRefresh,
    refetchInterval: drag ? false : TIMEOUTS.balanceRefresh / 2,
    retry: false,
  });
  /** A drag stopped the refresh above; its release is reading the balance again. */
  const [rereading, setRereading] = useState(false);
  function endDrag() {
    setDrag(undefined);
    // The refresh starts over, half the balance's life from now: with a third gone
    // already, a slow answer to it could come too late.
    if (Date.now() - balanceRead.dataUpdatedAt < TIMEOUTS.balanceRefresh / 3) return;
    setRereading(true);
    void balanceRead.refetch().finally(() => setRereading(false));
  }
  // A failed refresh invalidates the query, but the last verified read has its own deadline.
  const [, expireBalance] = useState(0);
  useEffect(() => {
    if (!balanceEnabled || !balanceRead.isRefetchError) return;
    const remaining = balanceRead.dataUpdatedAt + TIMEOUTS.balanceRefresh - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => expireBalance(balanceRead.dataUpdatedAt), remaining);
    return () => clearTimeout(timer);
  }, [balanceEnabled, balanceRead.isRefetchError, balanceRead.dataUpdatedAt]);
  const recentBalance =
    // Known through a drag too, however long, and until its release has read again.
    drag !== undefined ||
    (rereading && !balanceRead.isPaused) ||
    (balanceRead.isRefetchError
      ? Date.now() - balanceRead.dataUpdatedAt < TIMEOUTS.balanceRefresh
      : balanceRead.isSuccess && !balanceRead.isStale);
  const balance = balanceEnabled && recentBalance ? (balanceRead.data ?? null) : null;
  const checkingBalance = balanceEnabled && balanceRead.isPending;
  const cap = port.canaryCap();
  const max =
    balance !== null && cap !== undefined && balance > BigInt(cap) ? BigInt(cap) : balance;
  /**
   * Own-account registrations this view made, by rail: the typed account stays
   * here (never beyond the provider) so a Peer-app refusal can re-register on return.
   */
  const [registrations, setRegistrations] = useState<
    ReadonlyMap<string, { account: string; refused: boolean; name: string }>
  >(new Map());
  const currencies = port.payoutCurrencies();
  const setupStatus = useRef<HTMLHeadingElement>(null);
  /** The account Peer's connect page is open for. */
  const [connecting, setConnecting] = useState<string>();
  const settingUp = flow.busy === "setup";
  /** The hold is confirming the shown estimate: its amount and app cannot change under it. */
  const frozen = settingUp || flow.busy === "confirming";
  /** A changed amount dropped the app the user picked: none is preselected in its place. */
  const userPicks = useRef(false);
  /** The app came from the picker; a preselected one is not the user's choice. */
  const picked = useRef(false);
  function selectApp(rail?: string) {
    picked.current = rail !== undefined;
    // The same app again keeps its estimate.
    if (rail !== undefined && rail === selected) return;
    userPicks.current = false;
    setSelected(rail);
    setSwitched((ring) => ring && "currency");
    flow.clearSetupNotice();
    // A changed app replaces the shown estimate.
    if (reviewing) flow.edit();
  }
  const [edits, setEdits] = useState(0);
  /** What just changed by itself is ringed, once: the currency, or the app with it. */
  const [switched, setSwitched] = useState<"currency" | "both">();
  const ringing = switched !== undefined;
  useEffect(() => {
    if (!ringing) return;
    const timer = setTimeout(() => setSwitched(undefined), SWITCHED_MS);
    return () => clearTimeout(timer);
  }, [ringing]);
  const amount = parseRampAmount(amountText);
  const amountInvalid = amountText.trim() !== "" && amount === undefined;
  // Enforced before any rail read or review: an over-cap amount is never estimated.
  const overCap = canaryCapError(amount, port.canaryCap());
  const balanceNote =
    amount !== undefined && balance !== null && BigInt(amount) > balance
      ? balance === 0n
        ? "No USDC on Base"
        : `You have ${formatUsdc(balance.toString())}`
      : undefined;
  const deficit =
    balanceNote && !overCap && !balanceRead.isRefetchError && amount && balance !== null
      ? BigInt(amount) - balance
      : undefined;
  const canCheck = !overCap && !balanceNote && !checkingBalance;
  function changeAmount(text: string) {
    setAmountText(text);
    const next = parseRampAmount(text);
    // "25", "25." and "25.00" are one amount: nothing to read again.
    if (next === amount) return;
    setEdits((n) => n + 1);
    flow.clearSetupNotice();
    // The review stays while a new amount is priced; one that cannot be drops it.
    if (
      reviewing &&
      (next === undefined ||
        canaryCapError(next, cap) !== undefined ||
        (balance !== null && BigInt(next) > balance))
    )
      flow.edit();
  }
  /** The slider's right end, once a balance over the least gives it one. */
  const most = max !== null && max > SMALLEST_PURCHASE ? max : undefined;
  const payPart = useRef<HTMLSpanElement>(null);
  const outPart = useRef<HTMLSpanElement>(null);
  const amountInput = useRef<HTMLInputElement>(null);
  const focusAfterBalanceRetry = useRef(false);
  useLayoutEffect(() => {
    if (balanceNote || !focusAfterBalanceRetry.current) return;
    focusAfterBalanceRetry.current = false;
    if (document.activeElement === document.body) amountInput.current?.focus();
  }, [balanceNote]);
  const { state, now, refresh, renew } = useOfframpRails({
    port,
    runtime: flow.runtime,
    settlement,
    account,
    amount: canCheck ? amount : undefined,
    currency,
    enabled: active,
    dragging: drag !== undefined,
    fallback:
      fallback === undefined
        ? undefined
        : {
            currency: fallback,
            onSwitch: (takers, estimates) => {
              onFallback(fallback);
              setSwitched("currency");
              // An app without an offer in it gives way to one that has.
              if (takers.some((offer) => offer.rail.id === selected)) return;
              selectApp(
                preferredRail({
                  direction: "offramp",
                  choices: takers.map((o) => ({ id: o.rail.id, offerId: o.offer_id })),
                  estimates,
                  last: lastRampRail("offramp"),
                }),
              );
              picked.current = false;
              // The first app shown is a choice filled in, not one that changed.
              if (selected !== undefined) setSwitched("both");
            },
          },
    acting: frozen,
    edits,
  });

  const checked =
    state.status === "done" &&
    canCheck &&
    state.intent.exact.money.atomic === amount &&
    state.intent.fiat.currency === currency &&
    state.intent.recipient === account;
  const cards: { card: RailCard; offer: RampOffer }[] =
    checked && settlement
      ? state.offers.map((offer) => ({
          offer,
          card: railCard(offer, state.intent, settlement, now),
        }))
      : [];
  const selectable = cards.filter((c) => c.card.selectable);
  const blocked = cards.filter((c) => !c.card.selectable);
  const setup = blocked.filter(({ offer }) => wantsAccount(offer));
  const chosen = selectable.find((c) => c.card.id === selected);
  const setupFound = setup.find(({ card }) => card.id === selected);
  // The app stays put, and its card with it, until a new read lands.
  const lastChoice = useRef<{ amount?: string; choice: (typeof cards)[number] }>(undefined);
  useLayoutEffect(() => {
    const choice = chosen ?? setupFound;
    if (choice) lastChoice.current = { amount, choice };
  });
  const kept =
    !checked && lastChoice.current?.choice.card.id === selected
      ? lastChoice.current?.choice
      : undefined;
  const setupChoice =
    setupFound ?? (kept && !kept.card.selectable && state.status !== "idle" ? kept : undefined);
  useEffect(() => {
    // No new estimate is coming for the old review, or setup opens in its place.
    if (reviewing && (balanceNote || (repricing && checked && !chosen) || setupFound)) flow.edit();
    if (!checked || chosen || setupFound) return;
    // The app does not take the changed amount, others do: the user picks again
    // if they picked it, else another is preselected.
    if (
      selected !== undefined &&
      lastChoice.current &&
      lastChoice.current.amount !== amount &&
      selectable.length + setup.length > 0
    ) {
      const own = picked.current;
      selectApp();
      userPicks.current = own;
    }
  });
  const currentEstimate = useRef<RampOffer | undefined>(undefined);
  useLayoutEffect(() => {
    currentEstimate.current = active ? chosen?.offer : undefined;
    return () => {
      currentEstimate.current = undefined;
    };
  }, [active, chosen?.offer]);
  const registration = selected !== undefined ? registrations.get(selected) : undefined;
  // Registered, yet Peer still gates the rail: Seller Autopilot is the step left.
  // It stays on screen while Peer is read again, so nothing else flashes up. A
  // review means the account is ready: a read under it opens no step.
  const sellerStep =
    !reviewing &&
    selected !== undefined &&
    registration &&
    !chosen &&
    (setupChoice || state.status === "loading")
      ? registration.refused
        ? "peer_app"
        : (flow.sellerSetup(selected) ?? "peer_app")
      : undefined;
  useLayoutEffect(() => {
    if (sellerStep && active && document.activeElement === document.body) {
      setupStatus.current?.focus();
    }
  }, [active, sellerStep]);
  // Nothing chosen yet: preselect the app used last, else the best estimate.
  useEffect(() => {
    if (selected !== undefined || userPicks.current || !checked || state.status !== "done") return;
    const pick = preferredRail({
      direction: "offramp",
      choices: [...selectable, ...setup].map(({ card, offer }) => ({
        id: card.id,
        offerId: offer.offer_id,
      })),
      estimates: state.estimates,
      last: lastRampRail("offramp"),
    });
    if (pick) setSelected(pick);
  });
  /**
   * The offer an estimate was last asked for, as read (a fresh read is a new
   * object even when its id, a digest of amount and app, is the same): one
   * automatic try per read, so a dropped estimate is retried by the next read.
   */
  const estimatedFor = useRef<RampOffer | undefined>(undefined);
  // A lapsed estimate: read the rails again; the fresh offer is estimated anew.
  useEffect(() => {
    if (lapses === 0) return;
    estimatedFor.current = undefined;
    refresh();
  }, [lapses]);
  // A chosen, ready app is estimated on its own (an estimate is a read). After
  // a failure the user's "Try again" asks again.
  useEffect(() => {
    if (
      !chosen ||
      state.status !== "done" ||
      flow.busy !== false ||
      overCap !== undefined ||
      estimatedFor.current === chosen.offer
    )
      return;
    estimatedFor.current = chosen.offer;
    void flow.estimate(chosen.offer, state.intent, () => currentEstimate.current === chosen.offer);
  });
  /** One registration at a time, whatever triggered it (a submit or a return). */
  const registering = useRef(false);
  async function register(rail: string, name: string, account: string) {
    if (registering.current) return;
    registering.current = true;
    let outcome: Awaited<ReturnType<typeof flow.setupAccount>>;
    try {
      outcome = await flow.setupAccount(rail, account);
    } finally {
      registering.current = false;
    }
    if (outcome === "failed") return;
    setRegistrations((map) =>
      new Map(map).set(rail, { account, name, refused: outcome === "refused" }),
    );
    refresh();
  }
  function changeAccount(rail: string) {
    flow.forgetRegistration(rail);
    setRegistrations((map) => {
      const next = new Map(map);
      next.delete(rail);
      return next;
    });
    flow.clearSetupNotice();
  }
  const setupStep = !reviewing && !sellerStep && !registration?.refused ? setupChoice : undefined;
  const lost =
    selected !== undefined &&
    !chosen &&
    !setupChoice &&
    (selectable.length > 0 || setup.length > 0);

  const awaitingAmount = Boolean(account) && amount === undefined && !amountInvalid;
  let status: string | undefined;
  if (!account) status = onConnectRequest ? undefined : "Connect a wallet";
  else if (!settlement) status = "Peer unavailable. Try later.";
  else if (overCap) status = overCap;
  else if (balanceNote)
    status = balanceRead.isRefetchError
      ? `Balance not refreshed. Last: ${formatUsdc(balance!.toString())}`
      : balanceNote;
  else if (lost) status = "App unavailable. Pick another.";
  else if (flow.runtimeFailed) status = "Unavailable for this wallet. Reconnect.";
  else if (awaitingAmount) status = "Enter an amount";
  else if (amount !== undefined && checkingBalance)
    status = balanceRead.isPaused ? "Reconnect to check balance" : "Checking balance…";
  else if (state.status === "loading") status = "Checking…";
  else if (checked && !chosen && !setupChoice && selectable.length > 0)
    status = "Choose a payout app.";
  else if (checked && !setupChoice && selectable.length === 0 && setup.length > 0)
    status = "Choose a payout app.";
  else if (chosen && flow.busy === "estimating") status = "Getting estimate…";
  else if (checked && selectable.length === 0 && setup.length === 0)
    status =
      cards.length === 0
        ? overallCard(state.availability, "offramp").reason
        : blocked.every(({ card }) => card.state === "expired")
          ? "Offers expired"
          : "No payout apps available";

  // Setup can take minutes: its figure stands until the amount, app or currency
  // changes. Reading it again on a timer would show Peer how long someone stays.
  const setupPayout =
    checked && setupChoice
      ? state.indicative.find((item) => item.offerId === setupChoice.offer.offer_id)?.receive
      : undefined;
  const receives = quote?.preview.receive ?? setupPayout;
  const gets = receives && payout(receives);
  /** The payout is on its way: its place is kept. */
  const getting = drag
    ? selected !== undefined
    : quote
      ? repricing
      : setupChoice
        ? state.status === "loading"
        : chosen !== undefined && flow.busy === "estimating";

  /** What the picker names before Peer is read: the apps that pay this currency. */
  const apps = Object.keys(RAIL_NAMES).filter((id) =>
    port.payoutCurrencies(id).some((code) => code === currency),
  );

  /** Before an app's own step: connect, or ask for an estimate that is not coming. */
  const action =
    !account && onConnectRequest ? (
      <button type="button" className="submit-btn send-cta" onClick={onConnectRequest}>
        Connect wallet
      </button>
    ) : (
      chosen &&
      flow.busy !== "estimating" &&
      // Only when the automatic estimate is not coming: after a failure,
      // or once this read's estimate was asked for and never landed.
      (flow.notice || estimatedFor.current === chosen.offer) && (
        <button
          type="button"
          className="submit-btn send-cta"
          disabled={overCap !== undefined || state.status !== "done" || flow.busy !== false}
          onClick={() => {
            // The offer itself may be out of date: read again, then estimate the new one.
            flow.edit();
            refresh();
          }}
        >
          {flow.notice ? "Try again" : "Get estimate"}
        </button>
      )
    );

  function choices(items: typeof cards, close: () => void) {
    return items.map(({ card, offer }) => (
      <RailChoice
        key={card.id}
        card={card}
        name={card.name}
        compact
        selected={selected === card.id}
        disabled={frozen}
        status={card.selectable ? "" : "Setup required"}
        onSelect={() => {
          if (state.status !== "done" || !settlement) return;
          if (card.selectable && !railCard(offer, state.intent, settlement, port.now()).selectable)
            return;
          selectApp(card.id);
          rememberRampRail("offramp", card.id);
          close();
        }}
      />
    ));
  }

  return (
    <>
      <div className={drag ? `cash-line cash-line--${drag}` : "cash-line"}>
        <span ref={payPart} className="cash-line__pay">
          <TokenMark symbol="USDC" chainId={8453} />
          <input
            ref={amountInput}
            aria-label="USDC to cash out"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            style={{ width: `calc(${amountText.length || 4}ch + 2px)` }}
            value={amountText}
            disabled={frozen}
            aria-invalid={amountInvalid || (!!balanceNote && !overCap)}
            aria-describedby={
              amountInvalid
                ? `${id}-amount-error`
                : balanceNote && !overCap
                  ? `${id}-cash-out-status`
                  : undefined
            }
            onChange={(e) => {
              changeAmount(e.target.value);
            }}
          />
        </span>
        {active && (
          <span ref={outPart} className="cash-line__out">
            <FlowArrow />
            <RailPicker
              title="Payout app"
              compact
              switched={switched === "both"}
              guest={!account}
              disabled={frozen}
              selected={
                (chosen ?? setupChoice ?? kept)?.card ??
                // A lapsed estimate being read again is still for its app.
                (quote && { id: quote.offer.rail.id, name: quote.railName })
              }
              cards={cards.map(({ card }) => card)}
              apps={apps}
              // The line below already says how much is missing.
              availability={deficit === undefined ? status : ""}
              unavailable={blocked
                .filter(
                  ({ card, offer }) =>
                    card.state !== "expired" && !setup.some((item) => item.offer === offer),
                )
                .map(({ card }) => card)}
              choices={selectable.length ? (close) => choices(selectable, close) : undefined}
              setup={setup.length ? (close) => choices(setup, close) : undefined}
              onOpen={() => {
                // An expired offer is not listed: read again, so its app comes back.
                if (cards.some(({ card }) => card.state === "expired")) renew();
              }}
            />
            {(gets !== undefined || getting) && (
              <span className="cash-line__get">
                <span className="sr-only">You get </span>
                {getting ? <Pending like={gets} /> : gets}
              </span>
            )}
            <span
              className={
                ringing ? "cash-line__currency cash-line--switched" : "cash-line__currency"
              }
            >
              <select
                aria-label="Receive in"
                value={currency}
                disabled={frozen}
                onChange={(e) => {
                  setCurrency(e.target.value);
                  setSwitched(undefined);
                  const pays =
                    selected !== undefined &&
                    port.payoutCurrencies(selected).some((code) => code === e.target.value);
                  if (pays) flow.clearSetupNotice();
                  else selectApp();
                }}
              >
                {currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <Chevron />
            </span>
          </span>
        )}
      </div>
      {/* One line in every state: what the cash-out waits for, or its terms.
          Above it the slider, once a balance gives it its ends. */}
      <div className={most !== undefined ? "cash-meta cash-meta--slider" : "cash-meta"}>
        {most !== undefined && (
          <AmountSlider
            low={SMALLEST_PURCHASE}
            high={most}
            text={amountText}
            amount={amount === undefined ? undefined : BigInt(amount)}
            format={(value) => usdcDecimal(value.toString())}
            symbol="USDC"
            disabled={frozen}
            onAmount={(value) => changeAmount(usdcDecimal(value.toString()))}
            onCancel={changeAmount}
            onDrag={(dragging) => {
              if (!dragging) return endDrag();
              const pay = payPart.current?.getBoundingClientRect().top;
              const out = outPart.current?.getBoundingClientRect().top ?? pay;
              setDrag(out === pay ? "beside" : "under");
            }}
          />
        )}
        <div className="cash-meta__facts">
          {amountInvalid && (
            <span id={`${id}-amount-error`} className="send-field__error">
              Enter a valid amount
            </span>
          )}
          {quote && (
            <EstimateFacts
              quote={quote}
              repricing={repricing}
              onChangeAccount={
                frozen
                  ? undefined
                  : () => {
                      changeAccount(quote.offer.rail.id);
                      // The app was ready with the old account: back to its setup.
                      flow.edit();
                      refresh();
                    }
              }
            />
          )}
          {setupStep && (
            <p className="send-note">
              {[
                "Your own account only",
                ...setupStep.card.needs.filter((need) => need !== "Your own account"),
              ].join(". ")}
              .
            </p>
          )}
          {sellerStep && registration && (
            <>
              {/* Where focus lands after registering; the button below says it on screen. */}
              <h3
                ref={setupStatus}
                tabIndex={-1}
                className="sr-only"
              >{`Connect ${registration.name} to Peer`}</h3>
              <p className="send-note" role="status">
                {state.status === "loading"
                  ? "Checking Peer…"
                  : connecting === registration.account
                    ? "Finish in Peer's window."
                    : sellerStep === "connect"
                      ? "Registered."
                      : `Registered. Finish ${registration.name} setup in Peer.`}
              </p>
            </>
          )}
          {status && !reviewing && !setupStep && !sellerStep && (
            <p
              // The amount missing says it on screen.
              className={active && deficit !== undefined ? "sr-only" : "send-note"}
              id={`${id}-cash-out-status`}
              role="status"
            >
              {status}
            </p>
          )}
          {((balanceEnabled && balanceRead.isError) || balanceNote) && !overCap && (
            <p className="flow-line fund-need">
              {active && deficit !== undefined ? (
                <>
                  <span>Need {usdcDecimal(deficit.toString())} more</span>
                  <TokenMark symbol="USDC" chainId={8453} />
                </>
              ) : (
                <span>{balanceNote ?? "Couldn’t read your USDC on Base."}</span>
              )}
              <IconButton
                label="Recheck balance"
                aria-disabled={balanceRead.isFetching || balanceRead.isPaused}
                onClick={(event) => {
                  if (balanceRead.isFetching || balanceRead.isPaused) return;
                  focusAfterBalanceRetry.current = document.activeElement === event.currentTarget;
                  void balanceRead.refetch();
                }}
              >
                <RefreshIcon />
              </IconButton>
            </p>
          )}
        </div>
        <CashOutTerms id={termsId} reviewing={reviewing} />
      </div>
      {!account && swapToBaseUsdcHref && (
        <p className="send-note">
          <a href={swapToBaseUsdcHref} target="_self">
            Swap to USDC on Base
          </a>
        </p>
      )}
      {active && deficit !== undefined && onFund && (
        <FundingChoices deficit={deficit} onFund={onFund} />
      )}

      {setupStep && (
        <AccountSetup
          key={setupStep.card.id}
          flow={flow}
          rail={setupStep.offer.rail.id}
          name={setupStep.card.name}
          onSubmit={(account) => register(setupStep.offer.rail.id, setupStep.card.name, account)}
        />
      )}
      {sellerStep && registration && selected !== undefined && (
        <SellerSetup
          key={selected}
          flow={flow}
          rail={selected}
          name={registration.name}
          step={sellerStep}
          onConnecting={setConnecting}
          accountKey={registration.account}
          onChangeAccount={() => changeAccount(selected)}
          onRecheck={() => {
            // A refused registration is retried: the Peer app may have finished it.
            if (registration.refused)
              void register(selected, registration.name, registration.account);
            else refresh();
          }}
        />
      )}
      {checked && !reviewing && !setupChoice && !sellerStep && (
        <button type="button" className="send-secondary" disabled={frozen} onClick={refresh}>
          Check again
        </button>
      )}
      {!reviewing && !setupChoice && !sellerStep && action && (
        <div className="ramp-bottom-action">{action}</div>
      )}
    </>
  );
}

function FundingChoices({
  deficit,
  onFund,
}: {
  deficit: bigint;
  onFund: NonNullable<PaymentAppSendProps["onFund"]>;
}) {
  const { capabilities, state } = useCapabilities();
  const { readBalanceOf, isLoading } = usePublicBalances();
  const routes = cashOutFundingRoutes(
    window.location.search,
    embedOffer(capabilities, state),
    readBalanceOf,
  );
  if (!routes.length)
    return (
      <p className="send-note">
        {isLoading ? "Checking holdings…" : "No route. Add USDC on Base or lower the amount."}
      </p>
    );
  return (
    <div className="fund">
      <p className="move-card__note">Swap one to Base, then come back.</p>
      <div className="fund__grid">
        {routes.map(
          ({ fromChainId, fromToken, toChainId, toToken, exactOutput, network, balance }) => {
            const amount = formatBalance(balance, fromToken.decimals);
            return (
              <button
                key={fromChainId + fromToken.address}
                type="button"
                className="fund__tile"
                aria-label={`Use ${amount} ${tokenLabel(fromToken.symbol)} on ${network}`}
                onClick={() =>
                  onFund({
                    fromChainId,
                    fromToken: fromToken.address,
                    toChainId,
                    toToken: toToken.address,
                    settlement: "public",
                    fromAmount: "",
                    ...(exactOutput ? { cashOutDeficit: usdcDecimal(deficit.toString()) } : {}),
                  })
                }
              >
                <TokenMark symbol={fromToken.symbol} chainId={fromChainId} />
                <span>{shortAmount(amount)}</span>
              </button>
            );
          },
        )}
      </div>
    </div>
  );
}

/** What each app calls the account, by app id. */
const PAYEE_FORMS: Readonly<Record<string, { label: string; hint?: string }>> = {
  venmo: { label: "@username" },
  chime: { label: "$ChimeSign" },
  wise: { label: "Wisetag", hint: "Turn on “Find me by Wisetag”" },
  revolut: { label: "Revolut tag" },
};

/** Own-account entry: the handle must belong to the user; its accessible name says so. */
function PayeeField({
  rail,
  label,
  value,
  onValue,
  error,
  disabled = false,
}: {
  rail: string;
  /** The accessible name; absent, the account's form ("Wisetag"), as the placeholder. */
  label?: string;
  value: string;
  onValue: (v: string) => void;
  error?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const { label: form, hint } = PAYEE_FORMS[rail] ?? { label: "Account ID" };
  return (
    <div className="send-field">
      <input
        className="send-field__control send-field__control--mono"
        aria-label={label ?? form}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={value}
        placeholder={form}
        aria-invalid={error !== undefined}
        aria-describedby={
          [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined
        }
        onChange={(e) => onValue(e.target.value)}
      />
      {error && (
        <span id={`${id}-error`} className="send-field__error">
          {error}
        </span>
      )}
      {hint && (
        <span id={`${id}-hint`} className="send-field__hint">
          {hint}
        </span>
      )}
    </div>
  );
}

/**
 * The one (i) of every Cash out step: every fact, and where the USDC goes.
 * Closed or open, the hold's description names what it accepts (`id`).
 */
function CashOutTerms({ id, reviewing }: { id: string; reviewing: boolean }) {
  const escrow = useOfframpPort().escrow();
  return (
    <InfoPopover label="Terms" className="cash-meta__terms" extendsFrame>
      {reviewing && (
        <p id={`${id}-accepts`} className="cash-meta__accepts">
          Holding deposits to Peer and accepts the terms.
        </p>
      )}
      <p>{RAMP_PRIVACY_SUMMARY.offramp}</p>
      <RampFacts direction="offramp" id={id} />
      <p>Deposit to Peer escrow</p>
      {escrow && (
        <dl className="ramp-quote__escrow">
          <dt>Escrow address</dt>
          <dd>
            <AddressValue value={escrow} label="Escrow address" copyLabel="Copy escrow address" />
          </dd>
        </dl>
      )}
    </InfoPopover>
  );
}

function AccountSetup({
  flow,
  rail,
  name,
  onSubmit,
}: {
  flow: Flow;
  rail: string;
  name: string;
  onSubmit: (account: string) => void;
}) {
  const [value, setValue] = useState("");
  const error = value === "" ? undefined : payeeError(value, rail);
  return (
    <form
      className="send-form ramp-account-setup"
      aria-label={`Set up ${name} with Peer`}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (payeeError(value, rail) !== undefined || flow.busy !== false) return;
        onSubmit(value);
      }}
    >
      <PayeeField
        rail={rail}
        value={value}
        disabled={flow.busy === "setup"}
        onValue={(next) => {
          setValue(next);
          flow.clearSetupNotice();
        }}
        error={error}
      />
      {flow.setupNotice && (
        <p className="send-field__error" role="alert">
          {flow.setupNotice}
        </p>
      )}
      <button
        type="submit"
        className="submit-btn send-cta"
        disabled={payeeError(value, rail) !== undefined}
        aria-disabled={flow.busy !== false}
      >
        {flow.busy === "setup" ? "Registering…" : "Register with Peer"}
      </button>
    </form>
  );
}

/** Peer's app, where setup the widget cannot do is finished. */
const PEER_APP_URL = "https://app.peer.xyz";

/**
 * The step left after registration on a rail Peer still gates (Seller
 * Autopilot): one primary action, and an automatic recheck when Peer's page
 * reports back or whenever the user returns to this tab. Never a "check
 * again" dead end; a wrong account can be replaced.
 */
function SellerSetup({
  flow,
  rail,
  name,
  step,
  onConnecting,
  onRecheck,
  onChangeAccount,
  accountKey,
}: {
  flow: Flow;
  rail: string;
  name: string;
  step: "connect" | "peer_app";
  /** Peer's page opened for this account, or closed. */
  onConnecting: (account: string | undefined) => void;
  onRecheck: () => void;
  onChangeAccount: () => void;
  /** The registered account this step is for; a change makes older connects stale. */
  accountKey: string;
}) {
  const currentAccount = useRef<string | undefined>(accountKey);
  currentAccount.current = accountKey;
  useEffect(() => {
    currentAccount.current = accountKey;
    return () => {
      // Unmounted (the account was replaced, or setup ended): older pages read nothing.
      currentAccount.current = undefined;
    };
  }, [accountKey]);
  const recheck = useRef(onRecheck);
  recheck.current = onRecheck;
  // Only a registration or connect in flight blocks the actions; a status read
  // never swallows a click (the read reruns after any action anyway).
  const busy = flow.busy !== false;
  useEffect(() => {
    // Back on this tab (from the Peer app, a phone, or anywhere): read Peer again
    // on its own. Visibility only: an in-page refocus (a click) is not a return,
    // and Peer's connect page reports back through its own promise.
    const back = () => {
      if (document.visibilityState === "visible") recheck.current();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);
  return (
    <div className="send-form ramp-account-setup">
      {flow.setupNotice && (
        <p className="send-field__error" role="alert">
          {flow.setupNotice}
        </p>
      )}
      {step === "connect" ? (
        <button
          type="button"
          className="submit-btn send-cta"
          aria-disabled={busy}
          onClick={() => {
            if (busy) return;
            // Opens Peer's page inside this click (again, if the first one got
            // lost behind this window); rechecks however it ends.
            const account = accountKey;
            onConnecting(account);
            void flow.connectSeller(rail).then(() => {
              onConnecting(undefined);
              // A page opened for an account the user has since replaced reads nothing.
              if (currentAccount.current === account) recheck.current();
            });
          }}
        >
          {`Connect ${name}`}
        </button>
      ) : (
        <a
          className="submit-btn send-cta"
          href={PEER_APP_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-disabled={busy}
        >
          Open Peer app
        </a>
      )}
      <button
        type="button"
        className="ramp-account-setup__change"
        disabled={busy}
        onClick={onChangeAccount}
      >
        Use a different account
      </button>
    </div>
  );
}

interface ReviewDraft {
  rail: string;
  payee: string;
}

function ReviewStep({
  flow,
  quote,
  termsId,
  repricing,
  draft,
  setDraft,
  stealthLinked,
  onLapsed,
}: {
  flow: Flow;
  quote: OfframpQuote;
  termsId: string;
  /** The amount or currency changed: this estimate is replaced in place, never confirmed. */
  repricing: boolean;
  draft: ReviewDraft;
  setDraft: (draft: ReviewDraft) => void;
  /** This wallet received a Xochi Stealth claim this session. */
  stealthLinked?: boolean;
  /**
   * The estimate lapsed: read it again in place. `asked`: the user's click.
   * False when it was not renewed on its own (the review then offers a click).
   */
  onLapsed: (asked: boolean) => boolean;
}) {
  const stale = useLapsed(quote.preview);
  const { payee } = draft;
  const setPayee = (value: string) => setDraft({ ...draft, payee: value });
  const confirmedMask = quote.registeredPayee;

  // A lapsed estimate is read again on its own (back through the rails, which
  // re-estimate the same app); nothing the user typed is lost.
  useEffect(() => {
    if (stale && !repricing && flow.busy === false) onLapsed(false);
  }, [stale, repricing, flow.busy]);
  const error = payee === "" ? undefined : payeeError(payee, quote.offer.rail.id);
  const ready =
    (confirmedMask !== undefined || (payee !== "" && error === undefined)) &&
    !stale &&
    !repricing &&
    flow.busy === false;

  return (
    <section className="send-review" aria-label="Review cash-out">
      {confirmedMask === undefined && (
        <div className="send-form" aria-label="Payout account" role="group">
          <PayeeField
            rail={quote.offer.rail.id}
            label={`Your own ${quote.railName} account`}
            value={payee}
            onValue={setPayee}
            error={error}
          />
        </div>
      )}

      {stealthLinked && <p className="ramp-warning">Links your stealth payment to you</p>}

      <div className="send-review__actions ramp-actions">
        {(repricing ? flow.notice !== undefined : stale) ? (
          // A lapsed estimate is never a dead end: the renewal under way, or
          // one click for a new one when it did not come (or was not tried).
          <button
            type="button"
            className="submit-btn send-cta"
            disabled={flow.busy !== false}
            onClick={() => onLapsed(true)}
          >
            {flow.busy === "estimating" ? "Getting estimate…" : "New estimate"}
          </button>
        ) : (
          <HoldButton
            label="Hold to cash out"
            busy={flow.busy === "confirming"}
            busyLabel="Confirming…"
            disabled={!ready}
            describedBy={`${termsId}-accepts ${termsId}`}
            onConfirm={() => {
              void flow.confirm(quote.registeredPayee ? undefined : payee);
            }}
          />
        )}
      </div>
    </section>
  );
}

function OrderStep({
  flow,
  order,
  recoveryOnly,
}: {
  flow: Flow;
  order: OfframpOrder;
  recoveryOnly: boolean;
}) {
  const port = useOfframpPort();
  const { chainId } = useAccount();
  const [hash, setHash] = useState("");
  const [withdrawText, setWithdrawText] = useState<string>();
  const transaction = order.depositTransaction;
  const proof = transaction ?? order.approveTransaction;
  const receipt = proof && baseTxUrl(proof);
  const payout = order.estimatedPayout;
  const delivered = order.amounts?.deliveredFiat;
  const receivedPayment =
    order.phase === "delivering" ||
    order.phase === "delivered" ||
    (order.amounts !== undefined && BigInt(order.amounts.filled) > 0n) ||
    order.snapshot.peer.partial_result !== undefined;
  // The record's own start time, so a reload keeps the same clock.
  const { address } = useAccount();
  const startedAt = useMemo(
    () =>
      address
        ? listLocalOfframps(address).find((row) => row.id === order.ref)?.timestamp
        : undefined,
    [address, order.ref, order.stage],
  );
  const [, passSlow] = useState(0);
  useEffect(() => {
    if (startedAt === undefined) return;
    const left = startedAt + CASH_OUT_SLOW_MS - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => passSlow((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [startedAt]);
  const { detail, timed, ...progress } = orderProgress({
    ...order,
    elapsedMs: startedAt === undefined ? 0 : Date.now() - startedAt,
  });
  const leg = order.snapshot.peer;
  // Re-read on every render: the port's chain is the wallet's, not React state.
  void chainId;
  const onBase = port.wallet.chainId() === BASE_CHAIN_ID;
  const estimateDue = order.estimate !== undefined && leg.state === "action_required";
  const walletDue =
    !estimateDue &&
    leg.state === "action_required" &&
    (!recoveryOnly || order.nextAction === "withdraw_unmatched");
  const savedApproval = order.pendingAction === "approve_usdc" && !!order.approveTransaction;
  const savedDeposit =
    order.pendingAction === "create_deposit" &&
    (!!order.depositTransaction || order.hasSavedDeposit);
  const needsHash =
    leg.state === "in_doubt" &&
    order.pendingAction !== undefined &&
    !savedApproval &&
    !savedDeposit;
  // The hold already asked for the wallet steps: each prompt opens on its own,
  // approval then deposit, until the wallet declines (then a click resumes).
  /** One automatic wallet step at a time, whatever renders meanwhile. */
  const stepping = useRef(false);
  useEffect(() => {
    if (
      !order.autoWallet ||
      !walletDue ||
      !onBase ||
      flow.busy !== false ||
      flow.notice ||
      order.nextAction === "withdraw_unmatched" ||
      stepping.current
    )
      return;
    stepping.current = true;
    void flow.walletStep().finally(() => {
      stepping.current = false;
    });
  });
  const withdrawable = canWithdraw(order.snapshot, order.phase);
  const withdrawValue =
    withdrawText ?? (order.amounts ? usdcDecimal(order.amounts.withdrawable) : "");
  const withdrawAmount = parseRampAmount(withdrawValue);
  const finished =
    order.snapshot.terminal || (order.stage === "before_deposit" && leg.state === "failed");
  const checkable = !finished && leg.state !== "in_doubt" && !walletDue;
  const payee = receivedPayment
    ? `Check your ${order.railName}${order.payeeMask ? `: ${order.payeeMask}` : ""}`
    : order.payeeMask && `To ${order.payeeMask}`;

  if (order.escrowObserved)
    return (
      <section className="send-review" aria-label="Cash-out order">
        <h3>Escrow deposit observed</h3>
        <p className="send-note">Order and payout unverified. Don’t deposit again.</p>
        <button
          type="button"
          className="submit-btn send-cta"
          disabled={flow.busy !== false}
          onClick={() => void flow.check()}
        >
          {flow.busy === "checking" ? "Checking…" : "Check status"}
        </button>
      </section>
    );
  return (
    <section className="send-review" aria-label="Cash-out order">
      <h3 className="sr-only">{`${formatUsdc(order.amount)} to your ${order.railName} account`}</h3>
      <p className="flow-line">
        {order.phase === "returned" ? (
          <>
            <TokenMark symbol="USDC" chainId={8453} />
            <span>{formatUsdc(order.amounts?.withdrawn ?? order.amount)} back in wallet</span>
          </>
        ) : (
          <>
            <TokenMark symbol="USDC" chainId={8453} />
            <span>{usdcDecimal(order.amount)}</span>
            <FlowArrow />
            <RailMark id={order.rail} label={order.railName} prefix="Paid to" />
            {order.phase === "delivered" && delivered?.asset.kind === "fiat" ? (
              <span>
                {twoCents(
                  formatTokenAmount(
                    BigInt(delivered.atomic),
                    delivered.asset.decimals,
                    delivered.asset.decimals,
                  ),
                )}{" "}
                {delivered.asset.currency} paid
              </span>
            ) : (
              payout?.asset.kind === "fiat" && (
                <span>
                  {formatEstimate(payout.atomic, payout.asset.currency, payout.asset.decimals)}
                </span>
              )
            )}
          </>
        )}
      </p>
      <StepProgress
        name="Cash out"
        steps={CASH_OUT_STEPS}
        {...progress}
        time={timed && startedAt !== undefined ? <Elapsed since={startedAt} /> : undefined}
      />
      {detail && (
        <p className="move-card__note" role="status">
          {savedApproval ? "Hash saved. Check status." : detail}
        </p>
      )}
      {(payee || receipt || checkable) && (
        <p className="flow-line flow-line--meta">
          {payee && <span className="move-card__note">{payee}</span>}
          <span className="flow-line__tools">
            {receipt && (
              <IconLink
                label={transaction ? "View transaction" : "View approval transaction"}
                href={receipt}
              />
            )}
            {checkable && (
              <IconButton
                label={flow.busy === "checking" ? "Checking…" : "Check status"}
                disabled={flow.busy !== false}
                onClick={() => void flow.check()}
              >
                <RefreshIcon />
              </IconButton>
            )}
          </span>
        </p>
      )}
      {estimateDue && (
        <div className="send-form">
          <button
            type="button"
            className="submit-btn send-cta"
            disabled={flow.busy !== false}
            onClick={() => void flow.confirmNewEstimate()}
          >
            {flow.busy === "wallet" ? "Waiting for wallet…" : "Confirm new estimate"}
          </button>
        </div>
      )}

      {walletDue && (
        <div className="send-form">
          {!onBase ? (
            <button
              type="button"
              className="submit-btn send-cta"
              disabled={flow.busy !== false}
              onClick={() => void flow.switchNetwork()}
            >
              {flow.busy === "switching" ? "Switching…" : "Switch to Base"}
            </button>
          ) : order.autoWallet && !flow.notice && order.nextAction !== "withdraw_unmatched" ? (
            flow.busy !== "wallet" && (
              <p className="move-card__note" role="status">
                Opening your wallet…
              </p>
            )
          ) : (
            <button
              type="button"
              className="submit-btn send-cta"
              disabled={flow.busy !== false}
              onClick={() => void flow.walletStep()}
            >
              {flow.busy === "wallet"
                ? "Waiting for wallet…"
                : order.nextAction === "create_deposit" && order.reviewDeposit
                  ? "Deposit in wallet"
                  : "Approve in wallet"}
            </button>
          )}
        </div>
      )}

      {needsHash && (
        <form
          className="send-form"
          aria-label="Attach transaction"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void flow.attachHash(hash);
          }}
        >
          <label className="send-field">
            <span className="send-field__label">Transaction hash</span>
            <input
              className="send-field__control send-field__control--mono"
              autoComplete="off"
              spellCheck={false}
              value={hash}
              onChange={(e) => setHash(e.target.value)}
            />
            <span className="send-field__hint">
              {`For "${WALLET_ACTION_LABELS[order.pendingAction!]}". Nothing is resent.`}
            </span>
          </label>
          <button type="submit" className="send-secondary" disabled={flow.busy !== false}>
            Attach and check
          </button>
        </form>
      )}

      {withdrawable && (
        <details className="ramp-withdraw" open={order.nextAction === "withdraw_unmatched"}>
          <summary className="send-secondary">
            {order.amounts && BigInt(order.amounts.filled) > 0n ? "Withdraw rest" : "Withdraw"}
          </summary>
          <form
            className="send-form"
            aria-label="Withdraw unmatched USDC"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (withdrawAmount) void flow.prepareWithdrawal(withdrawAmount);
            }}
          >
            <label className="send-field">
              <span className="send-field__label">USDC to withdraw</span>
              <input
                className="send-field__control"
                inputMode="decimal"
                autoComplete="off"
                value={withdrawValue}
                onChange={(e) => setWithdrawText(e.target.value)}
              />
              <span className="send-field__hint">Reserved USDC stays with the buyer</span>
            </label>
            <button
              type="submit"
              className="send-secondary"
              disabled={!withdrawAmount || flow.busy !== false}
            >
              {flow.busy === "withdrawing" ? "Preparing…" : "Withdraw"}
            </button>
          </form>
        </details>
      )}

      {(finished ? !recoveryOnly : leg.state === "in_doubt") && (
        <div className="send-review__actions">
          {!finished && leg.state === "in_doubt" && (
            <button
              type="button"
              className={needsHash ? "send-secondary" : "submit-btn send-cta"}
              disabled={flow.busy !== false}
              onClick={() => void flow.check()}
            >
              {flow.busy === "checking" ? "Checking…" : "Check status"}
            </button>
          )}
          {finished && !recoveryOnly && (
            <button type="button" className="submit-btn send-cta" onClick={flow.startOver}>
              New cash-out
            </button>
          )}
        </div>
      )}
    </section>
  );
}
