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
import { rampRate } from "../quoteFigures.js";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { useAccount, useConfig } from "wagmi";
import { skipToken, useQuery } from "@tanstack/react-query";
import { formatTokenAmount } from "../../utils/format.js";
import { TIMEOUTS, WIDGET_LOOK } from "../../config.js";
import { hasStealthClaim } from "../../lib/stealthClaimMarks.js";
import { RAMP_PRIVACY_SUMMARY, RampDisclosure, RampTerms } from "../availability/RampDisclosure.js";
import { HoldButton } from "../../components/HoldButton.js";
import { userPresent } from "../../lib/userPresence.js";
import { shortAmount } from "../../components/ActivityRow.js";
import { AddressValue } from "../../components/AddressValue.js";
import { IconButton, IconLink, RefreshIcon } from "../../components/Icons.js";
import { FlowArrow, RailMark, TokenMark } from "../../components/Marks.js";
import { Elapsed, StepProgress } from "../../components/StepProgress.js";
import { listLocalOfframps } from "./localOfframps.js";
import { InfoPopover } from "../../components/InfoPopover.js";
import { RailChoice, RailPicker } from "../availability/RailTiles.js";
import type { RampOffer } from "@xochi/client";
import {
  formatRampTime,
  overallCard,
  parseRampAmount,
  preferredRail,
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
import { useOfframpRails } from "./useOfframpRails.js";
import { lastRampRail, rememberRampRail } from "../availability/lastRail.js";
import { minimumPayout } from "../peer/marketRate.js";
import { baseTxUrl } from "../peer/TxReceipt.js";

type Flow = ReturnType<typeof useOfframp>;

interface PaymentAppSendProps {
  /** Whether this surface is the visible one; hidden surfaces read nothing. */
  active: boolean;
  recoveryOnly?: boolean;
  /** Host payout default, honored only when supported by this port. */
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
  useEffect(() => {
    if (flow.view.kind === "order") setReviewDraft(undefined);
  }, [flow.view.kind]);
  const [editAmount, setEditAmount] = useState("");
  const currencies = port.payoutCurrencies();
  const [editCurrency, setEditCurrency] = useState<string>();
  const currency =
    currencies.find((code) => code === editCurrency) ??
    currencies.find((code) => code === fiatCurrency) ??
    currencies[0];
  const repricing = shownQuote !== undefined && shownQuote.intent.fiat.currency !== currency;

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
          currency={currency}
          setCurrency={setEditCurrency}
          onConnectRequest={onConnectRequest}
          swapToBaseUsdcHref={swapToBaseUsdcHref}
          onFund={onFund}
          reviewing={flow.view.kind === "review"}
          repricing={repricing}
          lapses={lapses}
        />
      )}
      {!recoveryOnly && flow.view.kind === "review" && (
        <ReviewStep
          flow={flow}
          quote={flow.view.quote}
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
      {flow.view.kind === "order" && (
        <OrderStep flow={flow} order={flow.view.order} recoveryOnly={recoveryOnly} />
      )}
      {flow.notice && (
        <p className="send-field__error" role="alert">
          {flow.notice}
        </p>
      )}
    </section>
  );
}

function EditStep({
  flow,
  account,
  active,
  onConnectRequest,
  swapToBaseUsdcHref,
  onFund,
  amountText,
  setAmountText,
  currency,
  setCurrency,
  reviewing,
  repricing,
  lapses,
}: {
  flow: Flow;
  account: string | undefined;
  active: boolean;
  /** The estimate's review shows below: only the amount and app stay here. */
  reviewing: boolean;
  /** That review is still in the currency just changed from. */
  repricing: boolean;
  /** Bumped when a shown estimate lapsed: read the rails again and re-estimate. */
  lapses: number;
  onConnectRequest?: () => void;
  swapToBaseUsdcHref?: string;
  onFund?: (prefill: Omit<SwapPrefill, "nonce">) => void;
  amountText: string;
  setAmountText: (value: string) => void;
  currency: string;
  setCurrency: (value: string) => void;
}) {
  const id = useId();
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
    refetchInterval: TIMEOUTS.balanceRefresh / 2,
    retry: false,
  });
  // A failed refresh invalidates the query, but the last verified read has its own deadline.
  const [, expireBalance] = useState(0);
  useEffect(() => {
    if (!balanceEnabled || !balanceRead.isRefetchError) return;
    const remaining = balanceRead.dataUpdatedAt + TIMEOUTS.balanceRefresh - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => expireBalance(balanceRead.dataUpdatedAt), remaining);
    return () => clearTimeout(timer);
  }, [balanceEnabled, balanceRead.isRefetchError, balanceRead.dataUpdatedAt]);
  const recentBalance = balanceRead.isRefetchError
    ? Date.now() - balanceRead.dataUpdatedAt < TIMEOUTS.balanceRefresh
    : balanceRead.isSuccess && !balanceRead.isStale;
  const balance = balanceEnabled && recentBalance ? (balanceRead.data ?? null) : null;
  const checkingBalance = balanceEnabled && balanceRead.isPending;
  const cap = port.canaryCap();
  const max =
    balance !== null && cap !== undefined && balance > BigInt(cap) ? BigInt(cap) : balance;
  const [selected, setSelected] = useState<string>();
  /**
   * Own-account registrations this view made, by rail: the typed account stays
   * here (never beyond the provider) so a Peer-app refusal can re-register on return.
   */
  const [registrations, setRegistrations] = useState<
    ReadonlyMap<string, { account: string; refused: boolean; name: string }>
  >(new Map());
  const currencies = port.payoutCurrencies();
  const setupStatus = useRef<HTMLHeadingElement>(null);
  const settingUp = flow.busy === "setup";
  /** The hold is confirming the shown estimate: its amount and app cannot change under it. */
  const frozen = settingUp || flow.busy === "confirming";
  function selectApp(rail?: string) {
    // The same app again keeps its estimate.
    if (rail !== undefined && rail === selected) return;
    setSelected(rail);
    flow.clearSetupNotice();
    // A changed amount or app replaces the shown estimate.
    if (reviewing) flow.edit();
  }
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
  const amountInput = useRef<HTMLInputElement>(null);
  const focusAfterBalanceRetry = useRef(false);
  useLayoutEffect(() => {
    if (balanceNote || !focusAfterBalanceRetry.current) return;
    focusAfterBalanceRetry.current = false;
    if (document.activeElement === document.body) amountInput.current?.focus();
  }, [balanceNote]);
  const { state, now, refresh } = useOfframpRails({
    port,
    runtime: flow.runtime,
    settlement,
    account,
    amount: canCheck ? amount : undefined,
    currency,
    enabled: active,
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
  const setup = blocked.filter(
    ({ offer }) =>
      offer.availability.state === "setup_required" &&
      offer.availability.requirement_codes.includes("maker_account_setup"),
  );
  const chosen = selectable.find((c) => c.card.id === selected);
  const setupFound = setup.find(({ card }) => card.id === selected);
  // A currency change keeps the app: its card stays put until the new read lands.
  const lastChoice = useRef<{ currency: string; choice: (typeof cards)[number] }>(undefined);
  useLayoutEffect(() => {
    const choice = chosen ?? setupFound;
    if (choice) lastChoice.current = { currency, choice };
  });
  const kept =
    !checked &&
    state.status !== "idle" &&
    lastChoice.current !== undefined &&
    lastChoice.current.currency !== currency &&
    lastChoice.current.choice.card.id === selected
      ? lastChoice.current.choice
      : undefined;
  const setupChoice = setupFound ?? (kept && !kept.card.selectable ? kept : undefined);
  // The app has no estimate in the new currency: its old review must not stay.
  useEffect(() => {
    if (repricing && checked && !chosen) flow.edit();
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
  // It stays on screen while Peer is read again, so nothing else flashes up.
  const sellerStep =
    selected !== undefined && registration && !chosen && (setupChoice || state.status === "loading")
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
    if (selected !== undefined || !checked || state.status !== "done") return;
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
  /** The offer an estimate was last asked for: one automatic try per offer. */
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
  const lost =
    selected !== undefined &&
    !chosen &&
    !setupChoice &&
    (selectable.length > 0 || setup.length > 0);
  const estimateFor = (offer: RampOffer) =>
    state.status === "done" ? state.estimates.find((e) => e.offerId === offer.offer_id) : undefined;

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
  else if (checked && selectable.length === 0 && setup.length === 0)
    status =
      cards.length === 0
        ? overallCard(state.availability, "offramp").reason
        : blocked.every(({ card }) => card.state === "expired")
          ? "Offers expired"
          : "No payout apps available";

  function choices(items: typeof cards, close: () => void) {
    return items.map(({ card, offer }) => {
      const est = estimateFor(offer);
      return (
        <RailChoice
          key={card.id}
          card={card}
          name={card.name}
          selected={selected === card.id}
          disabled={frozen}
          status={
            est && est.receive.asset.kind === "fiat"
              ? formatEstimate(
                  est.receive.atomic,
                  est.receive.asset.currency,
                  est.receive.asset.decimals,
                )
              : card.selectable
                ? undefined
                : "Setup required"
          }
          onSelect={() => {
            if (state.status !== "done" || !settlement) return;
            if (
              card.selectable &&
              !railCard(offer, state.intent, settlement, port.now()).selectable
            )
              return;
            selectApp(card.id);
            rememberRampRail("offramp", card.id);
            close();
          }}
        />
      );
    });
  }

  return (
    <>
      <div className="send-form__row ramp-amount-row">
        <label className="send-field">
          <span className="send-field__label">USDC to cash out</span>
          <span className="ramp-amount-row__field">
            <span className="ramp-amount-row__token" aria-hidden="true">
              <TokenMark symbol="USDC" chainId={8453} />
            </span>
            <input
              ref={amountInput}
              className="send-field__control"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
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
                setAmountText(e.target.value);
                selectApp();
              }}
            />
          </span>
          {amountInvalid && (
            <span id={`${id}-amount-error`} className="send-field__error">
              Enter a valid amount
            </span>
          )}
        </label>
        {account && (
          <button
            type="button"
            className="send-secondary"
            disabled={!max || frozen}
            onClick={() => {
              if (!max) return;
              setAmountText(usdcDecimal(max.toString()));
              selectApp();
            }}
          >
            Max
          </button>
        )}
      </div>
      {!account && swapToBaseUsdcHref && (
        <p className="send-note">
          <a href={swapToBaseUsdcHref} target="_self">
            Swap to USDC on Base
          </a>
        </p>
      )}
      {/* The review below has its own disclosures. */}
      {!reviewing && <RampDisclosure direction="offramp" />}

      {/* The payment-app row below already asks for the amount. */}
      {status && !reviewing && !(active && awaitingAmount) && (
        <p
          // The picker row already shows this line: keep it for screen readers only.
          className={
            WIDGET_LOOK === "candidate-d" && active && cards.length === 0 && !chosen && !setupChoice
              ? "sr-only"
              : "send-note"
          }
          id={`${id}-cash-out-status`}
          role="status"
        >
          {status}
        </p>
      )}
      {(deficit !== undefined || (balanceEnabled && balanceRead.isError) || balanceNote) &&
        !overCap && (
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
      {active && deficit !== undefined && onFund && (
        <FundingChoices deficit={deficit} onFund={onFund} />
      )}

      {active && (
        <div className="ramp-payout-row">
          <RailPicker
            title="Payout app"
            guest={!account}
            disabled={frozen}
            selected={(chosen ?? setupChoice ?? kept)?.card}
            cards={cards.map(({ card }) => card)}
            // The line above already says how much is missing.
            availability={deficit === undefined ? status : ""}
            unavailable={blocked
              .filter(
                ({ card, offer }) =>
                  card.state !== "expired" && !setup.some((item) => item.offer === offer),
              )
              .map(({ card }) => card)}
            choices={selectable.length ? (close) => choices(selectable, close) : undefined}
            setup={setup.length ? (close) => choices(setup, close) : undefined}
          />
          <span className="ramp-payout-row__currency">
            <select
              className="send-field__control"
              aria-label="Receive in"
              value={currency}
              disabled={frozen}
              onChange={(e) => {
                setCurrency(e.target.value);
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
        </div>
      )}
      {setupChoice && !sellerStep && !registration?.refused && (
        <AccountSetup
          key={setupChoice.card.id}
          flow={flow}
          rail={setupChoice.offer.rail.id}
          name={setupChoice.card.name}
          requirements={setupChoice.card.needs}
          onSubmit={(account) =>
            register(setupChoice.offer.rail.id, setupChoice.card.name, account)
          }
        />
      )}
      {sellerStep && registration && selected !== undefined && (
        <SellerSetup
          key={selected}
          flow={flow}
          headingRef={setupStatus}
          rail={selected}
          name={registration.name}
          step={sellerStep}
          checking={state.status === "loading"}
          accountKey={registration.account}
          onChangeAccount={() => {
            flow.forgetRegistration(selected);
            setRegistrations((map) => {
              const next = new Map(map);
              next.delete(selected);
              return next;
            });
            flow.clearSetupNotice();
          }}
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
      {!reviewing && !setupChoice && !sellerStep && (
        <div className="ramp-bottom-action">
          {!account && onConnectRequest ? (
            <button type="button" className="submit-btn send-cta" onClick={onConnectRequest}>
              Connect wallet
            </button>
          ) : (
            chosen &&
            (flow.busy === "estimating" ? (
              <p className="send-note" role="status">
                Getting estimate…
              </p>
            ) : (
              // Only when the automatic estimate is not coming: after a failure,
              // or once this read's estimate was asked for and never landed.
              (flow.notice || estimatedFor.current === chosen.offer) && (
                <button
                  type="button"
                  className="submit-btn send-cta"
                  disabled={overCap !== undefined || state.status !== "done" || flow.busy !== false}
                  onClick={() => {
                    if (state.status !== "done") return;
                    estimatedFor.current = chosen.offer;
                    void flow.estimate(
                      chosen.offer,
                      state.intent,
                      () => currentEstimate.current === chosen.offer,
                    );
                  }}
                >
                  {flow.notice ? "Try again" : "Get estimate"}
                </button>
              )
            ))
          )}
        </div>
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
            const amount = formatTokenAmount(balance, fromToken.decimals, 2);
            return (
              <button
                key={fromChainId + fromToken.address}
                type="button"
                className="fund__tile"
                aria-label={`Use ${amount} ${fromToken.symbol} on ${network}`}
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

/** What each app calls the account, by display name. */
const PAYEE_FORMS: Readonly<Record<string, { label: string; hint?: string }>> = {
  Venmo: { label: "@username" },
  Wise: { label: "Wisetag", hint: "Turn on “Find me by Wisetag”" },
  Revolut: { label: "Revolut tag" },
};

/** Own-account entry: the handle must belong to the user; copy says so. */
function PayeeFields({
  rail,
  value,
  owned,
  onValue,
  onOwned,
  error,
  setup = false,
  disabled = false,
}: {
  rail: string;
  value: string;
  /** Absent: no ownership checkbox (setup states ownership in its copy). */
  owned?: boolean;
  onValue: (v: string) => void;
  onOwned?: (v: boolean) => void;
  error?: string;
  setup?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const { label: accountLabel, hint } = PAYEE_FORMS[rail] ?? { label: "Account ID" };
  return (
    <>
      <div className="send-field">
        <div className="ramp-payee__head">
          <label className="send-field__label" htmlFor={id}>
            {setup ? accountLabel : `Your own ${rail} account`}
          </label>
          {hint && (
            <span id={`${id}-hint`} className="send-field__hint">
              {hint}
            </span>
          )}
        </div>
        <input
          id={id}
          className="send-field__control send-field__control--mono"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={value}
          // The account's form ("Wisetag", "Revolut tag") as a placeholder:
          // the label already says whose account it is.
          placeholder={setup ? undefined : accountLabel}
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
      </div>
      {onOwned && (
        <label className="send-check">
          <input
            type="checkbox"
            checked={owned ?? false}
            disabled={disabled}
            onChange={(e) => onOwned(e.target.checked)}
          />
          <span>{`This ${rail} account is mine`}</span>
        </label>
      )}
    </>
  );
}

function AccountSetup({
  flow,
  rail,
  name,
  requirements,
  onSubmit,
}: {
  flow: Flow;
  rail: string;
  name: string;
  requirements: string[];
  onSubmit: (account: string) => void;
}) {
  const titleId = useId();
  const [value, setValue] = useState("");
  const error = value === "" ? undefined : payeeError(value, rail);
  const disclosures = requirements.filter((requirement) => requirement !== "Your own account");
  return (
    <form
      className="send-form ramp-account-setup"
      aria-labelledby={titleId}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (payeeError(value, rail) !== undefined || flow.busy !== false) return;
        onSubmit(value);
      }}
    >
      <div className="ramp-account-setup__intro">
        <h3 id={titleId} className="ramp-rail__name">{`Set up ${name} with Peer`}</h3>
        <p className="send-note">{["Your own account only", ...disclosures].join(". ")}.</p>
      </div>
      <PayeeFields
        setup
        rail={name}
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
  headingRef,
  rail,
  name,
  step,
  checking,
  onRecheck,
  onChangeAccount,
  accountKey,
}: {
  flow: Flow;
  headingRef: RefObject<HTMLHeadingElement | null>;
  rail: string;
  name: string;
  step: "connect" | "peer_app";
  checking: boolean;
  onRecheck: () => void;
  onChangeAccount: () => void;
  /** The registered account this step is for; a change makes older connects stale. */
  accountKey: string;
}) {
  const [connecting, setConnecting] = useState(false);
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
      <div className="ramp-account-setup__intro">
        <h3 ref={headingRef} tabIndex={-1} className="ramp-rail__name">
          {`Connect ${name} to Peer`}
        </h3>
        <p className="send-note" role="status">
          {checking
            ? "Checking Peer…"
            : connecting
              ? "Finish in Peer's window."
              : step === "connect"
                ? "Registered."
                : `Registered. Finish ${name} setup in Peer.`}
        </p>
      </div>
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
            setConnecting(true);
            const account = accountKey;
            void flow.connectSeller(rail).then(() => {
              setConnecting(false);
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
  repricing,
  draft,
  setDraft,
  stealthLinked,
  onLapsed,
}: {
  flow: Flow;
  quote: OfframpQuote;
  /** The payout currency changed: this estimate is replaced in place, never confirmed. */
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
  const termsId = useId();
  const acceptsId = useId();
  const port = useOfframpPort();
  const { preview } = quote;
  const [now, setNow] = useState(() => port.now());
  const { payee } = draft;
  const setPayee = (value: string) => setDraft({ ...draft, payee: value });
  const confirmedMask = quote.registeredPayee;
  const left = estimateSecondsLeft(preview, now);
  const stale = left === 0;
  const escrow = port.escrow();

  // A lapsed estimate is read again on its own (back through the rails, which
  // re-estimate the same app); nothing the user typed is lost.
  useEffect(() => {
    if (stale && !repricing && flow.busy === false) onLapsed(false);
  }, [stale, repricing, flow.busy]);
  // Flip to stale exactly at expiry: one timer, no ticking.
  useEffect(() => {
    if (stale) return;
    const at = Date.parse(preview.expires_at);
    const timer = setTimeout(() => setNow(port.now()), Math.max(0, at - port.now()) + 1);
    return () => clearTimeout(timer);
  }, [port, preview, stale]);

  const fiat = preview.receive.asset;
  const fees = preview.fees.filter((f) => BigInt(f.money.atomic) > 0n);
  // Fiat per USDC, from the estimate's exact atomics (Cash out sends USDC for fiat).
  const rate =
    fiat.kind === "fiat"
      ? rampRate(
          { atomic: preview.receive.atomic, decimals: fiat.decimals },
          { atomic: preview.pay.atomic, decimals: preview.pay.asset.decimals },
        )
      : undefined;
  // EUR and GBP follow the market: the floor the deposit is encoded with.
  const least =
    fiat.kind === "fiat" ? minimumPayout(fiat.currency, preview.receive.atomic) : undefined;
  const error = payee === "" ? undefined : payeeError(payee, quote.offer.rail.id);
  const ready =
    (confirmedMask !== undefined || (payee !== "" && error === undefined)) &&
    !stale &&
    !repricing &&
    flow.busy === false;

  return (
    <section className="send-review" aria-label="Review cash-out">
      <div className="ramp-quote">
        <InfoPopover label="Cash out disclosures">
          <p>{RAMP_PRIVACY_SUMMARY.offramp}</p>
          <p>Deposit to Peer escrow</p>
          {escrow && (
            <dl className="ramp-quote__escrow">
              <dt>Escrow address</dt>
              <dd>
                <AddressValue
                  value={escrow}
                  label="Escrow address"
                  copyLabel="Copy escrow address"
                />
              </dd>
            </dl>
          )}
        </InfoPopover>
        <dl className="ramp-quote__lead">
          <div>
            <dt>You send</dt>
            <dd className="ramp-quote__amount">{formatUsdc(preview.pay.atomic)}</dd>
          </div>
          <div>
            <dt>You get</dt>
            <dd className="ramp-quote__amount">
              {repricing ? (
                <span className="skeleton ramp-quote__pending" />
              ) : fiat.kind === "fiat" ? (
                formatEstimate(preview.receive.atomic, fiat.currency, fiat.decimals)
              ) : (
                "Unknown"
              )}
            </dd>
          </div>
        </dl>
        <div className="ramp-quote__meta-row">
          <dl className="ramp-quote__meta">
            {/* The picker above names the app; a phone drops it here (phone.css). */}
            <div className="ramp-quote__app">
              <dt>App</dt>
              <dd>{quote.railName}</dd>
            </div>
            {/* The rate beside the app, so the two amounts keep a line each. */}
            {rate && (
              <div>
                <dt>Rate</dt>
                <dd>{repricing ? <span className="skeleton ramp-quote__pending" /> : rate}</dd>
              </div>
            )}
            {fiat.kind === "fiat" && least !== undefined && (
              <div>
                <dt>Minimum</dt>
                <dd>
                  {repricing ? (
                    <span className="skeleton ramp-quote__pending" />
                  ) : (
                    formatFiat(least, fiat.currency, fiat.decimals)
                  )}
                </dd>
              </div>
            )}
            {fees.length > 0 && (
              <div>
                <dt>Fees</dt>
                <dd>
                  {fees
                    .map(
                      (f) =>
                        `${formatUsdc(f.money.atomic)} (${f.code === "peer_fee" ? "Peer fee" : f.code === "maker_fee" ? "Rate fee" : "Fee"})`,
                    )
                    .join(", ")}
                </dd>
              </div>
            )}
            <div className="ramp-quote__estimate">
              <dt>Estimate</dt>
              <dd role="status">
                {repricing
                  ? "Getting estimate…"
                  : stale
                    ? "Expired"
                    : `Valid until ${formatRampTime(preview.expires_at)}`}
              </dd>
            </div>
            {confirmedMask !== undefined && (
              <div>
                <dt>Payout account</dt>
                <dd>{confirmedMask}</dd>
              </div>
            )}
          </dl>
        </div>
      </div>

      {confirmedMask === undefined && (
        <div className="send-form" aria-label="Payout account" role="group">
          <PayeeFields rail={quote.railName} value={payee} onValue={setPayee} error={error} />
        </div>
      )}

      {stealthLinked && <p className="ramp-warning">Links your stealth payment to you</p>}

      <RampTerms
        direction="offramp"
        id={termsId}
        acceptsId={acceptsId}
        accepts="Holding deposits to Peer and accepts the terms."
      >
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
              describedBy={`${acceptsId} ${termsId}`}
              onConfirm={() => {
                void flow.confirm(quote.registeredPayee ? undefined : payee);
              }}
            />
          )}
        </div>
      </RampTerms>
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
  const needsHash = leg.state === "in_doubt" && order.pendingAction !== undefined;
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
                {formatTokenAmount(
                  BigInt(delivered.atomic),
                  delivered.asset.decimals,
                  delivered.asset.decimals,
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
          {detail}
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
              {flow.busy === "wallet" ? "Waiting for wallet…" : "Approve in wallet"}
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
