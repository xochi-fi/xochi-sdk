/**
 * ResumeOnramp
 *
 * Shown by Trade/Buy when a sanitized local summary names a Peer onramp that no
 * live runtime owns: after a reload, or after the purchase view unmounted. It
 * resumes that operation by its widget-minted `operation_id` and never creates
 * another intent or payment action:
 *
 *  - unsubmitted: the reviewed quote is gone, so it says no transfer was
 *    submitted and offers only explicit abandonment;
 *  - bound to another wallet: it names the original wallet; only an unsubmitted
 *    flow may be abandoned from here;
 *  - submitted: it rebinds the provider runtime with read-only lookups, runs one
 *    status reconciliation, and continues in the shared OnrampSteps view.
 *
 * Host events continue under the summary's stored `ramp_ref`, never a second
 * `ramp:started`; a summary without one emits nothing (lib/rampLifecycle).
 */

import { tokenLabel } from "@xochi/client";
import { truncateAddress } from "../../utils/format.js";
import { RampAttentionContext } from "../../hooks/useRampAttention.js";
import { useContext, useEffect, useMemo, useState } from "react";
import type { RampOperationStore, RampSnapshot } from "@xochi/client";
import type { PublicClient, WalletClient } from "viem";
import type { PeerOnrampRuntime } from "../peer/onramp.js";
import { BuyFlowLine, OnrampSteps } from "../peer/OnrampSteps.js";
import { OnrampRoute } from "../route/OnrampRoute.js";
import { browserRampStore, usePeerOnrampRuntime, useRampClient } from "../peer/runtime.js";
import {
  abandonRampSummary,
  dismissRampSummary,
  summaryFromSnapshot,
  upsertRampSummary,
  type RampOperationSummary,
} from "./summaries.js";
import { formatUnits } from "viem";
import { emitSnapshot, resumeRampEmitter } from "../../lib/rampLifecycle.js";
import { useDiagOnce } from "../../lib/diagnostics.js";
import { TxReceipt } from "../peer/TxReceipt.js";

export interface ResumeOnrampProps {
  summary: RampOperationSummary;
  /** Connected wallet; undefined while disconnected. */
  connected?: string;
  wallet?: WalletClient;
  publicClient?: PublicClient;
  /** Trusted runtime injection for deterministic tests; never an embed parameter. */
  runtime?: PeerOnrampRuntime;
  /** S4 store injection for deterministic tests; defaults to browser-local storage. */
  store?: RampOperationStore;
  now?: () => number;
  /** Leave a settled resumed purchase and return to choosing a rail. */
  onDone?: () => void;
  /** Whether this view is on screen, for its dead-end report (lib/diagnostics). Default true. */
  visible?: boolean;
}

const short = (address: string) => truncateAddress(address);
const money = (value: RampOperationSummary["pay"]) =>
  `${formatUnits(BigInt(value.atomic), value.asset.decimals)} ${value.asset.kind === "fiat" ? value.asset.currency : tokenLabel(value.asset.symbol)}`;

export function ResumeOnramp({
  summary,
  connected,
  wallet,
  publicClient,
  runtime: supplied,
  store,
  now = Date.now,
  onDone,
  visible = true,
}: ResumeOnrampProps) {
  const bound = connected?.toLowerCase() === summary.wallet;
  const { runtime } = usePeerOnrampRuntime({
    supplied,
    wallet: bound ? wallet : undefined,
    publicClient,
  });
  const [ownedStore] = useState(() => store ?? browserRampStore());
  const client = useRampClient(bound && summary.submitted ? runtime : undefined, ownedStore);
  const [snapshot, setRawSnapshot] = useState<RampSnapshot>();
  const [failed, setFailed] = useState(false);
  // An action under way in the steps below (a cancel's wallet prompt included).
  const [stepsBusy, setStepsBusy] = useState(false);
  const id = summary.operation_id;
  const observe = useContext(RampAttentionContext);
  // One emitter per operation: the stored reference, deduplicated per fact.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const emitter = useMemo(() => resumeRampEmitter(summary.ramp_ref, undefined, "onramp"), [id]);
  const setSnapshot = (next: RampSnapshot) => {
    setRawSnapshot(next);
    emitSnapshot(emitter, next, runtime?.cancelled?.(id) === true, observe);
  };
  /**
   * Store what a status read found. An intent no longer open on-chain
   * (cancelled or pruned: `quote_expired` after the signal) is over: its final
   * state stays on screen, but it no longer holds a new purchase back.
   */
  const record = (next: RampSnapshot) => {
    const over = next.peer.state === "failed" && next.peer.failure_code === "quote_expired";
    const row = summaryFromSnapshot(summary, next);
    const cancelled = runtime?.cancelled?.(id) === true;
    upsertRampSummary(
      over || cancelled
        ? { ...row, terminal: true, ...(cancelled ? { cancelled: true } : {}) }
        : row,
    );
  };
  const dismiss = (
    <p className="onramp-guide__line">
      <span className="move-card__note">Hides it here only.</span>
      <button
        type="button"
        className="onramp-steps__cancel"
        onClick={() => {
          dismissRampSummary(id);
          onDone?.();
        }}
      >
        Dismiss
      </button>
    </p>
  );

  useEffect(() => {
    if (!client || !runtime) return;
    let live = true;
    void (async () => {
      try {
        await runtime.resume(id, {
          wallet: summary.wallet,
          rail: summary.rail.id,
          pay: summary.pay,
          receive: summary.receive,
          quoteExpiresAt: summary.quote_expires_at,
          approvedAfter: Date.parse(summary.approved_at ?? summary.created_at),
          ...(summary.signal_tx ? { signalTx: summary.signal_tx } : {}),
        });
        // Fresh extension readiness for this rail, as before any capture.
        await runtime.checkReadiness(summary.rail.id);
        let current = await client.get(id);
        if (!current.terminal && current.allowed_actions.includes("check_status"))
          current = await client.recover(id, "peer", "check_status", {
            expected_revision: current.revision,
            idempotency_key: crypto.randomUUID(),
          });
        if (!live) return;
        setSnapshot(current);
        record(current);
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
    // Resume once per operation and runtime; summary updates must not re-run it.
  }, [client, runtime, id]);
  useEffect(() => () => runtime?.dispose(), [runtime]);

  const expired = Date.parse(summary.quote_expires_at) <= now();
  useDiagOnce(
    !visible
      ? null
      : !bound
        ? { kind: "stuck", flow: "buy", stage: "resume", code: "other_wallet" }
        : !summary.submitted
          ? {
              kind: "stuck",
              flow: "buy",
              stage: "resume",
              code: expired ? "quote_expired" : "not_submitted",
            }
          : failed
            ? { flow: "buy", stage: "resume", code: "resume_failed" }
            : null,
  );

  const routing =
    snapshot?.peer.state === "completed" && snapshot.peer.payout_state !== "held" && !!runtime;
  const facts = <BuyFlowLine rail={summary.rail} receive={money(summary.receive)} />;
  const abandon = (
    <button type="button" onClick={() => abandonRampSummary(id)}>
      Discard
    </button>
  );

  if (!bound)
    return (
      <section className="onramp-resume" aria-label="Waiting for another wallet">
        <h3 className="send-review__title">Waiting for another wallet</h3>
        {facts}
        <p role="alert">Reconnect {short(summary.wallet)} to continue</p>
        {summary.submitted ? (
          summary.state === "in_doubt" && <p>Payment unconfirmed. Don’t pay again.</p>
        ) : (
          <>
            <p>Nothing sent</p>
            {abandon}
          </>
        )}
      </section>
    );

  if (!summary.submitted) {
    return (
      <section className="onramp-resume" aria-label="Not submitted">
        <h3 className="send-review__title">{expired ? "Quote expired" : "Not submitted"}</h3>
        {facts}
        <p role="status">Nothing sent</p>
        <button type="button" onClick={() => abandonRampSummary(id)}>
          Dismiss
        </button>
      </section>
    );
  }

  return (
    <section className="onramp-resume" aria-label="Resumed purchase">
      {/* The card below takes over once the USDC is in the wallet. */}
      {!routing && <h3 className="send-review__title">Resume purchase</h3>}
      {!snapshot && facts}
      {!routing && <p>Finish this first</p>}
      {!runtime || !client ? (
        <p role="status">Connect wallet {short(summary.wallet)} on Base</p>
      ) : routing ? null : snapshot ? (
        <OnrampSteps
          key={snapshot.operation_id}
          runtime={runtime}
          client={client}
          snapshot={snapshot}
          onSnapshot={(next) => {
            setSnapshot(next);
            record(next);
          }}
          wallet={summary.wallet}
          connected={connected}
          submitted={summary.submitted}
          heldSince={summary.held_since}
          pay={money(summary.pay)}
          transaction={summary.signal_tx}
          flow={{ rail: summary.rail, receive: money(summary.receive) }}
          since={summary.approved_at}
          resumed
          onBusy={setStepsBusy}
        />
      ) : failed ? (
        <p role="status">Can’t load. Check in Peer. Don’t pay again.</p>
      ) : (
        <p role="status">Resuming…</p>
      )}
      {!(runtime && client && snapshot) && summary.signal_tx && (
        <TxReceipt hash={summary.signal_tx} label="Purchase transaction" />
      )}
      {routing && snapshot && runtime && (
        <OnrampRoute
          snapshot={snapshot}
          onSnapshot={(next) => {
            setSnapshot(next);
            upsertRampSummary(summaryFromSnapshot(summary, next));
          }}
          store={ownedStore}
          peer={runtime.provider}
          received={summary.receive}
          wallet={summary.wallet}
          rail={summary.rail}
          onDone={onDone}
        />
      )}
      {snapshot?.terminal && !routing && onDone && (
        <button type="button" onClick={onDone}>
          New purchase
        </button>
      )}
      {
        // A way out of a purchase this browser cannot settle: status unknown, or
        // not loadable at all. A closed one ends with "Didn't pay. Close" instead.
        // Only this wallet's, and never while a capture, fulfillment or cancel runs.
        runtime &&
          !stepsBusy &&
          runtime.dismissible(id) &&
          (failed || (snapshot && !snapshot.terminal && snapshot.peer.state === "in_doubt")) &&
          dismiss
      }
    </section>
  );
}
