import { useId, useRef } from "react";
import { RailChoice } from "../../../../ramp/availability/RailTiles.js";
import { RAIL_NAMES } from "../../../../ramp/availability/model.js";
import { PRIVATE_SALE_APPS } from "../../../../ramp/offramp/privateSale.js";
import { chainName } from "../../addressSend.js";
import { Amount } from "../Amount.js";
import { BackButton } from "../BackButton.js";
import { STEALTH_SEND_COPY as COPY } from "../copy.js";
import { HoldToSend } from "../HoldToSend.js";
import { AssetMark, useFocusOnOpen } from "../Logos.js";
import type { SendableRow } from "../rows.js";

export type CashoutState =
  | { status: "editing" | "working" }
  | { status: "refused"; words: string; retry: boolean }
  /**
   * `stays` is left at the address; `gets` is what the sale brings, as shown ("≈ 19.98 USD").
   * At the live rate that is only today's value: `market` has the rate now and the floor.
   * `linked`: another address already sold to this account, so that warning is highlighted.
   */
  | {
      status: "ready";
      fee: bigint;
      stays: bigint;
      gets: string;
      linked?: boolean;
      market?: { rate: string; min: string };
    };

export function CashoutView({
  row,
  apps,
  app,
  name,
  state,
  focus = false,
  onBack,
  onApp,
  onName,
  onContinue,
  onCashOut,
}: {
  row: SendableRow;
  apps: readonly string[];
  app: string | null;
  name: string;
  state: CashoutState;
  focus?: boolean;
  onBack: () => void;
  onApp: (app: string) => void;
  onName: (name: string) => void;
  onContinue: () => void;
  onCashOut: () => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnOpen(heading, focus);
  const refused = state.status === "refused" ? state : null;
  const working = state.status === "working";
  const hint = app === null ? "" : (PRIVATE_SALE_APPS[app] ?? "");
  return (
    <section className="stealth-send" aria-labelledby={`${id}-title`}>
      <div className="stealth-send__head">
        <BackButton onClick={onBack} />
        <h2 id={`${id}-title`} className="stealth-send__title" tabIndex={-1} ref={heading}>
          {COPY.cashOutTitle} <AssetMark symbol={row.info.symbol} chainId={row.chainId} />
          <Amount amount={row.amount} info={row.info} />
          <span className="sr-only">, {chainName(row.chainId)}</span>
        </h2>
      </div>
      <div role="group" aria-label={COPY.payoutApp} className="ramp-tile-group">
        <div className="ramp-tile-grid stealth-send__apps">
          {apps.map((rail) => (
            <RailChoice
              key={rail}
              card={{ id: rail }}
              name={RAIL_NAMES[rail]!}
              selected={app === rail}
              disabled={working}
              onSelect={() => onApp(rail)}
            />
          ))}
        </div>
      </div>
      {app !== null && (
        <input
          className="send-field__control"
          aria-label={hint}
          placeholder={hint}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={256}
          value={name}
          readOnly={working}
          aria-invalid={refused !== null || undefined}
          aria-describedby={refused ? `${id}-problem` : undefined}
          onChange={(event) => onName(event.target.value)}
        />
      )}
      {working && (
        <div
          className="stealth-send__progress"
          role="progressbar"
          aria-busy="true"
          aria-labelledby={`${id}-title`}
        />
      )}
      {refused && (
        <p id={`${id}-problem`} className="stealth-send__error" role="alert">
          {refused.words}
        </p>
      )}
      {state.status === "ready" && (
        <dl className="stealth-send__facts">
          {state.market && (
            <div>
              <dt>{COPY.market}</dt>
              <dd>{state.market.rate}</dd>
            </div>
          )}
          <div>
            <dt>{COPY.fee}</dt>
            <dd>
              <Amount amount={state.fee} info={row.info} />
            </dd>
          </div>
          <div>
            <dt>{COPY.staysHere}</dt>
            <dd>
              <Amount amount={state.stays} info={row.info} />
            </dd>
          </div>
          <div>
            <dt>{COPY.youGet}</dt>
            <dd>{state.gets}</dd>
          </div>
          {state.market && (
            <div>
              <dt>{COPY.min}</dt>
              <dd>{state.market.min}</dd>
            </div>
          )}
        </dl>
      )}
      {state.status === "ready" && state.market && (
        <p className="stealth-send__note">{COPY.rateAtSale}</p>
      )}
      {app !== null && (
        <div id={`${id}-warn`} className="stealth-send__warn">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M12 3 2 21h20L12 3Z" />
            <path d="M12 10v5M12 18v.01" />
          </svg>
          <div className="stealth-send__warnings">
            <p>{COPY.buyerSees}</p>
            <p
              className={
                state.status === "ready" && state.linked ? "stealth-send__linked" : undefined
              }
            >
              {COPY.linksPayout}
            </p>
            <p>{COPY.privateAccountTip}</p>
          </div>
        </div>
      )}
      {state.status === "ready" ? (
        <HoldToSend
          disabled={false}
          describedBy={`${id}-warn`}
          label={COPY.holdCashOut}
          confirmLabel={COPY.cashOut}
          onConfirm={onCashOut}
        />
      ) : (
        <button
          type="button"
          className="submit-btn send-cta stealth-send__cta"
          disabled={working || app === null || !name.trim() || (refused !== null && !refused.retry)}
          onClick={onContinue}
        >
          {refused?.retry ? COPY.tryAgain : COPY.continue}
        </button>
      )}
    </section>
  );
}
