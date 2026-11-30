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

import { useMemo, useState } from "react";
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
  cashoutSource,
  liveStealthCashoutPort,
  parseMinRate,
  refundMetaAddressOf,
  type StealthCashoutPort,
} from "./stealthCashout.js";
import { useStealthCashout } from "./useStealthCashout.js";

const usdc = (atomic: bigint) => `${formatTokenAmount(atomic, 6, 6)} USDC`;

export function StealthCashoutRoute({
  payment,
  port = liveStealthCashoutPort,
  onClose,
}: {
  payment: ChainStealthPayment;
  port?: StealthCashoutPort;
  onClose(): void;
}) {
  const config = STEALTH_CASHOUT;
  const stealth = useStealth();
  const keys = stealth.getKeys();
  const source = useMemo(() => cashoutSource(payment, config), [payment, config]);
  if (!config || !source || !keys) return null;
  return (
    <StealthCashoutFlow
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
  onClose,
}: Parameters<typeof useStealthCashout>[0] & { onClose(): void }) {
  const flow = useStealthCashout({ source, refundMetaAddress, config, port });
  const { model } = flow;
  const [rail, setRail] = useState(config.rails[0]?.id ?? "");
  const currencies = config.rails.find((r) => r.id === rail)?.currencies ?? [];
  const [currency, setCurrency] = useState(currencies[0] ?? "");
  const [account, setAccount] = useState("");
  const [rateText, setRateText] = useState("");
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
              void flow.prepare({ rail, currency, minRate, payeeAccount: account });
          }}
        >
          <fieldset disabled={flow.busy}>
            <label className="send-field">
              <span className="send-field__label">{COPY.rail}</span>
              <select
                className="send-field__control"
                value={rail}
                onChange={(e) => {
                  setRail(e.target.value);
                  setCurrency(
                    config.rails.find((r) => r.id === e.target.value)?.currencies[0] ?? "",
                  );
                }}
              >
                {config.rails.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="send-field">
              <span className="send-field__label">{COPY.currency}</span>
              <select
                className="send-field__control"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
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
          </div>
          <div className="stealth-cashout__notes">
            {[...COPY.delay, ...COPY.refund].map((line) => (
              <p key={line}>{line}</p>
            ))}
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
