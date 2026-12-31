/**
 * RampRails
 *
 * Live Peer rail availability for Trade/Buy (`onramp`) and Trade/Cash out
 * (`offramp`). A short disclosure and expandable facts precede the rail choice.
 * Fresh `available` offers are selectable buttons in the picker; every other rail stays readable in a list with its state, reason
 * and next step in text. Nothing here starts a purchase or a cash-out: the
 * selection is held for the execution flow that follows (W2/W4).
 */

import { RampDisclosure } from "./RampDisclosure.js";
import { RailChoice, RailPicker } from "./RailTiles.js";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { RampDirection, RampIntent, RampOffer } from "@xochi/client";
import {
  formatRampTime,
  overallCard,
  parseRampAmount,
  preferredRail,
  railCard,
  type RailCard,
} from "./model.js";
import { lastRampRail, rememberRampRail } from "./lastRail.js";
import { useRampDiscovery } from "./useRampDiscovery.js";
import { diagCode, useDiagOnce } from "../../lib/diagnostics.js";
import type { DiagCode } from "@xochi/widget-lib";
import { formatUsdc } from "../offramp/model.js";
import { useLook } from "../../hooks/useLook.js";

const COPY: Record<
  RampDirection,
  { title: string; amountLabel: string; currencyLabel: string; selected: string }
> = {
  onramp: {
    title: "Buy USDC",
    amountLabel: "USDC to receive",
    currencyLabel: "Pay in",
    selected: "Not charged yet",
  },
  offramp: {
    title: "Cash out",
    amountLabel: "USDC to cash out",
    currencyLabel: "Receive in",
    selected: "Nothing sent yet",
  },
};

/** The overall card's dead end, by its status line (model.ts `overallCard`). */
const OVERALL_CODES: ReadonlyMap<string, DiagCode> = new Map([
  ["No offer", "no_offer"],
  ["Lookup failed", "lookup_failed"],
]);

/** Buy takes USD only; Cash out's own list is the port's (`payoutCurrencies`). */
const takesCurrency = (direction: RampDirection, currency: string) =>
  direction === "offramp" || currency === "USD";

interface RampRailsProps {
  direction: RampDirection;
  /** Connected wallet, the onramp recipient and offramp seller. */
  account: string | undefined;
  /** Host default (`fiatCurrency`), ignored where this direction cannot take it;
   *  the only other choice is USD. */
  fiatCurrency?: string;
  draft?: { amount: string; currency: string; rail: string };
  /** Whether this surface is the visible one; hidden surfaces read nothing. */
  active: boolean;
  onConnectRequest?: () => void;
  renderSelected?: (
    intent: RampIntent,
    offer: RampOffer,
    lock: (value?: boolean) => void,
    /** The selected offer lapsed: read the offers again (a fresh one remounts the review). */
    renew: () => void,
  ) => ReactNode;
}

export function RampRails({
  direction,
  account,
  fiatCurrency: hostCurrency = "USD",
  draft,
  active,
  onConnectRequest,
  renderSelected,
}: RampRailsProps) {
  const id = useId();
  const look = useLook();
  const fiatCurrency = takesCurrency(direction, hostCurrency) ? hostCurrency : "USD";
  const [locked, setLocked] = useState<{ intent: RampIntent; offer: RampOffer }>();
  const copy = COPY[direction];
  const [amountText, setAmountText] = useState(draft?.amount ?? "");
  const [currency, setCurrency] = useState(draft?.currency ?? fiatCurrency);
  const [selected, setSelected] = useState<string | undefined>(draft?.rail);
  const unsupportedCurrency = !takesCurrency(direction, currency);
  const amount = parseRampAmount(amountText);
  const amountInvalid = amountText.trim() !== "" && amount === undefined;
  const { state, now, readClock, settlement, refresh, cap } = useRampDiscovery({
    direction,
    amount,
    currency,
    account,
    enabled: active && !unsupportedCurrency,
    // A selected app keeps its offer fresh under the review only while someone is here.
    autoRefresh: locked ? false : selected === undefined ? true : "present",
  });

  const checked =
    state.status === "done" &&
    !unsupportedCurrency &&
    state.intent.exact.money.atomic === amount &&
    state.intent.fiat.currency === currency &&
    state.intent.recipient === account;
  const lookupExpired =
    checked && state.result.offerStatusUntil !== undefined && state.result.offerStatusUntil <= now;
  const fresh: RailCard[] =
    checked && settlement && !lookupExpired
      ? state.result.offers.map((offer) => railCard(offer, state.intent, settlement, now))
      : [];
  const selectable = fresh.filter((c) => c.selectable);
  // Expired offers say so once, in the status line: never per row.
  const expired = lookupExpired || (!selectable.length && fresh.some((c) => c.state === "expired"));
  const cards = expired ? [] : fresh;
  const blocked = cards
    .filter((c) => !c.selectable)
    .map((card) => {
      if (direction !== "onramp") return card;
      const anotherApp = selectable.length ? "Pick another app" : undefined;
      if (card.state === "not_supported")
        return {
          ...card,
          reason: "Not for this amount",
          next: anotherApp ?? "Try another amount",
        };
      if (card.state === "temporarily_unavailable" && !card.retryAfter)
        return {
          ...card,
          reason: "No offer right now",
          next: anotherApp ?? "Try another amount",
        };
      return card;
    });
  const flow = direction === "onramp" ? "buy" : "cashout";
  const overall =
    checked && !expired && cards.length === 0
      ? overallCard(state.result.availability, direction)
      : undefined;
  const deadEnd: DiagCode | undefined =
    account && !settlement
      ? "temporarily_unavailable"
      : expired
        ? "results_expired"
        : overall
          ? (OVERALL_CODES.get(overall.status) ?? diagCode(overall.state))
          : checked && selectable.length === 0 && blocked.length > 0
            ? diagCode(blocked[0].state)
            : undefined;
  useDiagOnce(
    deadEnd === undefined ? null : { kind: "stuck", flow, stage: "rails", code: deadEnd },
  );
  // Nothing chosen: preselect the app used last, else the best estimate. A
  // quote is a read; nothing starts until the user holds. The preselection is
  // committed (like a pick) once there is a review to show, so a refresh never
  // moves the app under the user; until then the list keeps itself fresh.
  const preferred =
    selected === undefined && !locked && checked && !expired && state.status === "done"
      ? preferredRail({
          direction,
          choices: state.result.offers
            .filter((offer) => selectable.some((card) => card.id === offer.rail.id))
            .map((offer) => ({ id: offer.rail.id, offerId: offer.offer_id })),
          estimates: state.result.estimates,
          last: lastRampRail(direction),
        })
      : undefined;
  const chosen = selectable.find((c) => c.id === (selected ?? preferred));
  useEffect(() => {
    if (renderSelected && selected === undefined && preferred !== undefined) setSelected(preferred);
  }, [renderSelected, selected, preferred]);
  const canChooseAnother = selected !== undefined && chosen === undefined && selectable.length > 0;
  const currencies = [...new Set([fiatCurrency, "USD"])];

  const awaitingAmount = Boolean(account) && amount === undefined && !amountInvalid;
  let status: string | undefined;
  // Candidate D's picker row shows the status when it has no apps to count.
  const rowCarriesStatus =
    look === "candidate-d" && active && !locked && cards.length === 0 && !chosen;
  // A purchase in progress owns the screen: no discovery state around its quote.
  if (locked) status = undefined;
  else if (!account) status = onConnectRequest ? undefined : "Connect a wallet";
  else if (!settlement) status = "Peer unavailable. Try later.";
  else if (unsupportedCurrency) status = "USD only";
  else if (canChooseAnother) status = "App unavailable. Pick another.";
  else if (awaitingAmount) status = "Enter an amount";
  else if (cap !== undefined) status = `Limit: ${formatUsdc(cap)}`;
  else if (state.status === "loading") status = "Checking…";
  else if (expired) status = "Offers expired";
  else if (direction === "onramp" && checked && blocked.length > 0 && !selectable.length)
    status = "No payment apps for this amount";

  if (!status && overall) {
    status = overall.retryAfter
      ? `${overall.reason}. Retry after ${formatRampTime(overall.retryAfter)}.`
      : overall.state === "setup_required"
        ? (overall.next ?? overall.reason)
        : overall.reason;
  }

  return (
    <section className="ramp-rails" aria-label={copy.title}>
      <div className="send-form__row">
        <label className="send-field">
          <span className="send-field__label">{copy.amountLabel}</span>
          <input
            className="send-field__control"
            disabled={locked !== undefined}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={amountText}
            aria-invalid={amountInvalid}
            aria-describedby={amountInvalid ? `${id}-amount-error` : undefined}
            onChange={(e) => {
              setAmountText(e.target.value);
              setSelected(undefined);
            }}
          />
          {amountInvalid && (
            <span id={`${id}-amount-error`} className="send-field__error">
              Enter a valid amount
            </span>
          )}
        </label>
        {currencies.length > 1 && (
          <label className="send-field">
            <span className="send-field__label">{copy.currencyLabel}</span>
            <select
              className="send-field__control"
              value={currency}
              disabled={locked !== undefined}
              aria-describedby={unsupportedCurrency && account ? `${id}-buy-status` : undefined}
              onChange={(e) => {
                setCurrency(e.target.value);
                setSelected(undefined);
              }}
            >
              {currencies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <RampDisclosure direction={direction} />

      {/* The payment-app row below already asks for the amount. */}
      {status && !(active && awaitingAmount) && (
        <p
          // The picker row already shows this line: keep it for screen readers only.
          className={rowCarriesStatus ? "sr-only" : "send-note"}
          id={`${id}-buy-status`}
          role="status"
        >
          {status}
        </p>
      )}

      {!locked && (
        <>
          {active && (
            <RailPicker
              title="Payment app"
              guest={!account}
              selected={chosen}
              cards={cards}
              availability={status}
              unavailable={blocked}
              choices={
                selectable.length
                  ? (close) =>
                      selectable.map((card) => (
                        <RailChoice
                          key={card.id}
                          card={card}
                          name={card.name}
                          selected={chosen?.id === card.id}
                          onSelect={() => {
                            if (state.status !== "done" || !settlement) return;
                            const offer = state.result.offers.find(
                              (item) => item.rail.id === card.id,
                            );
                            const current = readClock();
                            if (
                              !offer ||
                              (state.result.offerStatusUntil ?? Infinity) <= current ||
                              !railCard(offer, state.intent, settlement, current).selectable
                            )
                              return;
                            setSelected(card.id);
                            rememberRampRail(direction, card.id);
                            close();
                          }}
                        />
                      ))
                  : undefined
              }
            />
          )}
          {!account && onConnectRequest && (
            <button
              type="button"
              className="submit-btn send-cta ramp-bottom-action"
              onClick={onConnectRequest}
            >
              Connect wallet
            </button>
          )}

          {/* A chosen app's quote renews on its own: "Check again" is only for no choice. */}
          {(checked || state.status === "loading") &&
            !unsupportedCurrency &&
            !(renderSelected && chosen) && (
              <button
                type="button"
                className="send-secondary"
                aria-disabled={!checked}
                aria-busy={state.status === "loading"}
                onClick={() => {
                  if (checked) refresh();
                }}
              >
                Check again
              </button>
            )}
        </>
      )}

      {renderSelected &&
        (locked
          ? renderSelected(
              locked.intent,
              locked.offer,
              (value = true) => {
                if (!value) {
                  setLocked(undefined);
                  setSelected(undefined);
                  refresh();
                }
              },
              // A locked view keeps its offer: a lapsed one unlocks for a fresh
              // read (the view asks only while nothing was sent), same app kept.
              () => {
                setLocked(undefined);
                refresh();
              },
            )
          : chosen && state.status === "done"
            ? renderSelected(
                state.intent,
                state.result.offers.find((offer) => offer.rail.id === chosen.id)!,
                () =>
                  setLocked({
                    intent: state.intent,
                    offer: state.result.offers.find((offer) => offer.rail.id === chosen.id)!,
                  }),
                refresh,
              )
            : null)}

      {chosen && !renderSelected && (
        <p className="send-note" role="note">
          {`${chosen.name} selected. ${copy.selected}`}
        </p>
      )}
    </section>
  );
}
