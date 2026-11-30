/**
 * OfframpRoute's "from stealth" mode: cash a scanned stealth payment out through Peer with
 * Riddler as the maker.
 *
 *   form   -> rail, currency, payout account, rate floor (the amount is the payment);
 *   review -> the verified Peer quote, then the linkability warning, then one sign action;
 *   order  -> Riddler's status, cancel while it is available.
 *
 * The source is the payment's stealth account and only its stealth key signs. The connected
 * wallet is not read here.
 */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { InfoButton } from "../../components/InfoButton.js";
import { STEALTH_CASHOUT } from "../../config.js";
import { useStealth } from "../../hooks/useStealth.js";
import type { ChainStealthPayment } from "../../hooks/useStealthScanner.js";
import { formatTokenAmount } from "../../utils/format.js";
import { formatRampTime } from "../availability/model.js";
import {
  CASHOUT_COPY as COPY,
  CASHOUT_ERROR_COPY,
  CASHOUT_ERROR_FALLBACK,
  CASHOUT_STATUS_COPY,
  cashoutMinimum,
  cashoutSource,
  formatMinRate,
  liveStealthCashoutPort,
  parseMinRate,
  refundMetaAddressOf,
  type CashoutRailOption,
  type StealthCashoutPort,
} from "./stealthCashout.js";
import { useStealthCashout } from "./useStealthCashout.js";

const usdc = (atomic: bigint) => `${formatTokenAmount(atomic, 6, 6)} USDC`;

export function StealthCashoutRoute({
  payment,
  rails,
  port = liveStealthCashoutPort,
  onClose,
}: {
  payment: ChainStealthPayment;
  /** From discovery, or the env fallback (`cashoutRailOptions`). */
  rails: readonly CashoutRailOption[];
  port?: StealthCashoutPort;
  onClose(): void;
}) {
  const config = STEALTH_CASHOUT;
  const stealth = useStealth();
  const keys = stealth.getKeys();
  const source = useMemo(
    () => cashoutSource(payment, config, cashoutMinimum(rails)),
    [payment, config, rails],
  );
  if (!config || !source || !keys) return null;
  return (
    <StealthCashoutFlow
      rails={rails}
      key={`${payment.chainId}:${source.stealthAddress}`}
      source={source}
      refundMetaAddress={refundMetaAddressOf(keys)}
      config={config}
      port={port}
      onClose={onClose}
    />
  );
}

export function StealthCashoutFlow({
  source,
  refundMetaAddress,
  config,
  port,
  rails,
  onClose,
}: Parameters<typeof useStealthCashout>[0] & {
  rails: readonly CashoutRailOption[];
  onClose(): void;
}) {
  const flow = useStealthCashout({ source, refundMetaAddress, config, port });
  const { model } = flow;
  // Only corridors whose minimum this payment meets: v1 cashes out the full amount.
  const options = rails.filter((o) => source.amount >= o.minimum);
  const railIds = [...new Set(options.map((o) => o.rail))];
  const [rail, setRail] = useState(railIds[0] ?? "");
  const currencies = options.filter((o) => o.rail === rail).map((o) => o.currency);
  const [currency, setCurrency] = useState(currencies[0] ?? "");
  const [account, setAccount] = useState("");
  const rateFor = (r: string, c: string) => {
    const rate = options.find((o) => o.rail === r && o.currency === c)?.indicativeRate;
    return rate ? formatMinRate(rate) : "";
  };
  const [rateText, setRateText] = useState(() => rateFor(rail, currency));
  const minRate = parseMinRate(rateText);
  const ready =
    !!rail && currencies.includes(currency) && account.trim().length > 0 && minRate !== null;
  const errorLine =
    model.error !== null ? (CASHOUT_ERROR_COPY[model.error] ?? CASHOUT_ERROR_FALLBACK) : null;
  const editing = ["idle", "preparing", "refused", "failed"].includes(model.phase);
  const q = model.verified?.quote;

  return (
    <section className="send-review stealth-cashout" aria-label={COPY.title}>
      <h4>{COPY.title}</h4>
      <dl className="send-review__facts">
        <dt>{COPY.amount}</dt>
        <dd>{usdc(source.amount)}</dd>
      </dl>

      {editing && (
        <form
          className="send-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && minRate !== null)
              void flow.prepare({ rail, currency, minRate, payeeAccount: account.trim() });
          }}
        >
          <fieldset disabled={flow.busy}>
            <label className="send-field">
              <span className="send-field__label">{COPY.rail}</span>
              <select
                className="send-field__control"
                value={rail}
                onChange={(e) => {
                  const next = e.target.value;
                  const c = options.find((o) => o.rail === next)?.currency ?? "";
                  setRail(next);
                  setCurrency(c);
                  setRateText(rateFor(next, c));
                }}
              >
                {railIds.map((id) => (
                  <option key={id} value={id}>
                    {options.find((o) => o.rail === id)!.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="send-field">
              <span className="send-field__label">{COPY.currency}</span>
              <select
                className="send-field__control"
                value={currency}
                onChange={(e) => {
                  setCurrency(e.target.value);
                  setRateText(rateFor(rail, e.target.value));
                }}
              >
                {currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="send-field">
              <span className="send-field__label">{COPY.account}</span>
              <input
                className="send-field__control"
                value={account}
                maxLength={256}
                autoComplete="off"
                onChange={(e) => setAccount(e.target.value)}
              />
            </label>
            <label className="send-field">
              <span className="send-field__label">{COPY.minRate}</span>
              <input
                className="send-field__control"
                value={rateText}
                inputMode="decimal"
                onChange={(e) => setRateText(e.target.value)}
              />
            </label>
            <button type="submit" className="send-secondary" disabled={!ready || flow.busy}>
              {COPY.getQuote}
            </button>
          </fieldset>
        </form>
      )}

      {model.phase === "review" && q && (
        <>
          <dl className="send-review__facts">
            <dt>{COPY.listed}</dt>
            <dd>{usdc(q.buckets.reduce((a, b) => a + b, 0n))}</dd>
            <dt>{COPY.fee}</dt>
            <dd>{usdc(q.fee)}</dd>
            {q.remainder > 0n && (
              <>
                <dt>{COPY.remainder}</dt>
                <dd>{usdc(q.remainder)}</dd>
              </>
            )}
            <dt>{COPY.minRate}</dt>
            <dd>
              {formatTokenAmount(q.minRate, 8, 8)} {q.currency}
            </dd>
            <dt>{COPY.expires}</dt>
            <dd>{formatRampTime(Number(q.expiresAt) * 1000)}</dd>
          </dl>
          <div className="stealth-cashout__warning" role="note" data-testid="cashout-warning">
            {COPY.warning.map((line) => (
              <p key={line}>{line}</p>
            ))}
            <CashoutInfo />
          </div>
          <button
            type="button"
            className="submit-btn send-cta"
            disabled={flow.busy}
            onClick={() => void flow.confirm()}
          >
            {COPY.sign}
          </button>
        </>
      )}

      {model.status && !editing && model.phase !== "review" && (
        <dl className="send-review__facts" role="status">
          <dt>{COPY.title}</dt>
          <dd>{CASHOUT_STATUS_COPY[model.status.status]}</dd>
          {model.status.openUsdc !== null && (
            <>
              <dt>{COPY.listed}</dt>
              <dd>{usdc(model.status.openUsdc)}</dd>
            </>
          )}
        </dl>
      )}
      {(model.phase === "approving" || model.phase === "executing") && !model.status && (
        <p role="status">{CASHOUT_STATUS_COPY.awaiting_approval}</p>
      )}

      {model.phase === "tracking" && model.status?.cancelAvailable && (
        <button
          type="button"
          className="send-secondary"
          disabled={flow.busy}
          onClick={() => void flow.cancel()}
        >
          {COPY.cancel}
        </button>
      )}

      {flow.refusal !== null && <p role="alert">{COPY.refused}</p>}
      {flow.refusal === null && errorLine !== null && <p role="alert">{errorLine}</p>}

      {(editing || model.phase === "review" || model.phase === "closed") && (
        <button type="button" className="send-secondary" disabled={flow.busy} onClick={onClose}>
          {COPY.close}
        </button>
      )}
    </section>
  );
}

/** The (i) popover with the delay and refund notes: click or tap, Esc and outside click close. */
function CashoutInfo() {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onPointer = (e: Event) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);
  return (
    <div className="stealth-cashout__info" ref={root}>
      <InfoButton
        label={COPY.info}
        expanded={open}
        controls={id}
        onClick={() => setOpen((v) => !v)}
      />
      <div
        id={id}
        role="dialog"
        aria-label={COPY.info}
        hidden={!open}
        className="stealth-cashout__popover"
      >
        {open && [...COPY.delay, ...COPY.refund].map((line) => <p key={line}>{line}</p>)}
      </div>
    </div>
  );
}
