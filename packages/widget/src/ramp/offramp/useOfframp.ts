/**
 * useOfframp
 *
 * One Send/payment_app cash-out: estimate -> review -> wallet steps -> order.
 *
 * - Estimate: S4's `preview` over a fresh, selectable offer. It is an
 *   approximation (`maker_estimate`) with a short validity window; once
 *   `expires_at` passes the review cannot be confirmed and must be re-estimated.
 * - Review confirm: the user's own payee goes to S5's provider-private
 *   `setOwnAccount` and nowhere else, then S4 `approve` records acceptance of
 *   every disclosure. Neither contacts the wallet.
 * - Wallet steps: each is its own click. `interact` prepares one unsigned plan,
 *   `takeUnsignedPlan` hands it out once, the wallet signs it, and the public
 *   hash is recorded before anything else. A rejected prompt is recorded as
 *   such; any other wallet failure stays in doubt and is reconciled by status
 *   checks only, never resubmitted.
 * - Order: progress is S5's `orderStatus`, rebuilt from chain and indexer
 *   facts. Withdrawal of unmatched USDC is a separate prepare + wallet approval.
 * - Reload: the sanitized local summary names the open order; S5 rebuilds it
 *   from its protected deposit mapping. Nothing on that path can create a
 *   deposit.
 *
 * Ramp events go through `createRampEmitter` and carry only its opaque
 * reference and bounded leg states.
 */

import { RampAttentionContext } from "../../hooks/useRampAttention.js";
import { useDiagOnce, type DiagReport } from "../../lib/diagnostics.js";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type {
  RampCommandContext,
  RampIntent,
  RampOffer,
  RampPreview,
  RampSnapshot,
} from "@xochi/client";
import type { Hex } from "viem";
import { isUserRejection } from "../../lib/eip712.js";
import {
  createRampEmitter,
  emitSnapshot,
  rampEnded,
  rampRecoveryReasons,
  resumeRampEmitter,
  type RampEmitter,
} from "../../lib/rampLifecycle.js";
import {
  MakerEstimateChanged,
  MakerSetupRequired,
  type MakerEstimate,
  type MakerPhase,
  type MakerOrderAmounts,
  type MakerReason,
  type MakerWalletAction,
  peerPayeeId,
} from "../peer/index.js";
import { railName } from "../availability/model.js";
import {
  listLocalOfframps,
  resumableOfframp,
  upsertLocalOfframp,
  type OfframpActivityItem,
  type OfframpStage,
  type OfframpStatus,
} from "./localOfframps.js";
import { approveFailureReport, canaryCapError, disclosureCodes, maskPayee } from "./model.js";
import { BASE_CHAIN_ID, type OfframpPort, type OfframpRuntime } from "./port.js";

export interface OfframpQuote {
  intent: RampIntent;
  offer: RampOffer;
  preview: RampPreview;
  railName: string;
  /** Masked payee already registered for this rail through explicit setup, if any. */
  registeredPayee?: string;
}

export interface OfframpOrder {
  ref: string;
  rail: string;
  railName: string;
  currency: string;
  /** Base USDC deposit, atomic. */
  amount: string;
  snapshot: RampSnapshot;
  amounts?: MakerOrderAmounts;
  depositTransaction?: string;
  hasSavedDeposit?: boolean;
  escrowObserved?: boolean;
  estimatedPayout?: RampPreview["receive"];
  phase?: MakerPhase;
  reason?: MakerReason;
  stage: OfframpStage;
  /** Set when the last wallet step's outcome is unknown and needs its hash. */
  pendingAction?: MakerWalletAction;
  /** Known next wallet step, when the order has told us. */
  nextAction?: MakerWalletAction;
  /** Rebuilt after a reload: only status, withdrawal and hash reattachment apply. */
  resumed: boolean;
  /** The payee shown on review, masked. Memory only. */
  payeeMask?: string;
  /** Changed terms after a lapsed estimate, waiting for "Confirm new estimate". */
  estimate?: MakerEstimate;
  /** The public USDC approval transaction this session sent. Memory only. */
  approveTransaction?: string;
  /**
   * The user's hold asked for every wallet step: they prompt on their own until
   * the wallet declines one. Memory only; a resumed order never prompts unasked.
   */
  autoWallet?: boolean;
  reviewDeposit?: boolean;
}

export type OfframpView =
  | { kind: "edit" }
  | { kind: "review"; quote: OfframpQuote }
  | { kind: "order"; order: OfframpOrder };

export type OfframpBusy =
  | false
  | "estimating"
  | "confirming"
  | "switching"
  | "wallet"
  | "checking"
  | "withdrawing"
  | "setup";

export const DEPOSIT_NOT_SENT = "Deposit not sent.";
const DECLINED = "Declined in wallet. Nothing sent.";
const PEER_APP_SETUP = "Finish setup in the Peer app";
const SETUP_UNREACHABLE = "Peer unreachable. Nothing registered. Try again.";
/** Peer refused the account: say what to do next, not only that it was refused. */
const ACCOUNT_REJECTED = "Peer did not accept that account. Check it and try again.";
const CONNECT_BLOCKED = "Allow pop-ups for this site, then connect again.";
const CONNECT_UNFINISHED = "Not connected yet. Connect again to finish.";
const UNCONFIRMED = "Unconfirmed. If your wallet sent it, paste the hash. Nothing is resent.";

/**
 * The coded report for each failure notice (lib/diagnostics); a notice not
 * listed (a limit, a prompt) reports nothing. Keyed by the exact copy set below.
 */
const NOTICE_REPORTS: ReadonlyMap<string, DiagReport> = new Map<string, DiagReport>([
  ["No fresh estimate. Check again.", { flow: "cashout", stage: "review", code: "provider_error" }],
  [PEER_APP_SETUP, { flow: "cashout", stage: "rails", code: "setup_required" }],
  [ACCOUNT_REJECTED, { flow: "cashout", stage: "rails", code: "provider_declined" }],
  [SETUP_UNREACHABLE, { flow: "cashout", stage: "rails", code: "network" }],
  [CONNECT_BLOCKED, { flow: "cashout", stage: "rails", code: "setup_required" }],
  [CONNECT_UNFINISHED, { flow: "cashout", stage: "rails", code: "setup_required" }],
  ["Estimate expired", { flow: "cashout", stage: "review", code: "estimate_expired" }],
  [
    "USDC not confirmed. Check balance.",
    { flow: "cashout", stage: "pay", code: "funds_unconfirmed" },
  ],
  ["Peer declined. Nothing sent.", { flow: "cashout", stage: "pay", code: "provider_declined" }],
  ["Wallet still not on Base", { flow: "cashout", stage: "pay", code: "wrong_chain" }],
  ["Wrong wallet. Nothing sent.", { flow: "cashout", stage: "pay", code: "wrong_wallet" }],
  [DECLINED, { flow: "cashout", stage: "pay", code: "wallet_rejected" }],
  [UNCONFIRMED, { flow: "cashout", stage: "pay", code: "in_doubt" }],
  ["Peer error. Check status.", { flow: "cashout", stage: "pay", code: "provider_error" }],
  ["Conflicting hash.", { flow: "cashout", stage: "pay", code: "verification_unavailable" }],
]);

function context(revision: string): RampCommandContext {
  return { expected_revision: revision, idempotency_key: crypto.randomUUID() };
}

function statusOf(snapshot: RampSnapshot, phase: MakerPhase | undefined): OfframpStatus {
  if (snapshot.terminal && snapshot.peer.partial_result) return "mixed";
  if (phase === "delivered") return "delivered";
  if (phase === "returned") return "returned";
  if (snapshot.peer.state === "in_doubt") return "in_doubt";
  return "open";
}

/** A display-only placeholder for an order whose state could not be read. */
function unreadable(ref: string, now: number): RampSnapshot {
  return {
    contract_version: "ramp/1",
    kind: "snapshot",
    operation_id: ref,
    revision: "0",
    direction: "offramp",
    leg_order: ["peer"],
    peer: { name: "peer", state: "in_doubt", recoverable: true, failure_code: "peer_in_doubt" },
    allowed_actions: ["check_status"],
    updated_at: new Date(now).toISOString(),
    terminal: false,
  };
}

export function useOfframp(
  port: OfframpPort,
  account: string | undefined,
  active: boolean,
  recoveryOnly: boolean,
) {
  const [runtime, setRuntime] = useState<OfframpRuntime | undefined>();
  const [runtimeFailed, setRuntimeFailed] = useState(false);
  const [view, setView] = useState<OfframpView>({ kind: "edit" });
  const [busy, setBusy] = useState<OfframpBusy>(false);
  const [notice, setNotice] = useState<string | undefined>();
  const [setupNotice, setSetupNotice] = useState<string>();
  /** A refused approval, which the order card words and no notice repeats. */
  const [failureReport, setFailureReport] = useState<DiagReport | undefined>();
  const diagnosticNotice = setupNotice ?? notice;
  useDiagOnce(
    failureReport ?? ((diagnosticNotice && NOTICE_REPORTS.get(diagnosticNotice)) || null),
  );
  const registered = useRef(new Map<string, string>());
  /** Lowest expected revision S5's command order still accepts. */
  const nextRevision = useRef(0n);
  /** S4's latest public snapshot for the current, non-resumed order. */
  const s4 = useRef<RampSnapshot | undefined>(undefined);
  const emitter = useRef<RampEmitter | null>(null);
  /** The current order's host reference, kept past terminal for its summary. */
  const rampRef = useRef<string | undefined>(undefined);
  const orderRef = useRef<OfframpOrder | undefined>(undefined);
  orderRef.current = view.kind === "order" ? view.order : undefined;

  // Keep the existing private context only while this panel stays mounted
  // with the same wallet and port. Never reconstruct a plan from Activity.
  const [approvalHidden, setApprovalHidden] = useState(false);
  const session = useRef({ account, port });
  useEffect(
    () => () => {
      rampRef.current = undefined;
      orderRef.current = undefined;
    },
    [],
  );
  useEffect(() => {
    const sameSession = session.current.account === account && session.current.port === port;
    session.current = { account, port };
    const current = orderRef.current;
    if (
      sameSession &&
      runtime &&
      current?.stage === "before_deposit" &&
      !current.autoWallet &&
      (current.pendingAction === "approve_usdc" || current.reviewDeposit) &&
      (busy === false || busy === "checking") &&
      (!active || !resumableOfframp(listLocalOfframps(account)))
    ) {
      // A lost reply has no saved receipt. Forget the live alert on hide,
      // but retain the same in-memory attempt for explicit recovery.
      if (!active && current.pendingAction === "approve_usdc" && !current.approveTransaction) {
        setApprovalHidden(true);
        setNotice(undefined);
      }
      return;
    }
    setApprovalHidden(false);
    abandon();
    setRuntime(undefined);
    setRuntimeFailed(false);
    setView({ kind: "edit" });
    setNotice(undefined);
    setFailureReport(undefined);
    registered.current = new Map();
    s4.current = undefined;
    emitter.current = null;
    rampRef.current = undefined;
    if (!account || !active) return;
    let stale = false;
    port.runtime(account).then(
      (r) => !stale && setRuntime(r),
      () => !stale && setRuntimeFailed(true),
    );
    return () => {
      stale = true;
    };
    // Re-evaluate only on panel or wallet transitions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [port, account, active && account !== undefined]);

  const save = useCallback(
    (order: OfframpOrder) => {
      const item: OfframpActivityItem = {
        id: order.ref,
        type: "offramp",
        timestamp: port.now(),
        stage: order.stage,
        status: statusOf(order.snapshot, order.phase),
        ...(order.phase ? { phase: order.phase } : {}),
        // Only a split has totals: the row's parser needs them to add up to the order.
        ...(order.snapshot.peer.partial_result && order.amounts
          ? {
              totals: { filled: order.amounts.filled, returned: order.amounts.withdrawn },
            }
          : {}),
        ...(order.pendingAction ? { pendingAction: order.pendingAction } : {}),
        ...(rampRef.current ? { rampRef: rampRef.current } : {}),
        data: { rail: order.rail, currency: order.currency, amount: order.amount },
      };
      return upsertLocalOfframp(account, item);
    },
    [account, port],
  );

  const observe = useContext(RampAttentionContext);
  // A live-only mark belongs to the displayed order, even when a pending
  // wallet action prevents the host from treating that order as abandoned.
  const displayed = active && !approvalHidden && view.kind === "order" ? view.order : undefined;
  useEffect(() => {
    if (!displayed) return;
    const { ref, snapshot } = displayed;
    const reasons = rampEnded(snapshot) ? [] : rampRecoveryReasons(snapshot);
    observe("offramp", ref, reasons, "display");
    if (reasons.length) return () => observe("offramp", ref, [], "forget");
  }, [displayed, observe]);

  const emit = useCallback((snapshot: RampSnapshot) => {
    emitSnapshot(emitter.current, snapshot);
    if (rampEnded(snapshot)) emitter.current = null;
  }, []);
  /**
   * The user left an operation that never reached its deposit step (New
   * cash-out, a wallet change): nothing moved, so tell the host it ended rather
   * than leave its progress notice up.
   */
  const abandon = useCallback(() => {
    const e = emitter.current;
    const current = orderRef.current;
    if (!e || !current || current.stage !== "before_deposit" || current.pendingAction) return;
    e.abandoned();
    emitter.current = null;
  }, []);

  const showOrder = useCallback(
    (order: OfframpOrder) => {
      // A resumed unverified creation has no new order facts. Even an RPC
      // failure must not overwrite Activity updated by another tab.
      if (
        !(
          order.resumed &&
          order.pendingAction === "create_deposit" &&
          order.snapshot.peer.state === "in_doubt"
        )
      )
        save(order);
      emit(order.snapshot);
      setView({ kind: "order", order });
    },
    [save, emit],
  );

  const bump = (revision: string) => {
    const next = BigInt(revision) + 1n;
    if (next > nextRevision.current) nextRevision.current = next;
  };

  /** Re-read the order from chain and indexer facts. Never prepares or sends anything. */
  const readOrder = useCallback(
    async (order: OfframpOrder, signal?: AbortSignal): Promise<OfframpOrder> => {
      if (!runtime) return order;
      try {
        const status = await runtime.provider.orderStatus(order.ref, signal);
        const settled = status.snapshot.peer.state !== "in_doubt";
        const approved =
          order.pendingAction === "approve_usdc" &&
          status.snapshot.peer.state === "action_required";
        // Keep the command client in sync when a later provider read settles
        // an earlier in-doubt result. This command can only read status.
        const previous = s4.current;
        if (
          approved &&
          previous?.operation_id === order.ref &&
          previous.peer.state === "in_doubt"
        ) {
          const checked = await runtime.client.recover(
            order.ref,
            "peer",
            "check_status",
            context(previous.revision),
          );
          if (previous !== s4.current) throw new Error("unconfirmed");
          bump(previous.revision);
          s4.current = checked;
          if (checked.peer.state !== "action_required") throw new Error("unconfirmed");
        }
        const { estimate: _previous, ...rest } = order;
        return {
          ...rest,
          ...(status.estimate ? { estimate: status.estimate } : {}),
          snapshot: status.snapshot,
          amounts: status.amounts,
          depositTransaction: status.depositTransaction,
          hasSavedDeposit: status.hasSavedDeposit,
          escrowObserved: status.escrowObserved,
          phase: status.phase ?? order.phase,
          reason: status.reason,
          ...(status.phase ? { stage: "deposit" as const } : {}),
          pendingAction: settled ? undefined : order.pendingAction,
          ...(approved
            ? {
                nextAction: "create_deposit" as const,
                reviewDeposit: status.reviewDeposit || !order.autoWallet,
              }
            : {}),
          ...(!settled || status.reviewDeposit ? { autoWallet: false } : {}),
        };
      } catch {
        return {
          ...order,
          escrowObserved: undefined,
          autoWallet: false,
          snapshot: unreadable(order.ref, port.now()),
        };
      }
    },
    [runtime, port],
  );

  // Resume the newest open order once the wallet's runtime is ready.
  useEffect(() => {
    if (!runtime || !account) return;
    const row = resumableOfframp(listLocalOfframps(account));
    if (!row) return;
    let stale = false;
    const base: OfframpOrder = {
      ref: row.id,
      rail: row.data.rail,
      railName: railName({ rail: { id: row.data.rail, label: row.data.rail } }),
      currency: row.data.currency,
      amount: row.data.amount,
      snapshot: unreadable(row.id, port.now()),
      ...(row.phase ? { phase: row.phase } : {}),
      stage: row.stage,
      ...(row.pendingAction ? { pendingAction: row.pendingAction } : {}),
      resumed: true,
    };
    void (async () => {
      if (row.stage === "before_deposit") {
        // No deposit step was handed to the wallet, so nothing is in escrow and
        // nothing can be resumed: the estimate and its approval died with the page.
        upsertLocalOfframp(account, { ...row, status: "not_started" });
        return;
      }
      setBusy("checking");
      const order = await readOrder(base);
      if (stale) return;
      // Continue the stored lifecycle; never a second ramp:started.
      rampRef.current = row.rampRef;
      emitter.current = resumeRampEmitter(row.rampRef, undefined, "offramp");
      setBusy(false);
      showOrder(order);
    })();
    return () => {
      stale = true;
    };
  }, [runtime, account, port, readOrder, showOrder]);

  // Follow an open deposit without user action; each read is a plain status read.
  const order = view.kind === "order" ? view.order : undefined;
  useEffect(() => {
    if (!order || !port.pollMs || busy || order.snapshot.terminal || order.stage !== "deposit")
      return;
    if (order.pendingAction && order.snapshot.peer.state === "in_doubt") return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void readOrder(order, controller.signal).then(
        (next) =>
          !controller.signal.aborted && orderRef.current?.ref === next.ref && showOrder(next),
      );
    }, port.pollMs);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [order, busy, port, readOrder, showOrder]);

  const estimate = useCallback(
    async (offer: RampOffer, intent: RampIntent, isCurrent: () => boolean = () => true) => {
      if (recoveryOnly || !runtime || busy) return;
      const capped = canaryCapError(intent.exact.money.atomic, port.canaryCap());
      if (capped) {
        setNotice(capped);
        return;
      }
      setBusy("estimating");
      setNotice(undefined);
      try {
        const preview = await runtime.client.preview(
          intent,
          offer.offer_id,
          offer.capability_revision,
        );
        if (!isCurrent()) return;
        const mask = registered.current.get(offer.rail.id);
        setView({
          kind: "review",
          quote: {
            intent,
            offer,
            preview,
            railName: railName(offer),
            ...(mask ? { registeredPayee: mask } : {}),
          },
        });
      } catch {
        if (isCurrent()) setNotice("No fresh estimate. Check again.");
      } finally {
        setBusy(false);
      }
    },
    [recoveryOnly, runtime, busy, port],
  );

  /**
   * Explicit own-account setup for a rail Peer marks as needing it. `refused`:
   * Peer wants setup in its app first; `failed`: the registration did not land
   * (a refusal or an unreachable Peer, worded apart).
   */
  const setupAccount = useCallback(
    async (rail: string, payee: string): Promise<"registered" | "refused" | "failed"> => {
      if (recoveryOnly || !runtime || busy) return "failed";
      setBusy("setup");
      setNotice(undefined);
      setSetupNotice(undefined);
      try {
        await runtime.provider.setupOwnAccount(rail, payee.trim(), "own_account");
        registered.current.set(rail, maskPayee(peerPayeeId(rail, payee)));
        return "registered";
      } catch (error) {
        if (error instanceof MakerSetupRequired) {
          setSetupNotice(PEER_APP_SETUP);
          return "refused";
        }
        const unreachable = error instanceof Error && error.message === "provider_timeout";
        console.warn(
          "[xochi-widget] Peer account registration failed",
          rail,
          error instanceof Error ? error.message : "unknown",
        );
        setSetupNotice(unreachable ? SETUP_UNREACHABLE : ACCOUNT_REJECTED);
        return "failed";
      } finally {
        setBusy(false);
      }
    },
    [recoveryOnly, runtime, busy],
  );
  /** The user replaces the account registered for `rail`: nothing may use the old one. */
  const forgetRegistration = useCallback(
    (rail: string) => {
      runtime?.provider.forgetRegistration(rail);
      registered.current.delete(rail);
    },
    [runtime],
  );
  /** What is left after registration for a rail Peer still gates (see the provider). */
  const sellerSetup = useCallback((rail: string) => runtime?.provider.sellerSetup(rail), [runtime]);
  /**
   * Opens Peer's connect page from the user's click. Resolves true once Peer
   * reports the account connected; false (with a notice) otherwise.
   */
  const connectSeller = useCallback(
    (rail: string): Promise<boolean> => {
      if (recoveryOnly || !runtime || busy) return Promise.resolve(false);
      setSetupNotice(undefined);
      // Opened synchronously, inside the click: nothing is awaited before it.
      // Not `busy`: the user may come back without closing Peer's page, and the
      // recheck on return (and the estimate after it) must not wait on it.
      return runtime.provider.connectSeller(rail).then(
        () => true,
        (error: unknown) => {
          const code =
            error && typeof error === "object" && "code" in error && typeof error.code === "string"
              ? error.code
              : error instanceof Error
                ? error.message
                : "unknown";
          console.warn("[xochi-widget] Peer seller connect did not finish", rail, code);
          setSetupNotice(code === "popup_blocked" ? CONNECT_BLOCKED : CONNECT_UNFINISHED);
          return false;
        },
      );
    },
    [recoveryOnly, runtime, busy],
  );

  const edit = useCallback(() => {
    // An estimate still being read is discarded when it lands (`isCurrent`).
    if (busy && busy !== "estimating") return;
    setNotice(undefined);
    setFailureReport(undefined);
    setView({ kind: "edit" });
  }, [busy]);

  /** Review confirmed: own payee into the provider-private store, then S4 approve. */
  const confirm = useCallback(
    async (payee: string | undefined) => {
      if (recoveryOnly || !runtime || busy || view.kind !== "review") return;
      const { quote } = view;
      const capped = canaryCapError(quote.preview.pay.atomic, port.canaryCap());
      if (capped) {
        setNotice(capped);
        return;
      }
      if (Date.parse(quote.preview.expires_at) <= port.now()) {
        setNotice("Estimate expired");
        return;
      }
      setBusy("confirming");
      setNotice(undefined);
      setFailureReport(undefined);
      const id = quote.preview.operation_id;
      try {
        if (!quote.registeredPayee) {
          if (!payee) return;
          await runtime.provider.setOwnAccount(id, payee.trim(), "own_account");
        }
        emitter.current = createRampEmitter("offramp");
        rampRef.current = emitter.current.rampRef;
        let snapshot = await runtime.client.approve(
          id,
          quote.preview.quote_id,
          disclosureCodes(quote.preview),
          context("0"),
        );
        bump("0");
        s4.current = snapshot;
        const next: OfframpOrder = {
          ref: id,
          rail: quote.offer.rail.id,
          railName: quote.railName,
          currency: quote.intent.fiat.currency,
          amount: quote.preview.pay.atomic,
          estimatedPayout: quote.preview.receive,
          snapshot,
          stage: "before_deposit",
          resumed: false,
          autoWallet: true,
          payeeMask:
            quote.registeredPayee ??
            (payee ? maskPayee(peerPayeeId(quote.offer.rail.id, payee)) : undefined),
        };
        if (snapshot.peer.state === "failed") {
          // The order card states the cause; the provider's reason (a plain
          // read, no network before a deposit) tells setup from other refusals.
          const reason = await runtime.provider.orderStatus(id).then(
            (status) => status.reason,
            () => undefined,
          );
          setFailureReport(approveFailureReport(snapshot.peer.failure_code, reason));
          showOrder({ ...next, ...(reason ? { reason } : {}) });
          return;
        }
        showOrder(next);
        // Prepares the first unsigned wallet step; contacts no wallet.
        snapshot = await runtime.client.interact(id, {}, context(snapshot.revision));
        bump(s4.current.revision);
        s4.current = snapshot;
        showOrder({ ...next, snapshot });
      } catch {
        setNotice("Peer declined. Nothing sent.");
      } finally {
        setBusy(false);
      }
    },
    [recoveryOnly, runtime, busy, view, port, showOrder],
  );

  const switchNetwork = useCallback(async () => {
    if (busy) return;
    setBusy("switching");
    try {
      await port.wallet.switchToBase();
      setNotice(undefined);
    } catch {
      setNotice("Wallet still not on Base");
    } finally {
      setBusy(false);
    }
  }, [busy, port]);

  /** One explicit wallet approval: the plan already prepared for this order. */
  /** One wallet step at a time, whoever asks (the hold's chain, a click, Confirm new estimate). */
  const stepping = useRef(false);
  const unreleased = useRef<string | undefined>(undefined);
  const walletStep = useCallback(async () => {
    const current = orderRef.current;
    if (!runtime || busy || !current || !account || stepping.current) return;
    stepping.current = true;
    try {
      await walletStepOnce(current);
    } finally {
      stepping.current = false;
    }
  }, [recoveryOnly, runtime, busy, account, port, save, showOrder, readOrder]);
  async function walletStepOnce(current: OfframpOrder) {
    if (!runtime || !account) return;
    if (recoveryOnly && current.nextAction !== "withdraw_unmatched") return;
    if (port.wallet.chainId() !== BASE_CHAIN_ID) {
      setNotice("Switch to Base");
      return;
    }
    setBusy("wallet");
    setNotice(undefined);
    const { provider, client } = runtime;
    let order = current;
    const hostRef = rampRef.current;
    const release = async () => {
      await provider.recordWalletRejection(current.ref);
      unreleased.current = undefined;
    };
    try {
      if (unreleased.current === current.ref) {
        await release();
        if (rampRef.current !== hostRef) return;
      }
      let plan;
      try {
        plan = await provider.takeUnsignedPlan(order.ref);
      } catch (error) {
        if (error instanceof MakerEstimateChanged) throw error;
        // No prepared plan (for example after a decline): prepare the next one first.
        if (order.resumed || !s4.current) throw new Error("no_plan");
        const prepared = await client.interact(order.ref, {}, context(s4.current.revision));
        if (rampRef.current !== hostRef || !s4.current) return;
        bump(s4.current.revision);
        s4.current = prepared;
        order = { ...order, snapshot: prepared };
        if (prepared.peer.state !== "action_required") {
          showOrder(order);
          return;
        }
        plan = await provider.takeUnsignedPlan(order.ref);
      }
      if (recoveryOnly && plan.action !== "withdraw_unmatched") throw new Error("no_plan");
      if (rampRef.current !== hostRef || port.wallet.chainId() !== BASE_CHAIN_ID) {
        await provider.recordWalletRejection(order.ref);
        if (rampRef.current === hostRef) setNotice("Switch to Base");
        return;
      }
      if (
        current.reviewDeposit &&
        current.nextAction === "create_deposit" &&
        plan.action !== "create_deposit"
      ) {
        await provider.recordWalletRejection(order.ref);
        setNotice("USDC not confirmed. Check balance.");
        return;
      }
      if (plan.account.toLowerCase() !== account.toLowerCase()) {
        await provider.recordWalletRejection(order.ref);
        setNotice("Wrong wallet. Nothing sent.");
        return;
      }
      order = {
        ...order,
        pendingAction: plan.action,
        stage: plan.action === "create_deposit" ? "deposit" : order.stage,
      };
      if (plan.action === "create_deposit") {
        // Finish private preparation first. No await between the receipt and wallet handoff.
        const persisted = await runtime.persist?.(order.ref).catch(() => false);
        const receipt =
          persisted !== false &&
          hostRef &&
          rampRef.current === hostRef &&
          save(order) &&
          listLocalOfframps(account).find((row) => row.id === order.ref);
        if (
          !receipt ||
          port.wallet.chainId() !== BASE_CHAIN_ID ||
          receipt.rampRef !== hostRef ||
          receipt.pendingAction !== plan.action ||
          receipt.data.amount !== order.amount ||
          receipt.data.currency !== order.currency ||
          receipt.data.rail !== order.rail ||
          receipt.status !== "open"
        ) {
          unreleased.current = order.ref;
          // A conflicting receipt may belong to another view. Do not write over it.
          if (rampRef.current === hostRef)
            setView({ kind: "order", order: { ...current, autoWallet: false } });
          await release();
          if (rampRef.current === hostRef) setNotice(DEPOSIT_NOT_SENT);
          return;
        }
      } else {
        save(order);
        if (order.stage === "deposit") await runtime.persist?.(order.ref);
      }
      let hash: Hex;
      try {
        hash = await port.wallet.send(plan);
      } catch (error) {
        if (rampRef.current !== hostRef) return;
        if (isUserRejection(error)) {
          await provider.recordWalletRejection(order.ref);
          setNotice(DECLINED);
          showOrder({
            ...order,
            pendingAction: undefined,
            stage: current.stage,
            nextAction: plan.action,
            autoWallet: false,
          });
        } else {
          setNotice(UNCONFIRMED);
          showOrder({ ...order, autoWallet: false, snapshot: unreadable(order.ref, port.now()) });
        }
        return;
      }
      await provider.recordSubmission(order.ref, plan.action, hash);
      if (rampRef.current !== hostRef) return;
      if (plan.action === "approve_usdc") order = { ...order, approveTransaction: hash };
      else if (plan.action === "create_deposit") order = { ...order, depositTransaction: hash };
      // The receipt shows while Base confirms (a view update; nothing new to emit).
      setView({ kind: "order", order });
      try {
        await port.wallet.wait(hash);
      } catch {
        order = { ...order, autoWallet: false };
        // A missing receipt keeps the order in doubt; status checks settle it.
      }
      if (rampRef.current !== hostRef) return;
      if (plan.action !== "withdraw_unmatched" && !order.resumed && s4.current) {
        const checked = await client.recover(
          order.ref,
          "peer",
          "check_status",
          context(s4.current.revision),
        );
        if (rampRef.current !== hostRef || !s4.current) return;
        if (checked.peer.state === "in_doubt") order = { ...order, autoWallet: false };
        bump(s4.current.revision);
        s4.current = checked;
      }
      order = await readOrder(order);
      if (rampRef.current !== hostRef) return;
      order = {
        ...order,
        nextAction:
          plan.action === "approve_usdc" && order.snapshot.peer.state === "action_required"
            ? "create_deposit"
            : undefined,
        // The hold covered approval and deposit; anything later is asked for.
        ...(plan.action === "approve_usdc" ? {} : { autoWallet: false }),
      };
      showOrder(order);
    } catch (error) {
      if (rampRef.current !== hostRef) return;
      if (unreleased.current === current.ref) {
        if (rampRef.current === hostRef) setNotice("Peer error. Check status.");
        return;
      }
      // Changed terms are not an error: the order shows them for one confirmation.
      if (!(error instanceof MakerEstimateChanged)) setNotice("Peer error. Check status.");
      const next = await readOrder({ ...order, autoWallet: false });
      if (rampRef.current === hostRef) showOrder(next);
    } finally {
      setBusy(false);
    }
  }

  const [pendingStep, setPendingStep] = useState(false);
  /**
   * "Confirm new estimate": the shown figures replace the approved ones, then
   * the same click goes on to the wallet step they were holding.
   */
  const confirmNewEstimate = useCallback(async () => {
    const current = orderRef.current;
    if (!runtime || busy || !current?.estimate) return;
    setBusy("wallet");
    setNotice(undefined);
    try {
      await runtime.provider.acceptEstimate(current.ref, current.estimate.capability_revision);
    } catch {
      setNotice("Peer error. Check status.");
      showOrder(await readOrder(current));
      setBusy(false);
      return;
    }
    const { estimate, ...accepted } = current;
    const next: OfframpOrder = { ...accepted, estimatedPayout: estimate.receive };
    orderRef.current = next;
    setView({ kind: "order", order: next });
    setBusy(false);
    setPendingStep(true);
  }, [runtime, busy, readOrder, showOrder]);
  // The wallet step runs once the accepted order is the current one and nothing is busy.
  useEffect(() => {
    if (!pendingStep || busy) return;
    setPendingStep(false);
    void walletStep();
  }, [pendingStep, busy, walletStep]);

  const check = useCallback(async () => {
    const current = orderRef.current;
    if (!runtime || busy || !current) return;
    setBusy("checking");
    try {
      setNotice(undefined);
      const next = await readOrder({ ...current, autoWallet: false });
      if (orderRef.current?.ref === current.ref) showOrder(next);
    } finally {
      setBusy(false);
    }
  }, [runtime, busy, readOrder, showOrder]);

  /** Reattach the public hash of a wallet step whose outcome the page lost. */
  const attachHash = useCallback(
    async (hash: string) => {
      const current = orderRef.current;
      if (!runtime || busy || !current?.pendingAction || current.snapshot.peer.state !== "in_doubt")
        return;
      if (!/^0x[0-9a-fA-F]{64}$/.test(hash.trim())) {
        setNotice("Paste the full 0x hash");
        return;
      }
      setBusy("checking");
      setNotice(undefined);
      try {
        await runtime.provider.recordSubmission(
          current.ref,
          current.pendingAction,
          hash.trim(),
          "attachment",
        );
        const next = await readOrder({
          ...current,
          autoWallet: false,
          ...(current.pendingAction === "approve_usdc" ? { approveTransaction: hash.trim() } : {}),
        });
        if (orderRef.current?.ref === current.ref) showOrder(next);
      } catch (error) {
        if (orderRef.current?.ref === current.ref)
          setNotice(
            error instanceof Error && error.message === "session_conflict"
              ? "Conflicting hash."
              : "Can’t verify this hash.",
          );
      } finally {
        setBusy(false);
      }
    },
    [runtime, busy, readOrder, showOrder],
  );

  /** Prepare the withdrawal plan only; the wallet approval is the next, separate click. */
  const prepareWithdrawal = useCallback(
    async (amount: string) => {
      const current = orderRef.current;
      if (!runtime || busy || !current) return;
      setBusy("withdrawing");
      setNotice(undefined);
      try {
        const expected = nextRevision.current.toString();
        const snapshot = await runtime.provider.prepareWithdrawal(
          current.ref,
          amount,
          context(expected),
        );
        bump(expected);
        if (snapshot.peer.state === "action_required") {
          showOrder({ ...current, snapshot, nextAction: "withdraw_unmatched" });
          return;
        }
        const read = await readOrder(current);
        setNotice(
          read.reason === "active_intent_blocks_withdrawal"
            ? "Buyer mid-payment. Enter the unmatched part."
            : "Up to the unmatched USDC",
        );
        showOrder(read);
      } catch {
        setNotice("Peer error. Check status.");
      } finally {
        setBusy(false);
      }
    },
    [runtime, busy, readOrder, showOrder],
  );

  /** Leave a finished order (or one never deposited) for a new cash-out. */
  const startOver = useCallback(() => {
    if (busy) return;
    abandon();
    setNotice(undefined);
    s4.current = undefined;
    setView({ kind: "edit" });
  }, [busy, abandon]);

  return {
    runtime,
    runtimeFailed,
    approvalHidden,
    resumeApproval: () => setApprovalHidden(false),
    view,
    busy,
    notice,
    setupNotice,
    clearSetupNotice: () => setSetupNotice(undefined),
    estimate,
    setupAccount,
    sellerSetup,
    connectSeller,
    forgetRegistration,
    edit,
    confirm,
    switchNetwork,
    walletStep,
    confirmNewEstimate,
    check,
    attachHash,
    prepareWithdrawal,
    startOver,
  };
}
