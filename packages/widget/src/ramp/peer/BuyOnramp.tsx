import { truncateAddress } from "../../utils/format.js";
import { useEffect, useId, useRef, useState } from "react";
import type {
  RampIntent,
  RampOffer,
  RampOperationStore,
  RampPreview,
  RampSnapshot,
} from "@xochi/client";
import { formatUnits } from "viem";
import type { PublicClient, WalletClient } from "viem";
import { createRampEmitter, emitSnapshot } from "../../lib/rampLifecycle.js";
import { RampTerms, RAMP_PRIVACY_SUMMARY } from "../availability/RampDisclosure.js";
import { HoldButton } from "../../components/HoldButton.js";
import { userPresent } from "../../lib/userPresence.js";
import { InfoPopover } from "../../components/InfoPopover.js";
import { StepProgress } from "../../components/StepProgress.js";
import { AddressValue } from "../../components/AddressValue.js";
import { isPeerEmbedded, isPeerMobileWeb } from "./environment.js";
import { peerBuyHandoffUrl } from "./buyHandoff.js";
import { formatRampTime, railName } from "../availability/model.js";
import type { PeerCheckoutStage, PeerOnrampRuntime, PeerSetupCode } from "./onramp.js";
import { BUY_STEPS, BuyFlowLine, OnrampSteps } from "./OnrampSteps.js";
import { diagCode, useDiagOnce } from "../../lib/diagnostics.js";
import { WALLET_DECLINED } from "../../lib/signFailure.js";
import { TxReceipt } from "./TxReceipt.js";
import { OnrampRoute } from "../route/OnrampRoute.js";
import { browserRampStore, usePeerOnrampRuntime, useRampClient } from "./runtime.js";
import { persistRampOperation } from "../recovery/deferredStore.js";
import { rampRate } from "../quoteFigures.js";
import { peerPayable } from "./paymentGuide.js";
import {
  abandonRampSummary,
  getRampSummary,
  markRampOperationLive,
  summaryFromSnapshot,
  upsertRampSummary,
  type RampOperationSummary,
} from "../recovery/summaries.js";

/** Fee codes Peer's preview carries, in words. */
const FEE_LABELS: Readonly<Record<string, string>> = {
  peer_fee: "Peer fee",
  maker_fee: "Seller fee",
};

export const setupCopy: Record<PeerSetupCode, string> = {
  peer_desktop_extension_or_app: "Buy on desktop",
  peer_extension_install: "Peer extension not found. Install or enable it.",
  peer_extension_unavailable: "Peer extension did not respond",
  peer_extension_connection: "Extension not connected",
  peer_extension_update: "Update the Peer extension",
  peer_identity_enrollment: "Verify your account in Peer",
  peer_contract_wallet: "Peer doesn't support smart wallets",
};
export interface BuyOnrampProps {
  intent: RampIntent;
  offer: RampOffer;
  wallet?: WalletClient;
  publicClient?: PublicClient;
  /** Trusted runtime injection for deterministic tests; never an embed parameter. */
  runtime?: PeerOnrampRuntime;
  /** S4 store injection for deterministic tests; defaults to browser-local storage. */
  store?: RampOperationStore;
  /** Currently connected wallet; the operation stays bound to the one that approved it. */
  connected?: string;
  onSubmit?: () => void;
  onReset?: () => void;
  /** The selected offer lapsed: the rails read offers again (a fresh one remounts this view). */
  onStale?: () => void;
  makeEmitter?: typeof createRampEmitter;
}
/** Flow steps, shown above consent. */
const STEPS = "Approve, pay in your app, capture, confirm.";
const short = (address: string) => truncateAddress(address);
/** Mobile web has no extension; a desktop browser without one needs Chrome or Brave. */
export function setupMessage(code: PeerSetupCode): string {
  return code === "peer_desktop_extension_or_app" && !isPeerMobileWeb()
    ? "Use Chrome or Brave"
    : setupCopy[code];
}
const unit = (value: RampPreview["pay"]) =>
  value.asset.kind === "fiat" ? value.asset.currency : value.asset.symbol;
const money = (value: RampPreview["pay"]) =>
  `${formatUnits(BigInt(value.atomic), value.asset.decimals)} ${unit(value)}`;
/** What a payment app can send for a fiat quote: rounded up to whole cents ("3.10 USD"). */
const payable = (value: RampPreview["pay"]) => {
  const exact = money(value);
  const sendable = value.asset.kind === "fiat" ? peerPayable(exact) : undefined;
  return sendable ? `${sendable.amount} ${sendable.currency}` : exact;
};

export function BuyOnramp({
  intent,
  offer,
  wallet,
  publicClient,
  runtime: supplied,
  store,
  connected,
  onSubmit,
  onReset,
  onStale,
  makeEmitter = createRampEmitter,
}: BuyOnrampProps) {
  const { runtime, pin, bridged } = usePeerOnrampRuntime({ supplied, wallet, publicClient });
  const [ownedStore] = useState(() => store ?? browserRampStore());
  const client = useRampClient(runtime, ownedStore);
  const [preview, setPreview] = useState<RampPreview>();
  const [snapshot, setSnapshot] = useState<RampSnapshot>();
  const [setup, setSetup] = useState<PeerSetupCode>();
  const termsId = useId();
  const acceptsId = useId();
  /** Peer accepted this wallet's payment account during this purchase. */
  const [verified, setVerified] = useState(false);
  const [pending, setPending] = useState<"quote" | "setup" | "checkout">();
  const busy = pending !== undefined;
  const checkoutStarted = pending === "checkout";
  const [note, setNote] = useState("");
  /** Where Confirm is, between the click and the signaled intent. */
  const [stage, setStage] = useState<{ stage?: PeerCheckoutStage; transaction?: string }>({});
  const summary = useRef<RampOperationSummary | undefined>(undefined);
  const unsubmittedFailure =
    snapshot?.peer.state === "failed" && !summary.current?.submitted
      ? snapshot.peer.failure_code
      : undefined;
  useDiagOnce(
    setup !== undefined
      ? { flow: "buy", stage: "rails", code: "setup_required" }
      : note === "Quote expired. Nothing sent."
        ? { flow: "buy", stage: "review", code: "quote_expired" }
        : note.startsWith("Peer quote unavailable")
          ? { flow: "buy", stage: "review", code: "provider_error" }
          : unsubmittedFailure === "approval_rejected"
            ? { flow: "buy", stage: "pay", code: "wallet_rejected" }
            : unsubmittedFailure
              ? { flow: "buy", stage: "pay", code: diagCode(unsubmittedFailure) }
              : null,
  );
  const [clock, setClock] = useState(Date.now());
  const emitter = useRef<ReturnType<typeof createRampEmitter> | undefined>(undefined);
  const generation = useRef(0);
  const quoteRead = useRef<AbortController | undefined>(undefined);
  const selectionExpiry =
    offer.availability.state === "available" ? Date.parse(offer.availability.valid_until) : NaN;
  // The rails renew the offer under this view: same terms, a later expiry, so
  // timers and reads under way must see the latest one.
  const offerUntil = useRef(selectionExpiry);
  offerUntil.current = selectionExpiry;
  const bound = JSON.stringify([intent, offer.offer_id, offer.capability_revision]);
  const submitted = snapshot !== undefined && !["quoted", "failed"].includes(snapshot.peer.state);
  // The host lent its extension: setup reads as on the host's own page.
  const missingInFrame = setup === "peer_extension_install" && isPeerEmbedded() && !bridged;
  // Peer signs an intent only for an enrolled payment account; this checkout cannot resume.
  const enrollment = setup === "peer_identity_enrollment";
  // This checkout cannot resume: hide consent and Confirm until a new purchase.
  const stopped = enrollment || setup === "peer_contract_wallet";
  /**
   * A purchase that never crossed the wallet boundary ended (checkout could
   * not start, a new quote or amount, the view closed): nothing was sent, so
   * tell the host it ended rather than leave its progress notice up.
   */
  function endUnsubmitted(how: "abandoned" | "failed" = "abandoned") {
    const e = emitter.current;
    if (e && summary.current?.submitted === false) {
      // Leaving on purpose is not a Peer failure: no failure report for it.
      if (how === "abandoned") e.abandoned();
      else e.terminal("failed");
    }
    emitter.current = undefined;
  }
  function remember(next: RampOperationSummary) {
    summary.current = next;
    upsertRampSummary(next);
  }
  useEffect(() => {
    generation.current++;
    endUnsubmitted();
    // A superseded review never crossed the wallet boundary; drop it from resume.
    const previous = summary.current;
    if (previous && !previous.submitted) abandonRampSummary(previous.operation_id);
    if (previous) markRampOperationLive(previous.operation_id, false);
    summary.current = undefined;
    setPreview(undefined);
    setSnapshot(undefined);
    setVerified(false);
    setSetup(undefined);
    setNote("");
    setPending(undefined);
    emitter.current = undefined;
    const controller = new AbortController();
    quoteRead.current = controller;
    return () => {
      generation.current++;
      controller.abort();
    };
  }, [bound, client]);
  useEffect(
    () => () => {
      endUnsubmitted();
      runtime?.dispose();
      // The in-memory provider state is gone: a remaining operation becomes resumable.
      if (summary.current) markRampOperationLive(summary.current.operation_id, false);
    },
    [runtime],
  );
  // Follow Confirm through Peer's signature, the wallet and Base: never a silent wait.
  const operationId = preview?.operation_id;
  useEffect(() => {
    if (!runtime || !operationId) return;
    const read = () =>
      setStage({
        stage: runtime.checkoutStage(operationId),
        transaction: runtime.signalTransaction(operationId),
      });
    read();
    return runtime.onCheckout((id) => {
      if (id !== operationId) return;
      read();
      const transaction = runtime.signalTransaction(operationId);
      // The receipt is kept the moment the wallet returns it, before Base confirms.
      if (transaction && summary.current && summary.current.signal_tx !== transaction.toLowerCase())
        remember({ ...summary.current, signal_tx: transaction.toLowerCase() });
    });
  }, [runtime, operationId]);
  useEffect(() => {
    // A checkout that crossed the wallet boundary (even one left in doubt) is
    // never replaced on its own: the in-doubt and resume paths own it.
    if (!preview || submitted || checkoutStarted || stopped || summary.current?.submitted) return;
    const timer = setTimeout(
      () => {
        setClock(Date.now());
        // A lapsed quote is replaced in place; a lapsed offer is the rails'
        // to refresh (a new offer remounts this view with a fresh quote).
        // Only while someone is here: a forgotten tab waits for "Try again".
        if (!userPresent()) setNote("Quote expired. Nothing sent.");
        else if (offerUntil.current > Date.now())
          void run("quote", (isCurrent) => requote(isCurrent, true));
        else if (onStale) onStale();
        else setNote("Quote expired. Nothing sent.");
      },
      Math.max(0, Date.parse(preview.expires_at) - Date.now()) + 1,
    );
    return () => clearTimeout(timer);
  }, [preview, submitted, checkoutStarted, stopped]);
  // The quote is a read: it starts as soon as the view has a client, with no click.
  useEffect(() => {
    if (client) review();
  }, [bound, client]);
  async function run(stage: "quote" | "setup", task: (isCurrent: () => boolean) => Promise<void>) {
    const current = generation.current;
    const isCurrent = () => current === generation.current;
    setPending(stage);
    setNote("");
    try {
      await task(isCurrent);
    } catch (error) {
      if (isCurrent()) {
        console.warn(
          "[xochi-widget] Peer buy step failed",
          stage,
          // A bounded code only, never a library's raw message.
          error instanceof Error && /^[a-z][a-z0-9_]{0,63}$/.test(error.message)
            ? error.message
            : error instanceof Error
              ? error.name
              : "unknown",
        );
        if (
          error instanceof Error &&
          error.message === "quote_expired" &&
          stage === "quote" &&
          !(offerUntil.current > Date.now()) &&
          onStale
        )
          // The offer itself lapsed: the rails read a fresh one, silently.
          onStale();
        else if (error instanceof Error && error.message === "quote_expired")
          setNote("Quote expired. Nothing sent.");
        else if (stage === "quote") setNote("Peer quote unavailable. Try again.");
        else if (enrollment)
          setNote("Peer verification did not finish. Nothing sent. Verify again.");
        else if (summary.current?.submitted)
          // Past the wallet boundary: never "nothing sent", never a new quote.
          setNote("Payment unconfirmed. Don’t pay again.");
        else setNote("Peer checkout could not start. Nothing sent. Try again.");
      }
    } finally {
      if (isCurrent()) setPending(undefined);
    }
  }
  function publish(next: RampSnapshot, unsubmitted = false) {
    setSnapshot(next);
    const row = summary.current ?? getRampSummary(next.operation_id);
    // The buyer cancelled it here: Cancelled in Activity and for the host, never a failure.
    const cancelled = runtime?.cancelled?.(next.operation_id) === true;
    if (row) {
      const updated = summaryFromSnapshot(row, next);
      remember(
        unsubmitted
          ? { ...updated, submitted: false }
          : cancelled
            ? { ...updated, cancelled: true }
            : updated,
      );
    }
    emitSnapshot(emitter.current, next, cancelled);
  }
  const context = () => ({
    expected_revision: snapshot!.revision,
    idempotency_key: crypto.randomUUID(),
  });
  // Fiat per USDC, from the quote's exact atomics (Buy pays fiat for USDC).
  const rate =
    preview !== undefined
      ? rampRate(
          { atomic: preview.pay.atomic, decimals: preview.pay.asset.decimals },
          { atomic: preview.receive.atomic, decimals: preview.receive.asset.decimals },
        )
      : undefined;
  const expired =
    preview !== undefined && Date.parse(preview.expires_at) <= Math.max(clock, Date.now());
  // The quote needs no setup; extension or app readiness is checked at checkout.
  const review = () => void run("quote", requote);
  /** A fresh quote, awaited by whichever step asked for it (its `run` owns `pending`). */
  async function requote(isCurrent: () => boolean, silent = false) {
    if (!client) return;
    setSetup(undefined);
    // A silent requote keeps the shown quote until its replacement lands.
    if (!silent) {
      setPreview(undefined);
      setSnapshot(undefined);
    }
    endUnsubmitted();
    const previous = summary.current;
    if (previous && !previous.submitted) {
      abandonRampSummary(previous.operation_id);
      markRampOperationLive(previous.operation_id, false);
      summary.current = undefined;
    }
    if (!(offerUntil.current > Date.now())) throw new Error("quote_expired");
    const quote = await client.preview(
      intent,
      offer.offer_id,
      offer.capability_revision,
      quoteRead.current?.signal,
    );
    if (!isCurrent()) return;
    const next = await client.get(quote.operation_id);
    if (!isCurrent()) return;
    if (Math.min(offerUntil.current, Date.parse(quote.expires_at)) <= Date.now())
      throw new Error("quote_expired");
    const now = new Date().toISOString();
    markRampOperationLive(quote.operation_id);
    remember({
      operation_id: quote.operation_id,
      direction: "onramp",
      wallet: intent.recipient.toLowerCase(),
      rail: { id: offer.rail.id, label: offer.rail.label },
      pay: quote.pay,
      receive: quote.receive,
      quote_expires_at: quote.expires_at,
      submitted: false,
      state: "quoted",
      terminal: false,
      created_at: now,
      updated_at: now,
    });
    setPreview(quote);
    setSnapshot(next);
    setClock(Date.now());
  }
  // Under way, the progress view says what is bought: the quote steps aside.
  const ended = summary.current?.submitted === true && !!snapshot?.terminal;
  const underWay = checkoutStarted || submitted || ended;
  const routing =
    snapshot?.peer.state === "completed" && snapshot.peer.payout_state !== "held" && !!preview;
  const flow = { rail: offer.rail, receive: preview ? money(preview.receive) : "" };
  return (
    <section className="onramp-review" aria-label="Peer purchase">
      {!runtime || !client ? (
        <p role="status">Connect wallet on Base</p>
      ) : (
        <>
          {!submitted && !summary.current?.submitted && (!preview || expired) && !busy && note && (
            <button
              type="button"
              className="submit-btn send-cta"
              // With rails around, read the offers again too: the chosen one may be gone.
              onClick={() => (onStale ? onStale() : review())}
            >
              Try again
            </button>
          )}
          {preview && (
            <>
              {!underWay && (
                <div className="ramp-quote">
                  <InfoPopover label="Quote details">
                    <p>{RAMP_PRIVACY_SUMMARY.onramp}</p>
                    <dl className="ramp-quote__meta">
                      {/* The connected wallet: behind (i), out of the fold. */}
                      <div>
                        <dt>To wallet</dt>
                        <dd>
                          <AddressValue
                            value={intent.recipient}
                            label="Wallet address"
                            copyLabel="Copy address"
                          />
                        </dd>
                      </div>
                      {payable(preview.pay) !== money(preview.pay) && (
                        <div>
                          {/* What "You pay" rounds up: no app sends six decimals. */}
                          <dt>Exact quote</dt>
                          <dd>{money(preview.pay)}</dd>
                        </div>
                      )}
                      <div>
                        <dt>Fees</dt>
                        <dd>
                          {preview.fees
                            .filter((fee) => BigInt(fee.money.atomic) > 0n)
                            .map(
                              (fee) => `${FEE_LABELS[fee.code] ?? fee.code}: ${money(fee.money)}`,
                            )
                            .join("; ") || "None"}
                        </dd>
                      </div>
                    </dl>
                  </InfoPopover>
                  <dl className="ramp-quote__lead">
                    <div>
                      <dt>You pay</dt>
                      <dd className="ramp-quote__amount">{payable(preview.pay)}</dd>
                    </div>
                    <div>
                      <dt>You get</dt>
                      <dd className="ramp-quote__amount">{money(preview.receive)}</dd>
                    </div>
                    {rate && (
                      <div>
                        <dt>Rate</dt>
                        <dd className="ramp-quote__amount">{rate}</dd>
                      </div>
                    )}
                  </dl>
                  <div className="ramp-quote__meta-row">
                    <dl className="ramp-quote__meta">
                      <div>
                        <dt>Via</dt>
                        <dd>Peer / {railName(offer)}</dd>
                      </div>
                      <div>
                        <dt>Expires</dt>
                        <dd>
                          <time dateTime={preview.expires_at}>
                            {formatRampTime(preview.expires_at)}
                          </time>
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>
              )}
              {!submitted && !stopped && unsubmittedFailure && !busy && (
                <div className="send-review__actions ramp-actions">
                  <button type="button" className="submit-btn send-cta" onClick={review}>
                    Try again
                  </button>
                </div>
              )}
              {!submitted && !ended && !stopped && !unsubmittedFailure && (
                <>
                  {verified && (
                    <p className="send-note" role="status">
                      Verified with Peer. Hold to buy.
                    </p>
                  )}
                  <p className="send-note">{STEPS}</p>
                  <RampTerms
                    direction="onramp"
                    id={termsId}
                    acceptsId={acceptsId}
                    accepts={`Holding accepts the quote and terms. To ${short(intent.recipient)}.`}
                    short={`To ${short(intent.recipient)}`}
                  >
                    <div className="send-review__actions ramp-actions">
                      <HoldButton
                        label="Hold to buy"
                        busy={pending === "setup" || pending === "checkout"}
                        busyLabel="Buying…"
                        disabled={busy || expired || !snapshot}
                        describedBy={`${acceptsId} ${termsId}`}
                        onConfirm={() =>
                          void run("setup", async (isCurrent) => {
                            // Checkout: setup (install, connect, or desktop) is asked for here.
                            setSetup(undefined);
                            setVerified(false);
                            const requirement = await runtime.checkReadiness(offer.rail.id);
                            if (!isCurrent()) return;
                            setSetup(requirement);
                            if (requirement) return;
                            if (Date.parse(preview.expires_at) <= Date.now())
                              throw new Error("quote_expired");
                            setPending("checkout");
                            pin();
                            onSubmit?.();
                            // Persist uncertainty BEFORE the wallet boundary: a reload
                            // mid-approval resumes in doubt and never signals again.
                            const approvedAt = new Date().toISOString();
                            // A retry is a new operation: end the one that never started.
                            endUnsubmitted();
                            emitter.current = makeEmitter("onramp");
                            if (summary.current)
                              remember({
                                ...summary.current,
                                submitted: true,
                                state: "in_doubt",
                                approved_at: approvedAt,
                                ramp_ref: emitter.current.rampRef,
                                updated_at: approvedAt,
                              });
                            // The first write to disk: until here the quote lived in memory only.
                            let next: RampSnapshot;
                            try {
                              await persistRampOperation(ownedStore, preview.operation_id);
                              next = await client.approve(
                                preview.operation_id,
                                preview.quote_id,
                                [
                                  ...preview.disclosures.public_state,
                                  ...preview.disclosures.identity_visible_to,
                                  ...preview.disclosures.liveness_dependencies,
                                ],
                                context(),
                              );
                            } catch (error) {
                              if (!isCurrent()) return;
                              if (!runtime.isUnsubmitted(preview.operation_id)) {
                                // In doubt: it may be on-chain. Hand it to the resume
                                // view (status checks only) instead of a new quote.
                                markRampOperationLive(preview.operation_id, false);
                                throw error;
                              }
                              if (summary.current)
                                remember({ ...summary.current, submitted: false });
                              endUnsubmitted("failed");
                              setNote("Checkout could not start. Nothing sent. Try again.");
                              return;
                            }
                            if (!isCurrent()) return;
                            const checkoutSetup = runtime.setupRequired();
                            const unsubmitted =
                              (next.peer.state === "failed" || next.peer.state === "quoted") &&
                              (runtime.isUnsubmitted(next.operation_id) ||
                                checkoutSetup !== undefined);
                            publish(next, unsubmitted);
                            if (unsubmitted && next.peer.state === "quoted") {
                              setNote("Checkout could not start. Nothing sent. Try again.");
                              // Nothing was sent: end it for the host, as the thrown path does.
                              endUnsubmitted("failed");
                            }
                            setSetup(checkoutSetup);
                          })
                        }
                      />
                    </div>
                  </RampTerms>
                </>
              )}
            </>
          )}
          {pending === "quote" && !preview && <p role="status">Getting Peer quote…</p>}
          {pending === "checkout" && (
            <>
              <BuyFlowLine {...flow} />
              <StepProgress
                name="Buy"
                steps={BUY_STEPS}
                step={0}
                state={
                  stage.stage === "sign" || stage.stage === "send" || stage.stage === "reveal"
                    ? "waiting"
                    : "running"
                }
                label={
                  stage.stage === "sign"
                    ? "Sign in wallet (1 of 3)"
                    : stage.stage === "send"
                      ? "Confirm in wallet (2 of 3)"
                      : stage.stage === "confirm"
                        ? "Confirming on Base"
                        : stage.stage === "reveal"
                          ? "Sign to see who to pay (3 of 3)"
                          : "Preparing with Peer"
                }
              />
            </>
          )}
          {pending === "checkout" && stage.transaction && (
            <TxReceipt hash={stage.transaction} label="Purchase transaction" />
          )}
          {pending === "setup" && !enrollment && <p role="status">Checking Peer extension…</p>}
          {setup && (
            <div className="ramp-setup">
              <p role="status">
                {missingInFrame ? "Peer can't run inside this page." : setupMessage(setup)}
              </p>
              {missingInFrame && !submitted && !summary.current?.submitted && !busy && (
                <a
                  className="send-secondary"
                  href={peerBuyHandoffUrl(intent, offer.rail.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open Buy
                </a>
              )}
              {enrollment && preview && !busy && (
                <button
                  type="button"
                  className="send-secondary"
                  onClick={() =>
                    void run("setup", async (isCurrent) => {
                      // Opens the extension before the first await, inside this click.
                      await runtime.enrollFromGesture(preview.operation_id);
                      if (!isCurrent()) return;
                      setSetup(undefined);
                      // The refused checkout is terminal; the purchase is not: a
                      // fresh quote for the same amount and app, right here.
                      setVerified(true);
                      // Awaited inside this step, so "Getting Peer quote…" shows and
                      // nothing else can start a second quote meanwhile.
                      setPending("quote");
                      try {
                        await requote(isCurrent);
                      } catch (error) {
                        if (!isCurrent()) return;
                        // Verified; only the new quote failed: word it as a quote.
                        console.warn(
                          "[xochi-widget] Peer requote after verification failed",
                          error instanceof Error ? error.name : "unknown",
                        );
                        setVerified(false);
                        setNote(
                          error instanceof Error && error.message === "quote_expired"
                            ? "Quote expired. Nothing sent."
                            : "Peer quote unavailable. Try again.",
                        );
                      }
                    })
                  }
                >
                  Verify in Peer
                </button>
              )}
              {(setup === "peer_extension_install" ||
                setup === "peer_extension_unavailable" ||
                setup === "peer_extension_update" ||
                setup === "peer_extension_connection") && (
                <button
                  type="button"
                  className="send-secondary"
                  disabled={busy}
                  onClick={() =>
                    void run("setup", async (isCurrent) => {
                      if (setup === "peer_extension_connection") {
                        try {
                          await runtime.connectFromGesture();
                        } catch {
                          if (isCurrent()) setSetup("peer_extension_unavailable");
                          return;
                        }
                      }
                      if (!isCurrent()) return;
                      const requirement = await runtime.checkReadiness(offer.rail.id);
                      if (isCurrent()) setSetup(requirement);
                    })
                  }
                >
                  {setup === "peer_extension_connection"
                    ? "Connect Peer extension"
                    : "Check extension again"}
                </button>
              )}
            </div>
          )}
          {snapshot && !routing && (submitted || ended) && (
            <OnrampSteps
              key={snapshot.operation_id}
              runtime={runtime}
              client={client}
              snapshot={snapshot}
              onSnapshot={publish}
              wallet={intent.recipient.toLowerCase()}
              connected={connected}
              submitted={summary.current?.submitted ?? true}
              heldSince={summary.current?.held_since}
              pay={preview ? money(preview.pay) : undefined}
              transaction={summary.current?.signal_tx ?? stage.transaction}
              flow={flow}
              since={summary.current?.approved_at}
            />
          )}
          {routing && (
            <OnrampRoute
              snapshot={snapshot}
              onSnapshot={publish}
              store={ownedStore}
              peer={runtime.provider}
              received={preview.receive}
              wallet={intent.recipient}
              rail={offer.rail}
              onDone={onReset}
            />
          )}
          {snapshot?.peer.state === "failed" && !summary.current?.submitted && !setup && (
            <p role="status">
              {snapshot.peer.failure_code === "session_conflict"
                ? "Check your wallet is on Base. Nothing sent."
                : snapshot.peer.failure_code === "approval_rejected"
                  ? WALLET_DECLINED
                  : snapshot.peer.failure_code === "provider_timeout"
                    ? "Peer didn’t answer. Nothing sent. Try again."
                    : snapshot.peer.failure_code === "provider_declined"
                      ? "Peer couldn't start it. Nothing sent. Try a new quote."
                      : snapshot.peer.failure_code === "quote_changed"
                        ? "Quote changed. Nothing sent. Get a new quote."
                        : "Not started. Nothing sent."}
            </p>
          )}
          {snapshot?.terminal && !routing && onReset && !unsubmittedFailure && (
            <button type="button" className="submit-btn send-cta" onClick={onReset}>
              New purchase
            </button>
          )}
          {note && <p role="status">{note}</p>}
        </>
      )}
    </section>
  );
}
