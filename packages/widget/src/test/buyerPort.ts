import type { WidgetSettings } from "../config.js";
import { peerPayeeHash } from "../ramp/peer/payeeHash.js";
import type { RampPreview } from "@xochi/client";
import type { PeerExtensionSdk, PeerMetadataMessage } from "@zkp2p/sdk";
import { buildRampIntent } from "../ramp/availability/model.js";
import { peerConfiguration, fetchPeerCapabilities } from "../ramp/peer/discovery.js";
import { digest } from "../ramp/peer/normalization.js";
import {
  createPeerOnrampProvider,
  type PeerBuyerDriver,
  type PeerBuyerExtension,
  type PeerIdentityCapture,
  type PeerResumeBinding,
} from "../ramp/peer/onramp.js";
import recorded from "../ramp/peer/fixtures/usd-best-by-platform.json";
const NOW = Date.parse("2026-11-16T12:00:00.000Z");
const ACCOUNT = "0x1111111111111111111111111111111111111111";
/** In-memory extension transport. No network, browser windows, or credentials. */
export class MemoryExtension implements PeerExtensionSdk {
  state: "needs_install" | "needs_connection" | "ready" = "ready";
  version = "0.7.6";
  opens = 0;
  callbacks = new Set<(message: PeerMetadataMessage) => void>();
  async requestConnection() {
    this.state = "ready";
    return true;
  }
  async checkConnectionStatus() {
    return "connected" as const;
  }
  async getVersion() {
    return this.version;
  }
  async getState() {
    return this.state;
  }
  isAvailable() {
    return this.state !== "needs_install";
  }
  openInstallPage() {}
  authenticate(_input: Parameters<PeerExtensionSdk["authenticate"]>[0]) {
    this.opens++;
  }
  onMetadataMessage(callback: (message: PeerMetadataMessage) => void) {
    this.callbacks.add(callback);
    return () => {
      this.callbacks.delete(callback);
    };
  }
  deliver(message: PeerMetadataMessage) {
    for (const callback of this.callbacks) callback(message);
  }
}
/** The public transaction the harness's signal reports, as a wallet would. */
export const SIGNAL_TX = `0x${"5a".repeat(32)}`;

export async function buyerHarness(
  now = NOW,
  account: string = ACCOUNT,
  /** How long the selected offer stays valid (Peer's local cap is 30 s). */
  offerTtlMs = 20_000,
  /** The recorded offer to buy through. */
  rail = "wise",
) {
  const clock = { now };
  const extension = new MemoryExtension();
  const config = peerConfiguration();
  const intent = buildRampIntent({
    direction: "onramp",
    amount: "25000000",
    currency: "USD",
    recipient: account,
    settlement: config.settlement,
  });
  const raw = structuredClone(recorded);
  raw.responseObject.quoteExpiresAt = new Date(now + offerTtlMs).toISOString();
  for (const row of raw.responseObject.platformQuotes)
    if (row.bestQuote) row.bestQuote.intent.toAddress = account;
  const reads = { bestByPlatform: async () => raw, quote: async () => raw };
  const result = await fetchPeerCapabilities(intent, { reads, now: () => clock.now });
  const offer = result.offers.find((row) => row.rail.id === rail)!;
  const economics = result.estimates.find((row) => row.offerId === offer.offer_id)!;
  let signals = 0,
    fulfills = 0,
    quotes = 0;
  let payout: Awaited<ReturnType<PeerBuyerDriver["status"]>> = "pending";
  let readStatus: () => ReturnType<PeerBuyerDriver["status"]> = async () => payout;
  let signalError: unknown;
  /** Holds a signal in its `confirm` stage until released (`holdSignal`). */
  let signalGate: Promise<void> | undefined;
  /** Holds the next fulfills until abandoned (`holdFulfill`): nothing is sent. */
  let fulfillGate: Promise<void> | undefined;
  let fulfillStarts = 0;
  /** What the next fulfill throws before anything is sent (`failFulfill`). */
  let fulfillError: unknown;
  // In-memory "chain": what a reload can re-find by read-only lookup.
  // `signedPayee`: Peer reveals the payee only to a wallet-signed read (`revealPayee`).
  const chain = {
    signaled: false,
    fulfilled: false,
    findable: true,
    signedPayee: false,
    cancelled: false,
  };
  let cancels = 0;
  let cancelGate: Promise<void> | undefined;
  let reveals = 0;
  let resumes = 0;
  const lookups: PeerResumeBinding[] = [];
  const privateRecipient = crypto.randomUUID();
  /** The intent's on-chain payee hash, as the live driver reads it (`setPayeeHash`). */
  let payeeHash: string | undefined = peerPayeeHash(privateRecipient);
  const privateMaterial = crypto.randomUUID();
  // An intent hash as Base writes it (Peer support's order link), fixed so
  // recorded screens stay stable.
  const privateHash = `0x${"5e".repeat(32)}`;
  const preview: RampPreview = {
    contract_version: "ramp/1",
    kind: "preview",
    operation_id: crypto.randomUUID(),
    quote_id: crypto.randomUUID(),
    offer_id: offer.offer_id,
    capability_revision: offer.capability_revision,
    request_digest: digest(intent),
    pay: economics.pay,
    receive: economics.receive,
    fees: [...economics.fees],
    expires_at: new Date(now + 20_000).toISOString(),
    leg_order: ["peer"],
    disclosures: offer.disclosures,
  };
  const enrollments: { rail: string; capture: PeerIdentityCapture }[] = [];
  /** The params of each proof fulfilled, in order. */
  const proofs: Record<string, string | number | boolean>[] = [];
  let enrollError: unknown;
  const driver: PeerBuyerDriver = {
    async enroll(rail, capture) {
      enrollments.push({ rail, capture });
      if (enrollError) throw enrollError;
      signalError = undefined;
    },
    async quote() {
      quotes++;
      return {
        // Like the live driver, every later quote is a new operation; the first
        // stays `preview` so tests can name it.
        preview:
          quotes === 1
            ? preview
            : {
                ...preview,
                operation_id: crypto.randomUUID(),
                quote_id: crypto.randomUUID(),
                // A fresh quote lives from when it was read, inside the offer.
                expires_at: new Date(Math.min(Date.now() + 20_000, now + offerTtlMs)).toISOString(),
              },
        paymentRecipient: privateRecipient,
        async signal(progress) {
          signals++;
          progress?.("sign");
          if (signalError) {
            chain.signaled = true;
            throw signalError;
          }
          progress?.("send");
          chain.signaled = true;
          progress?.("confirm", SIGNAL_TX);
          await signalGate;
          return { intentHash: privateHash, expiresAt: now + 120_000 };
        },
      };
    },
    async cancel(hash, onSending) {
      if (hash !== privateHash) throw new Error("cancel: wrong intent hash");
      onSending?.();
      // A held wallet prompt: settled by the test (`holdCancel`).
      if (cancelGate) await cancelGate;
      cancels++;
      chain.cancelled = true;
    },
    async fulfill(hash, proof) {
      fulfillStarts++;
      if (fulfillError) {
        const error = fulfillError;
        fulfillError = undefined;
        throw error;
      }
      // A held confirmation: the page goes away before the wallet answers.
      if (fulfillGate) await fulfillGate;
      // Plain checks, not vitest's expect: the Chromium bridge harness bundles this port.
      if (hash !== privateHash) throw new Error("fulfill: wrong intent hash");
      if (proof.encryptedSessionMaterial !== privateMaterial)
        throw new Error("fulfill: wrong session material");
      fulfills++;
      proofs.push(proof.params);
      chain.fulfilled = true;
    },
    status: () => readStatus(),
    async resume(binding) {
      resumes++;
      lookups.push(binding);
      if (!chain.findable || !chain.signaled) return undefined;
      if (chain.fulfilled) return { kind: "fulfilled", intentHash: privateHash };
      // Cancelled (here or in Peer) or pruned: no longer open on-chain.
      if (chain.cancelled) return { kind: "expired" };
      return {
        kind: "active",
        intentHash: privateHash,
        expiresAt: now + 120_000,
        signaledAt: now,
        ...(chain.signedPayee ? {} : { paymentRecipient: privateRecipient }),
      };
    },
    async revealPayee(hash) {
      reveals++;
      return chain.signedPayee && hash === privateHash ? privateRecipient : undefined;
    },
    payeeHash: (hash) => (hash === privateHash ? payeeHash : undefined),
  };
  /**
   * A fresh provider runtime over the same chain: what a page reload produces.
   * `detect` drops the desktop injection so real browser detection decides;
   * `port` replaces the in-frame extension (a host's, over the frame bridge).
   */
  const createRuntime = (
    user?: string,
    detect = false,
    environment?: WidgetSettings["peerEnvironment"],
    port: PeerBuyerExtension = extension,
  ) =>
    createPeerOnrampProvider({
      extension: port,
      driver,
      environment,
      ...(detect ? {} : { desktop: true }),
      reads,
      now: () => clock.now,
      ...(user ? { user } : {}),
    });
  const runtime = createRuntime();
  const params = { selection: crypto.randomUUID() };
  function capture(): PeerMetadataMessage {
    return {
      platform: rail,
      requestId: crypto.randomUUID(),
      expiresAt: now + 60_000,
      metadata: [
        {
          date: new Date(clock.now).toISOString(),
          amount: "25.1",
          currency: "USD",
          recipient: privateRecipient,
          hidden: false,
          originalIndex: 0,
          params,
        },
      ],
      buyerTeeCapture: { encryptedSessionMaterial: privateMaterial, params: [params] },
    };
  }
  // Derive the exact amount without any JS monetary number.
  const goodCapture = () => {
    const message = capture();
    const atomic = preview.pay.atomic.padStart(7, "0");
    message.metadata[0].amount = `${atomic.slice(0, -6)}.${atomic.slice(-6)}`;
    return message;
  };
  return {
    runtime,
    clock,
    extension,
    intent,
    offer,
    preview,
    privateRecipient,
    /** Replaces the intent's payee hash; `undefined`: unknown (handles compare as written). */
    setPayeeHash: (value: string | undefined) => {
      payeeHash = value;
    },
    privateMaterial,
    privateHash,
    goodCapture,
    counts: () => ({ signals, fulfills }),
    proofs: () => proofs,
    /** The next fulfill fails before the wallet sends anything. */
    failFulfill: (error: unknown) => {
      fulfillError = error;
    },
    /** Intents cancelled through the driver. */
    cancels: () => cancels,
    /** Hold the next cancel at its wallet prompt; the result settles it. */
    holdCancel: () => {
      let settle!: { resolve: () => void; reject: (error: unknown) => void };
      cancelGate = new Promise<void>((resolve, reject) => {
        settle = { resolve, reject };
      });
      cancelGate.catch(() => {});
      return {
        confirm: () => {
          cancelGate = undefined;
          settle.resolve();
        },
        refuse: () => {
          cancelGate = undefined;
          settle.reject(Object.assign(new Error("User rejected the request."), { code: 4001 }));
        },
      };
    },
    /** Quotes read, the first included. */
    quotes: () => quotes,
    /** Fulfills asked of the wallet, held or not. */
    fulfillStarts: () => fulfillStarts,
    chain,
    createRuntime,
    resumes: () => resumes,
    reveals: () => reveals,
    lookups,
    /** Replaces every later status read, e.g. with one that fails. */
    setStatus: (read: typeof readStatus) => {
      readStatus = read;
    },
    setPayout: (value: typeof payout) => {
      payout = value;
    },
    /** Hold the next signals at Base confirmation; call the result to release them. */
    holdSignal: () => {
      let release!: () => void;
      signalGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        signalGate = undefined;
        release();
      };
    },
    /**
     * Hold the next fulfills at the wallet; the result abandons them (they
     * reject, as when the page reloads before the wallet answers).
     */
    holdFulfill: () => {
      let abandon!: () => void;
      fulfillGate = new Promise<void>((_, reject) => {
        abandon = () => reject(new Error("abandoned"));
      });
      // Settled by the caller; never an unhandled rejection meanwhile.
      fulfillGate.catch(() => {});
      return () => {
        fulfillGate = undefined;
        abandon();
      };
    },
    setSignalError: (value: unknown) => {
      signalError = value;
    },
    enrollments,
    setEnrollError: (value: unknown) => {
      enrollError = value;
    },
  };
}
