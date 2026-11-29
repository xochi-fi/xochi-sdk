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
import { DEFAULT_WIDGET_ORIGIN, EMBED_PATH, embedUrl } from "@xochi/widget-lib";
import { createRampEmitter, emitSnapshot } from "../../lib/rampLifecycle.js";
import { RampFacts } from "../availability/RampDisclosure.js";
import { formatRampTime, railName } from "../availability/model.js";
import type { PeerOnrampRuntime, PeerSetupCode } from "./onramp.js";
import { OnrampSteps } from "./OnrampSteps.js";
import { OnrampRoute } from "../route/OnrampRoute.js";
import { browserRampStore, usePeerOnrampRuntime, useRampClient } from "./runtime.js";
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
  peer_desktop_extension_or_app: "Use desktop Chrome or Brave with the Peer extension.",
  peer_extension_install: "Install the Peer extension before buying.",
  peer_extension_connection: "Connect the Peer extension to this origin before buying.",
  peer_extension_update:
    "Update the Peer extension to the version required by this payment platform.",
  peer_wallet_linked_session:
    "Peer requires a session linked to this wallet. Complete setup in Peer, then return for a new quote. This widget cannot sign you in to Peer.",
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
const money = (value: RampPreview["pay"]) =>
  `${formatUnits(BigInt(value.atomic), value.asset.decimals)} ${value.asset.kind === "fiat" ? value.asset.currency : value.asset.symbol}`;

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
  const factsId = useId();
  const { runtime, pin } = usePeerOnrampRuntime({ supplied, wallet, publicClient });
  const [ownedStore] = useState(() => store ?? browserRampStore());
  const client = useRampClient(runtime, ownedStore);
  const [preview, setPreview] = useState<RampPreview>();
  const [snapshot, setSnapshot] = useState<RampSnapshot>();
  const [setup, setSetup] = useState<PeerSetupCode>();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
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
        setNote("Quote expired. No transfer was submitted. Review a new quote before approving.");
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
        setNote(
          code
            ? ""
            : "Peer could not validate this operation. Check status after a wallet submission; otherwise review a new quote.",
        );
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
  return (
    <section className="onramp-review" aria-label="Peer purchase review">
      {!runtime || !client ? (
        <p role="status">Connect your wallet on Base to review and approve a Peer purchase.</p>
      ) : (
        <>
          {!submitted && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  // The quote needs no setup; extension or app readiness is checked at checkout.
                  const current = generation.current;
                  if (!(selectionExpiry > Date.now())) throw new Error("quote_expired");
                  const quote = await client.preview(
                    intent,
                    offer.offer_id,
                    offer.capability_revision,
                  );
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
                })
              }
            >
              {preview ? "Review new quote" : "Review exact Peer quote"}
            </button>
          )}
          {preview && (
            <>
              <dl className="send-review__facts">
                <dt>Provider / payment app</dt>
                <dd>Peer / {railName(offer)}</dd>
                <dt>Pay exactly</dt>
                <dd>{money(preview.pay)}</dd>
                <dt>Receive</dt>
                <dd>{money(preview.receive)} on Base</dd>
                <dt>Fees</dt>
                <dd>
                  {preview.fees
                    .map((fee) => `${FEE_LABELS[fee.code] ?? fee.code}: ${money(fee.money)}`)
                    .join("; ") || "None"}
                </dd>
                <dt>Quote expires</dt>
                <dd>
                  <time dateTime={preview.expires_at}>{formatRampTime(preview.expires_at)}</time>
                </dd>
                <dt>Recipient wallet</dt>
                <dd>{intent.recipient}</dd>
                <dt>Required interaction</dt>
                <dd>
                  Approve the Base intent in your wallet, pay from your own payment account, capture
                  Buyer TEE evidence in the Peer extension, then approve fulfillment in your wallet.
                </dd>
              </dl>
              {!submitted && <p className="send-note">Quote only. Nothing is charged yet.</p>}
              <RampFacts direction="onramp" id={factsId} />
              {!submitted && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={accepted}
                      aria-describedby={factsId}
                      disabled={expired || busy}
                      onChange={(event) => setAccepted(event.target.checked)}
                    />
                    I reviewed the exact quote and all disclosures above.
                  </label>
                  <button
                    type="button"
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
                </>
              )}
            </>
          )}
          {/* Checkout setup sits under the checkout button it answers. */}
          {standaloneBuy ? (
            <>
              <p role="status">
                Peer Buy needs the Peer extension in its own tab. Connect your wallet there,
                re-enter the amount, and select a fresh offer.
              </p>
              <a href={standaloneBuy} target="_blank" rel="noopener noreferrer">
                Open Peer Buy in a new tab
              </a>
            </>
          ) : (
            setup && <p role="status">Setup required: {setupCopy[setup]}</p>
          )}
          {setup === "peer_extension_install" && !standaloneBuy && (
            <button type="button" onClick={() => runtime.installFromGesture()}>
              Install Peer extension
            </button>
          )}
          {setup === "peer_extension_connection" && (
            <button
              type="button"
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
            <p role="status">
              Purchase did not start. No transfer was submitted. Review a fresh quote after
              completing any required setup.
            </p>
          )}
          {snapshot?.terminal && onReset && (
            <button type="button" onClick={onReset}>
              Choose a new purchase
            </button>
          )}
          {note && <p role="status">{note}</p>}
        </>
      )}
    </section>
  );
}
