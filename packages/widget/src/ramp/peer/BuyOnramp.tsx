import { useEffect, useRef, useState } from "react";
import type {
  RampIntent,
  RampOffer,
  RampOperationStore,
  RampPreview,
  RampSnapshot,
} from "@xochi/client";
import { formatUnits } from "viem";
import type { PublicClient, WalletClient } from "viem";
import { DEFAULT_WIDGET_ORIGIN, EMBED_PATH, embedUrl } from "@xochi/widget-lib";
import { createRampEmitter, emitSnapshot } from "../../lib/rampLifecycle.js";
import { RampConsent, RAMP_PRIVACY_SUMMARY } from "../availability/RampDisclosure.js";
import { InfoPopover } from "../../components/InfoPopover.js";
import { isPeerMobileWeb } from "./environment.js";
import { formatRampTime, railName } from "../availability/model.js";
import type { PeerOnrampRuntime, PeerSetupCode } from "./onramp.js";
import { OnrampSteps } from "./OnrampSteps.js";
import { useDiagOnce } from "../../lib/diagnostics.js";
import { OnrampRoute } from "../route/OnrampRoute.js";
import { browserRampStore, usePeerOnrampRuntime, useRampClient } from "./runtime.js";
import { persistRampOperation } from "../recovery/deferredStore.js";
import { displayAmount, rampRate } from "../quoteFigures.js";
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
  peer_extension_install: "Extension needed",
  peer_extension_connection: "Extension not connected",
  peer_extension_update: "Update the Peer extension",
  peer_wallet_linked_session: "Sign in to Peer with this wallet",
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
  makeEmitter?: typeof createRampEmitter;
}
/** Flow steps, shown above consent. */
const STEPS = "Approve in wallet. Pay from your own account. Capture in Peer. Confirm in wallet.";
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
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
/** The lead figure: two decimals for display; the exact amount is under (i). */
const rounded = (value: RampPreview["pay"]) =>
  `${displayAmount(value.atomic, value.asset.decimals)} ${unit(value)}`;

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
  makeEmitter = createRampEmitter,
}: BuyOnrampProps) {
  const { runtime, pin } = usePeerOnrampRuntime({ supplied, wallet, publicClient });
  const [ownedStore] = useState(() => store ?? browserRampStore());
  const client = useRampClient(runtime, ownedStore);
  const [preview, setPreview] = useState<RampPreview>();
  const [snapshot, setSnapshot] = useState<RampSnapshot>();
  const [setup, setSetup] = useState<PeerSetupCode>();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  useDiagOnce(
    setup !== undefined
      ? { flow: "buy", stage: "rails", code: "setup_required" }
      : note === "Quote expired. Nothing sent."
        ? { flow: "buy", stage: "review", code: "quote_expired" }
        : note.startsWith("Peer check failed")
          ? { flow: "buy", stage: "review", code: "provider_error" }
          : null,
  );
  const [clock, setClock] = useState(Date.now());
  const emitter = useRef<ReturnType<typeof createRampEmitter> | undefined>(undefined);
  const generation = useRef(0);
  const selectionExpiry =
    offer.availability.state === "available" ? Date.parse(offer.availability.valid_until) : NaN;
  const bound = JSON.stringify([
    intent,
    offer.offer_id,
    offer.capability_revision,
    selectionExpiry,
  ]);
  const submitted = snapshot !== undefined && !["quoted", "failed"].includes(snapshot.peer.state);
  const summary = useRef<RampOperationSummary | undefined>(undefined);
  function remember(next: RampOperationSummary) {
    summary.current = next;
    upsertRampSummary(next);
  }
  useEffect(() => {
    generation.current++;
    // A superseded review never crossed the wallet boundary; drop it from resume.
    const previous = summary.current;
    if (previous && !previous.submitted) abandonRampSummary(previous.operation_id);
    if (previous) markRampOperationLive(previous.operation_id, false);
    summary.current = undefined;
    setPreview(undefined);
    setSnapshot(undefined);
    setAccepted(false);
    setSetup(undefined);
    setNote("");
    setBusy(false);
    emitter.current = undefined;
    return () => {
      generation.current++;
    };
  }, [bound, client]);
  useEffect(
    () => () => {
      runtime?.dispose();
      // The in-memory provider state is gone: a remaining operation becomes resumable.
      if (summary.current) markRampOperationLive(summary.current.operation_id, false);
    },
    [runtime],
  );
  useEffect(() => {
    if (!preview || submitted) return;
    const timer = setTimeout(
      () => {
        setClock(Date.now());
        setAccepted(false);
        setNote("Quote expired. Nothing sent.");
      },
      Math.max(0, Date.parse(preview.expires_at) - Date.now()) + 1,
    );
    return () => clearTimeout(timer);
  }, [preview, submitted]);
  async function run(task: () => Promise<void>) {
    const current = generation.current;
    setBusy(true);
    setNote("");
    try {
      await task();
    } catch {
      if (current === generation.current) {
        const code = runtime?.setupRequired();
        setSetup(code);
        setAccepted(false);
        // A named setup step is the whole story; the generic note would contradict it.
        setNote(code ? "" : "Peer check failed. Check status or get a new quote.");
      }
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  function publish(next: RampSnapshot) {
    setSnapshot(next);
    const row = summary.current ?? getRampSummary(next.operation_id);
    if (row) remember(summaryFromSnapshot(row, next));
    emitSnapshot(emitter.current, next);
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
  const standaloneBuy =
    setup === "peer_extension_install" && window.parent !== window
      ? embedUrl(
          [EMBED_PATH, `${EMBED_PATH}/`].includes(window.location.pathname) &&
            window.location.origin !== "null"
            ? window.location.origin
            : DEFAULT_WIDGET_ORIGIN,
          { initialTab: "trade", initialMode: "onramp", fiatCurrency: "USD" },
        )
      : undefined;
  // The quote needs no setup; extension or app readiness is checked at checkout.
  const review = () =>
    void run(async () => {
      if (!client) return;
      const current = generation.current;
      if (!(selectionExpiry > Date.now())) throw new Error("quote_expired");
      const quote = await client.preview(intent, offer.offer_id, offer.capability_revision);
      if (current !== generation.current) return;
      if (!(selectionExpiry > Date.now())) throw new Error("quote_expired");
      const previous = summary.current;
      if (previous && !previous.submitted) abandonRampSummary(previous.operation_id);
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
      setSnapshot(await client.get(quote.operation_id));
      setAccepted(false);
      setClock(Date.now());
    });
  return (
    <section className="onramp-review" aria-label="Peer purchase">
      {!runtime || !client ? (
        <p role="status">Connect wallet on Base</p>
      ) : (
        <>
          {!submitted && !preview && (
            <button type="button" disabled={busy} onClick={review}>
              Get quote
            </button>
          )}
          {preview && (
            <>
              <div className="ramp-quote">
                <InfoPopover label="Buy disclosures">
                  <p>{RAMP_PRIVACY_SUMMARY.onramp}</p>
                  <dl className="ramp-quote__meta">
                    <div>
                      <dt>Pay exactly</dt>
                      <dd>{money(preview.pay)}</dd>
                    </div>
                    <div>
                      <dt>Fees</dt>
                      <dd>
                        {preview.fees
                          .filter((fee) => BigInt(fee.money.atomic) > 0n)
                          .map((fee) => `${FEE_LABELS[fee.code] ?? fee.code}: ${money(fee.money)}`)
                          .join("; ") || "None"}
                      </dd>
                    </div>
                  </dl>
                </InfoPopover>
                <dl className="ramp-quote__lead">
                  <div>
                    <dt>You pay</dt>
                    <dd className="ramp-quote__amount">{rounded(preview.pay)}</dd>
                  </div>
                  <div>
                    <dt>You get</dt>
                    <dd className="ramp-quote__amount">{rounded(preview.receive)}</dd>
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
                    <div>
                      <dt>To wallet</dt>
                      <dd title={intent.recipient}>
                        <span aria-hidden="true">{short(intent.recipient)}</span>
                        <span className="sr-only">{intent.recipient}</span>
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>
              {!submitted && (
                <>
                  <p className="send-note">{STEPS}</p>
                  <RampConsent
                    direction="onramp"
                    label="I accept the quote and terms"
                    checked={accepted}
                    disabled={expired || busy}
                    onChange={setAccepted}
                  />
                  <p className="send-note">Not charged yet</p>
                  <div className="send-review__actions ramp-actions">
                    <button
                      type="button"
                      className="send-secondary"
                      disabled={busy}
                      onClick={review}
                    >
                      New quote
                    </button>
                    <button
                      type="button"
                      className="submit-btn send-cta"
                      disabled={busy || expired || !accepted || !snapshot}
                      onClick={() =>
                        void run(async () => {
                          // Checkout: setup (install, connect, or desktop) is asked for here.
                          const current = generation.current;
                          const requirement = await runtime.checkReadiness(offer.rail.id);
                          if (current !== generation.current) return;
                          setSetup(requirement);
                          if (requirement) return;
                          pin();
                          onSubmit?.();
                          // Persist uncertainty BEFORE the wallet boundary: a reload
                          // mid-approval resumes in doubt and never signals again.
                          const approvedAt = new Date().toISOString();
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
                          await persistRampOperation(ownedStore, preview.operation_id);
                          const next = await client.approve(
                            preview.operation_id,
                            preview.quote_id,
                            [
                              ...preview.disclosures.public_state,
                              ...preview.disclosures.identity_visible_to,
                              ...preview.disclosures.liveness_dependencies,
                            ],
                            context(),
                          );
                          publish(next);
                          // A setup refusal happens before any wallet prompt.
                          if (
                            next.peer.state === "failed" &&
                            runtime.setupRequired() &&
                            summary.current
                          )
                            remember({ ...summary.current, submitted: false });
                          setSetup(runtime.setupRequired());
                          setAccepted(false);
                        })
                      }
                    >
                      Confirm purchase
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          {/* Checkout setup sits under the checkout button it answers. */}
          {standaloneBuy ? (
            <div className="ramp-setup">
              <p role="status">Buy needs its own tab</p>
              <a href={standaloneBuy} target="_blank" rel="noopener noreferrer">
                Open new tab
              </a>
            </div>
          ) : (
            setup && (
              <div className="ramp-setup">
                <p role="status">{setupMessage(setup)}</p>
                {setup === "peer_extension_install" && (
                  <button
                    type="button"
                    className="send-secondary"
                    onClick={() => runtime.installFromGesture()}
                  >
                    Install Peer extension
                  </button>
                )}
                {setup === "peer_extension_connection" && (
                  <button
                    type="button"
                    className="send-secondary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await runtime.connectFromGesture();
                        setSetup(await runtime.checkReadiness(offer.rail.id));
                      })
                    }
                  >
                    Connect Peer extension
                  </button>
                )}
              </div>
            )
          )}
          {snapshot && (submitted || (summary.current?.submitted && snapshot.terminal)) && (
            <OnrampSteps
              runtime={runtime}
              client={client}
              snapshot={snapshot}
              onSnapshot={publish}
              wallet={intent.recipient.toLowerCase()}
              connected={connected}
              submitted={summary.current?.submitted ?? true}
              heldSince={summary.current?.held_since}
            />
          )}
          {snapshot?.peer.state === "completed" &&
            snapshot.peer.payout_state !== "held" &&
            runtime &&
            preview && (
              <OnrampRoute
                snapshot={snapshot}
                onSnapshot={publish}
                store={ownedStore}
                peer={runtime.provider}
                received={preview.receive}
                wallet={intent.recipient}
              />
            )}
          {snapshot?.peer.state === "failed" && !summary.current?.submitted && (
            <p role="status">Not started. Nothing sent.</p>
          )}
          {snapshot?.terminal && onReset && (
            <button type="button" onClick={onReset}>
              New purchase
            </button>
          )}
          {note && <p role="status">{note}</p>}
        </>
      )}
    </section>
  );
}
