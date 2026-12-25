/**
 * `connectToHost`: the frame side of the protocol (protocol.ts), run by the
 * widget app inside the iframe that `createXochiWidget` mounts.
 *
 * The frame announces itself with versioned `xochi:ready`; the host answers
 * `xochi:provider { protocolVersion, available, autoConnect, walletUi }`. A v1
 * frame applies wallet ownership before acknowledging it with
 * `xochi:provider:ack`. The frame cannot know who framed it, so the origin of
 * the FIRST well-formed `xochi:provider` sent by `window.parent` is pinned (or,
 * with `hostOrigin`, only that origin may pin), and from then on every message
 * must come from that window and origin, and everything the frame sends names
 * that origin as `targetOrigin`.
 *
 * The host wallet is an EIP-1193 provider whose `request()` is a `xochi:rpc`
 * answered by `xochi:rpc:result`, and whose events are the host's
 * `xochi:provider:event`s. The frame applies the host's own limits before
 * asking: `ALLOWED_RPC_METHODS`, `MAX_PENDING_RPC` and `MAX_MESSAGE_LENGTH`,
 * refused with the code and message the host would answer.
 */

import { parseTradeNavigation, type TradeNavigation } from "./navigation.js";
import { toDiagFailureEvent } from "./diag.js";
import { toRampWidgetEvent } from "./rampEvents.js";
import { asJson, isRecord, normalizeOrigin, truncate } from "./internal.js";
import { EMBED_THEMES, type EmbedTheme } from "./params.js";
import { parsePreferences, type Preferences } from "./preferences.js";
import {
  MAX_PEER_METADATA_LENGTH,
  PEER_CONNECT_TIMEOUT_MS,
  PEER_EXTENSION_STATES,
  PEER_READ_TIMEOUT_MS,
  toPeerAuthenticate,
  toPeerMetadata,
  type PeerAuthenticate,
  type PeerExtensionMethod,
  type PeerExtensionState,
  type PeerMetadata,
} from "./peer.js";
import {
  ALLOWED_RPC_METHODS,
  CANTON_CONNECT_TIMEOUT_MS,
  isCantonConnectResult,
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_FRAME_HEIGHT,
  MAX_MESSAGE_LENGTH,
  MAX_PENDING_RPC,
  MESSAGE,
  RPC_ERROR,
  WIDGET_PROTOCOL_VERSION,
  TRADE_REF_PATTERN,
  type CantonConnectResult,
  type FrameMessage,
  type RpcErrorObject,
  type WalletUi,
  type XochiWidgetEvent,
} from "./protocol.js";

/** This frame's own wait for a Peer call ran out (the host may still act on it). */
const PEER_TIMED_OUT = "Peer extension timed out";

type Listener = (...args: unknown[]) => void;

/** An EIP-1193 provider error from the host wallet or the bridge: `code` and optional `data`. */
export class HostRpcError extends Error {
  readonly code: number;
  // `declare`: no own `data` property unless the error carries some.
  declare readonly data?: unknown;
  constructor({ code, message, data }: RpcErrorObject) {
    super(message);
    this.name = "ProviderRpcError";
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

/** The host wallet as an EIP-1193 provider. */
export interface HostProvider {
  /** Rejects with a `HostRpcError`: the host wallet's own error, or the bridge's (`RPC_ERROR`). */
  request(args: { method: string; params?: readonly unknown[] | object }): Promise<unknown>;
  /** `accountsChanged`, `chainChanged` and `disconnect`, as the host forwards them. */
  on(event: string, listener: Listener): void;
  removeListener(event: string, listener: Listener): void;
}

/**
 * The host's visible part of the frame (`xochi:viewport`): px hidden at its
 * top and bottom, and, where negotiated (`viewportRoom`), the visible space
 * below it.
 */
export interface ViewportInsets {
  top: number;
  bottom: number;
  room?: number;
}

export interface HostConnectionOptions {
  /** The frame's window. Default: the global `window`. */
  window?: Window;
  /** Opt in when the frame can apply live navigation. */
  navigation?: boolean;
  /**
   * Opt in when the frame reads `room` (the visible space below it) on
   * `onViewport`; offered only by a host that passes the `viewport` option.
   */
  viewportRoom?: boolean;
  /**
   * Accept only this host origin (https, or http on localhost). Default: pin
   * the origin of the first `xochi:provider` from `window.parent`.
   */
  hostOrigin?: string;
  /** Opt in to Canton recipient messages only from trusted first-party origins. */
  acceptsCantonPartyFrom?: (origin: string) => boolean;
  /**
   * Honour a host's `failureEvents` only from these origins (first-party
   * hosts). Absent: no host receives `diag:failure`.
   */
  acceptsFailureEventsFrom?: (origin: string) => boolean;
  /**
   * Use a host's Peer extension (`xochi:peer`) only from these origins
   * (first-party hosts). Absent: no host's extension is used.
   */
  acceptsPeerExtensionFrom?: (origin: string) => boolean;
}

/**
 * The host's Peer extension (peer.ts), shaped like the part of `@zkp2p/sdk`'s
 * `PeerExtensionSdk` Buy calls. Calls reject with a `HostRpcError` when the
 * host fails, the handshake changes or no answer comes in time.
 */
export interface HostPeerExtension {
  getState(): Promise<PeerExtensionState>;
  getVersion(): Promise<string>;
  requestConnection(): Promise<boolean>;
  /** Open one capture. Fire and forget, as the extension's own. */
  authenticate(params: PeerAuthenticate): void;
  onMetadataMessage(callback: (message: PeerMetadata) => void): () => void;
}

export interface HostCantonRecipient {
  party: string;
  verify(): Promise<boolean>;
}

export interface HostConnection {
  /** The host wallet. Rejects with 4900 while none is attached. */
  readonly provider: HostProvider;
  /** Whether the host has said a wallet is attached. */
  available(): boolean;
  /** Called whenever `available()` may have changed. Returns an unsubscribe. */
  onAvailability(listener: (available: boolean) => void): () => void;
  /**
   * Whether the host opted in to connecting its wallet without a click
   * (`createXochiWidget({ autoConnect: true })`). False until the host says so,
   * and false for anything but a literal `true`.
   */
  autoConnect(): boolean;
  /**
   * Call `connect` once each time the host wallet becomes available while the
   * host opted into `autoConnect` (and at once if it already is). Not on every
   * `xochi:provider`, so a user who disconnects in the frame is not reconnected
   * behind their back; a host that detaches and re-attaches its wallet is a new
   * attachment and connects again. Returns an unsubscribe.
   */
  onAutoConnect(connect: () => void): () => void;
  /** Which surface owns persistent wallet and account UI. Defaults to `"widget"`. */
  walletUi(): WalletUi;
  /** Display hint for the current host wallet only. */
  mobileMetaMask?(): boolean;
  /** Called when `walletUi()` changes after a valid provider message. Returns an unsubscribe. */
  onWalletUi(listener: (walletUi: WalletUi) => void): () => void;
  /**
   * Which protocol the pinned host speaks: `"pending"` until a well-formed
   * `xochi:provider` pins it, `"legacy"` for a host that sends no
   * `protocolVersion` (pre-v1 loaders, which cannot be assumed to ignore
   * ramp events safely), `"current"` for `WIDGET_PROTOCOL_VERSION`. A frame
   * gates surfaces that need a current host on this, failing closed.
   */
  hostProtocol(): HostProtocol;
  /** Called when `hostProtocol()` changes. Returns an unsubscribe. */
  onHostProtocol(listener: (protocol: HostProtocol) => void): () => void;
  /** Runtime theme override, or null until the host sends a valid theme message. */
  theme(): EmbedTheme | null;
  /** Called when the runtime theme changes. Returns an unsubscribe. */
  onTheme(listener: (theme: EmbedTheme) => void): () => void;
  /** The host's country, language and currency, or null until it sends valid ones. */
  preferences(): Preferences | null;
  /** Called when the host's preferences change. Returns an unsubscribe. */
  onPreferences(listener: (preferences: Preferences) => void): () => void;
  /** Visible vertical bounds, expressed as insets in the frame's CSS pixels. */
  onViewport(listener: (insets: ViewportInsets) => void): () => void;
  cantonParty(): string | null;
  cantonRecipient(): HostCantonRecipient | null;
  /** Called when the Canton party or `canConnectCanton()` changes. Returns an unsubscribe. */
  onCantonParty(listener: () => void): () => void;
  /** Whether the host offered to connect its Canton wallet (`connectCanton`). */
  canConnectCanton(): boolean;
  /**
   * Ask the host to connect its Canton wallet on its own origin. A verified
   * party then arrives as `cantonRecipient()`. Resolves `failed` when the host
   * did not offer it, the handshake changed, or no answer came in time.
   */
  connectCanton(): Promise<CantonConnectResult>;
  /** The host's Peer extension, or null when no accepted host lent one. */
  peerExtension(): HostPeerExtension | null;
  /** Called when `peerExtension()` changes. Returns an unsubscribe. */
  onPeerExtension(listener: () => void): () => void;
  /**
   * Ask the host to open its wallet UI. Before the handshake, at most one
   * request waits for origin pinning. A widget-owned host ignores it.
   */
  requestConnect(): void;
  /** Report the content height in CSS px. Coalesced to the latest value until the origin is pinned. */
  resize(height: number): void;
  /**
   * Report a trade lifecycle event. Queued until the origin is pinned. Throws
   * a TypeError for an event the host would drop (an unknown name, a
   * `tradeRef` off `TRADE_REF_PATTERN`); a `trade:failed` error longer than
   * `MAX_ERROR_MESSAGE_LENGTH` is cut to it, as the host would otherwise drop it.
   */
  emit(event: XochiWidgetEvent): void;
  /**
   * Whether the pinned host asked for `diag:failure` events (`failureEvents`)
   * and is one `acceptsFailureEventsFrom` accepts. `emit` drops them
   * otherwise, and always before the handshake (they are never queued).
   */
  failureEvents(): boolean;
  /** Report a user selection to a host that opted in. */
  emitNavigation(navigation: TradeNavigation): void;
  /** Listen for host selections, replaying the latest one if it already arrived. */
  onNavigation(listener: (navigation: TradeNavigation) => void): () => void;
  /** Stop listening and reject every pending request. Idempotent. */
  destroy(): void;
}

export type HostProtocol = "pending" | "legacy" | "current";

/** Events queued before the handshake. Bounded: a host that never answers gets the first few. */
const MAX_QUEUED_EVENTS = 32;

/** A fresh `TRADE_REF_PATTERN` reference: `tr_` and 128 random bits in lowercase hex. */
export function mintTradeRef(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `tr_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A non-authorizing reference minted only by the frame; never a provider handle. */
export function mintRampRef(): string {
  return mintTradeRef().replace(/^tr_/, "ramp_");
}

function rpcError(value: unknown): RpcErrorObject {
  if (isRecord(value) && Number.isSafeInteger(value.code) && typeof value.message === "string") {
    return {
      code: value.code as number,
      message: truncate(value.message, MAX_ERROR_MESSAGE_LENGTH),
      data: value.data,
    };
  }
  return { code: RPC_ERROR.internal, message: "malformed error from the host wallet" };
}

function rejected(code: number, message: string): Promise<never> {
  return Promise.reject(new HostRpcError({ code, message }));
}

/** The event rebuilt from its checked fields, the error cut to the cap. */
function toWireEvent(event: XochiWidgetEvent): XochiWidgetEvent {
  if (event.name === "diag:failure") {
    const wire = toDiagFailureEvent(event);
    if (wire === null) throw new TypeError("invalid diag:failure event");
    return wire;
  }
  if (event.name.startsWith("ramp:")) {
    const wire = toRampWidgetEvent(event);
    if (wire === null) throw new TypeError("invalid ramp event");
    return wire;
  }
  const { name, tradeRef } = event as Extract<XochiWidgetEvent, { tradeRef: string }>;
  if (typeof tradeRef !== "string" || !TRADE_REF_PATTERN.test(tradeRef)) {
    throw new TypeError(`trade event tradeRef must match ${TRADE_REF_PATTERN}: ${tradeRef}`);
  }
  switch (name) {
    case "trade:started":
    case "trade:quoted":
    case "trade:signed":
    case "trade:submitted":
    case "trade:completed":
      return { name, tradeRef };
    case "trade:failed": {
      const { error } = event as Extract<XochiWidgetEvent, { name: "trade:failed" }>;
      if (typeof error !== "string") throw new TypeError("trade:failed error must be a string");
      return { name, tradeRef, error: truncate(error, MAX_ERROR_MESSAGE_LENGTH) };
    }
    default:
      throw new TypeError(`unknown trade event: ${String(name)}`);
  }
}

/**
 * Start the frame side, or return null when the window is not framed (or
 * there is no window). Throws a TypeError for a bad `hostOrigin`.
 */
export function connectToHost(options: HostConnectionOptions = {}): HostConnection | null {
  const hostOrigin =
    options.hostOrigin === undefined
      ? undefined
      : normalizeOrigin(options.hostOrigin, "host origin");
  const win = options.window ?? (typeof window === "undefined" ? undefined : window);
  if (win === undefined) return null;
  const parent = win.parent;
  if (!parent || parent === win) return null;

  let origin: string | null = null;
  let destroyed = false;
  let isAvailable = false;
  let hostAutoConnect = false;
  let hostFailureEvents = false;
  let hostWalletUi: WalletUi = "widget";
  let mobileMetaMask = false;
  let hostTheme: EmbedTheme | null = null;
  let hostPreferences: Preferences | null = null;
  const preferencesListeners = new Set<(preferences: Preferences) => void>();
  let providerEpoch: number | null = null;
  let navigationEnabled = false;
  let hostNavigation: TradeNavigation | null = null;
  const navigationListeners = new Set<(navigation: TradeNavigation) => void>();
  let cantonEpoch: number | null = null;
  let cantonEnabled = false;
  let cantonGeneration = -1;
  let cantonRecipient: HostCantonRecipient | null = null;
  let cantonConnectEnabled = false;
  const cantonPartyListeners = new Set<() => void>();
  let protocol: HostProtocol = "pending";
  const protocolListeners = new Set<(protocol: HostProtocol) => void>();
  let pendingConnectRequest = false;
  let nextId = 1;
  let pendingHeight: number | null = null;
  let canPostEvents = false;
  const queuedEvents: XochiWidgetEvent[] = [];
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const listeners = new Map<string, Set<Listener>>();
  const availability = new Set<(available: boolean) => void>();
  const walletUiListeners = new Set<(walletUi: WalletUi) => void>();
  const themeListeners = new Set<(theme: EmbedTheme) => void>();
  const viewportListeners = new Set<(insets: ViewportInsets) => void>();
  let viewport: ViewportInsets | null = null;
  let viewportRoomEnabled = false;
  /** The handshake whose host lent its Peer extension, or null. */
  let peerEpoch: number | null = null;
  let peerExtension: HostPeerExtension | null = null;
  const peerListeners = new Set<() => void>();
  const peerMetadataListeners = new Set<(message: PeerMetadata) => void>();

  /** Post to the pinned origin only. Every message is plain JSON, so cloning cannot throw. */
  const post = (message: FrameMessage): void => {
    if (origin !== null) parent.postMessage(message, origin);
  };

  const fire = (event: string, arg: unknown): void => {
    for (const listener of listeners.get(event) ?? []) listener(arg);
  };

  const rejectPending = (error: RpcErrorObject): void => {
    for (const { reject } of pending.values()) reject(new HostRpcError(error));
    pending.clear();
  };

  function publishCanton(next: HostCantonRecipient | null): void {
    if (next === cantonRecipient) return;
    cantonRecipient = next;
    for (const listener of cantonPartyListeners) listener();
  }

  async function connectCanton(): Promise<CantonConnectResult> {
    const epoch = cantonEpoch;
    if (destroyed || !cantonConnectEnabled || epoch === null || pending.size >= MAX_PENDING_RPC) {
      return "failed";
    }
    const id = nextId++;
    const result = await new Promise<unknown>((resolve) => {
      // The host's wallet prompt waits on the user.
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve("failed");
      }, CANTON_CONNECT_TIMEOUT_MS);
      const finish = (value: unknown) => {
        clearTimeout(timer);
        resolve(value);
      };
      pending.set(id, { resolve: finish, reject: () => finish("failed") });
      post({ type: MESSAGE.cantonConnect, id, handshakeId: epoch });
    });
    return !destroyed && epoch === cantonEpoch && isCantonConnectResult(result) ? result : "failed";
  }

  /** The frame's capture the host accepted, until the frame stops watching. */
  let peerCaptureOpen = false;

  function callPeer(
    method: PeerExtensionMethod,
    timeoutMs: number,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    const epoch = peerEpoch;
    if (destroyed || epoch === null) {
      return rejected(RPC_ERROR.disconnected, "the host's Peer extension is not available");
    }
    if (pending.size >= MAX_PENDING_RPC) {
      return rejected(RPC_ERROR.limitExceeded, `More than ${MAX_PENDING_RPC} requests in flight`);
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HostRpcError({ code: RPC_ERROR.internal, message: PEER_TIMED_OUT }));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          if (epoch === peerEpoch) resolve(value);
          else reject(new HostRpcError({ code: RPC_ERROR.disconnected, message: "host changed" }));
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      post({
        type: MESSAGE.peer,
        id,
        handshakeId: epoch,
        method,
        ...(params === undefined ? {} : { params }),
      });
    });
  }

  function makePeerExtension(): HostPeerExtension {
    const malformed = () =>
      new HostRpcError({ code: RPC_ERROR.internal, message: "malformed Peer answer" });
    return {
      async getState() {
        const state = await callPeer("getState", PEER_READ_TIMEOUT_MS);
        if (!PEER_EXTENSION_STATES.some((known) => known === state)) throw malformed();
        return state as PeerExtensionState;
      },
      async getVersion() {
        const version = await callPeer("getVersion", PEER_READ_TIMEOUT_MS);
        if (typeof version !== "string" || version.length > 64) throw malformed();
        return version;
      },
      async requestConnection() {
        // The host bounds the prompt at PEER_CONNECT_TIMEOUT_MS; wait a read longer for its answer.
        const timeout = PEER_CONNECT_TIMEOUT_MS + PEER_READ_TIMEOUT_MS;
        return (await callPeer("requestConnection", timeout)) === true;
      },
      authenticate(params) {
        const request = toPeerAuthenticate(params);
        if (request === null) throw new TypeError("invalid Peer authenticate request");
        // A capture the host refused reaches the watchers as the extension's own
        // error result would, so Buy says so at once instead of waiting out the
        // capture window. Not while an earlier capture is open (its watchers are
        // still waiting on it), and not on this frame's own timeout: a slow host
        // may still open the extension.
        const earlierOpen = peerCaptureOpen;
        callPeer("authenticate", PEER_READ_TIMEOUT_MS, { ...request }).then(
          () => {
            peerCaptureOpen = true;
          },
          (error: unknown) => {
            const reason = error instanceof Error ? error.message : "unknown";
            console.warn("[xochi-widget-lib] Peer authenticate failed", reason);
            if (earlierOpen || reason === PEER_TIMED_OUT) return;
            const failed: PeerMetadata = {
              platform: request.platform,
              requestId: "",
              expiresAt: Date.now(),
              errorMessage: "error",
              metadata: [],
            };
            for (const listener of [...peerMetadataListeners]) listener(failed);
          },
        );
      },
      onMetadataMessage(callback) {
        const listener = (message: PeerMetadata): void => callback(message);
        peerMetadataListeners.add(listener);
        if (peerMetadataListeners.size === 1) {
          callPeer("watchMetadata", PEER_READ_TIMEOUT_MS).catch(() => {});
        }
        return () => {
          if (!peerMetadataListeners.delete(listener)) return;
          if (peerMetadataListeners.size === 0 && peerEpoch !== null) {
            peerCaptureOpen = false;
            callPeer("unwatchMetadata", PEER_READ_TIMEOUT_MS).catch(() => {});
          }
        };
      },
    };
  }

  function setPeer(epoch: number | null): void {
    if (epoch === peerEpoch) return;
    peerEpoch = epoch;
    peerCaptureOpen = false;
    // A new handshake is a new host document: watchers re-subscribe through the new object.
    peerMetadataListeners.clear();
    peerExtension = epoch === null ? null : makePeerExtension();
    for (const listener of peerListeners) listener();
  }

  async function verifyCanton(
    snapshot: HostCantonRecipient,
    generation: number,
    handshakeId: number,
  ): Promise<boolean> {
    if (
      destroyed ||
      !cantonEnabled ||
      cantonRecipient !== snapshot ||
      pending.size >= MAX_PENDING_RPC
    )
      return false;
    const id = nextId++;
    const result = await new Promise<unknown>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(false);
      }, 3000);
      const finish = (value: unknown) => {
        clearTimeout(timer);
        resolve(value);
      };
      pending.set(id, { resolve: finish, reject: () => finish(false) });
      post({ type: MESSAGE.cantonVerify, id, generation, handshakeId });
    });
    return result === true && cantonRecipient === snapshot && !destroyed;
  }

  const onMessage = (event: MessageEvent): void => {
    if (event.source === null || event.source !== parent) return;
    const raw: unknown = event.data;
    if (!isRecord(raw) || typeof raw.type !== "string") return;
    // A capture result (up to MAX_PEER_METADATA_LENGTH) is read once, in its case.
    const message = raw.type === MESSAGE.peerMetadata ? null : asJson(raw);

    let pinnedNow = false;

    if (origin === null) {
      // Only the host's answer to `xochi:ready` may pin the origin, and never
      // an opaque one: no `targetOrigin` can name it.
      if (!isRecord(message) || message.type !== MESSAGE.provider) return;
      if (typeof message.available !== "boolean") return;
      const versioned = message.protocolVersion === WIDGET_PROTOCOL_VERSION;
      const legacy = message.protocolVersion === undefined;
      if (!versioned && !legacy) return;
      if (
        versioned &&
        (typeof message.handshakeId !== "number" ||
          !Number.isSafeInteger(message.handshakeId) ||
          message.handshakeId < 0)
      ) {
        return;
      }
      if (
        versioned
          ? message.walletUi !== "widget" && message.walletUi !== "host"
          : message.walletUi !== undefined &&
            message.walletUi !== "widget" &&
            message.walletUi !== "host"
      ) {
        return;
      }
      if (hostOrigin === undefined ? event.origin === "null" : event.origin !== hostOrigin) return;
      origin = event.origin;
      pinnedNow = true;
      protocol = versioned ? "current" : "legacy";
    } else if (event.origin !== origin) {
      return;
    }

    switch (raw.type) {
      case MESSAGE.provider:
        if (isRecord(message) && typeof message.available === "boolean") {
          const versioned = message.protocolVersion === WIDGET_PROTOCOL_VERSION;
          const legacy = message.protocolVersion === undefined;
          if (!versioned && !legacy) return;
          if (
            versioned &&
            (typeof message.handshakeId !== "number" ||
              !Number.isSafeInteger(message.handshakeId) ||
              message.handshakeId < 0)
          ) {
            return;
          }
          if (
            versioned
              ? message.walletUi !== "widget" && message.walletUi !== "host"
              : message.walletUi !== undefined &&
                message.walletUi !== "widget" &&
                message.walletUi !== "host"
          ) {
            return;
          }
          const epoch = versioned ? (message.handshakeId as number) : null;
          if (providerEpoch !== null && (epoch === null || epoch < providerEpoch)) return;
          providerEpoch = epoch;
          navigationEnabled =
            epoch !== null && options.navigation === true && message.navigation === true;
          viewportRoomEnabled =
            epoch !== null && options.viewportRoom === true && message.viewportRoom === true;
          // Apply every field before acknowledging ownership. External
          // observers run after the ACK and the queued events, so messages
          // they send cannot overtake the handshake or earlier events.
          canPostEvents = false;
          hostAutoConnect = message.autoConnect === true;
          hostFailureEvents =
            versioned &&
            message.failureEvents === true &&
            options.acceptsFailureEventsFrom?.(event.origin) === true;
          const nextWalletUi: WalletUi = message.walletUi === "host" ? "host" : "widget";
          const walletUiChanged = nextWalletUi !== hostWalletUi;
          const availabilityChanged = message.available !== isAvailable;
          hostWalletUi = nextWalletUi;
          isAvailable = message.available;
          mobileMetaMask =
            versioned && isAvailable && nextWalletUi === "host" && message.mobileMetaMask === true;
          const enabled =
            epoch !== null &&
            nextWalletUi === "host" &&
            message.cantonRecipients === true &&
            options.acceptsCantonPartyFrom?.(event.origin) === true;
          const revoke = epoch !== cantonEpoch || !enabled;
          if (revoke) cantonGeneration = -1;
          cantonEpoch = epoch;
          cantonEnabled = enabled;
          const peerEnabled =
            epoch !== null &&
            message.peerExtension === true &&
            options.acceptsPeerExtensionFrom?.(event.origin) === true;
          const connectEnabled = enabled && message.cantonConnect === true;
          const connectChanged = connectEnabled !== cantonConnectEnabled;
          cantonConnectEnabled = connectEnabled;
          if (versioned) {
            post({
              type: MESSAGE.providerAck,
              protocolVersion: WIDGET_PROTOCOL_VERSION,
              handshakeId: message.handshakeId as number,
              walletUi: hostWalletUi,
              ...(navigationEnabled ? { navigation: true } : {}),
              ...(enabled ? { cantonRecipients: true } : {}),
              ...(connectEnabled ? { cantonConnect: true } : {}),
              ...(peerEnabled ? { peerExtension: true } : {}),
              ...(viewportRoomEnabled ? { viewportRoom: true } : {}),
            });
          }
          if (pinnedNow) {
            if (pendingHeight !== null) post({ type: MESSAGE.resize, height: pendingHeight });
            pendingHeight = null;
          }
          // Capability predicates can emit while we're applying the provider
          // packet. Keep those events behind earlier ones and behind the ACK.
          for (const queued of queuedEvents) post({ type: MESSAGE.event, event: queued });
          queuedEvents.length = 0;
          canPostEvents = true;
          if (pinnedNow) {
            for (const listener of protocolListeners) listener(protocol);
          }
          // One notification covers both a revoked party and a changed offer.
          const cleared = revoke && cantonRecipient !== null;
          if (revoke) publishCanton(null);
          if (connectChanged && !cleared) {
            for (const listener of cantonPartyListeners) listener();
          }
          setPeer(peerEnabled ? epoch : null);
          if (availabilityChanged) {
            if (!isAvailable) {
              const detached = {
                code: RPC_ERROR.disconnected,
                message: "the host detached its wallet",
              };
              rejectPending(detached);
              fire("disconnect", new HostRpcError(detached));
            }
            for (const listener of availability) listener(isAvailable);
          }
          if (walletUiChanged) {
            for (const listener of walletUiListeners) listener(hostWalletUi);
          }
          if (pendingConnectRequest) {
            pendingConnectRequest = false;
            if (hostWalletUi === "host") post({ type: MESSAGE.connectRequest });
          }
        }
        return;
      case MESSAGE.navigation: {
        if (
          !navigationEnabled ||
          !isRecord(message) ||
          message.handshakeId !== providerEpoch ||
          Object.keys(raw).length !== 3
        )
          return;
        const next = parseTradeNavigation(message.navigation);
        if (!next) return;
        hostNavigation = next;
        for (const listener of navigationListeners) listener({ ...next });
        return;
      }
      case MESSAGE.cantonParty: {
        if (
          !cantonEnabled ||
          !options.acceptsCantonPartyFrom?.(event.origin) ||
          !isRecord(message) ||
          Object.keys(raw).length !== 4
        )
          return;
        const { party, generation, handshakeId } = message;
        if (
          typeof handshakeId !== "number" ||
          handshakeId !== cantonEpoch ||
          typeof generation !== "number" ||
          !Number.isSafeInteger(generation) ||
          generation <= cantonGeneration ||
          (party !== null && (typeof party !== "string" || party.length > 255))
        )
          return;
        cantonGeneration = generation;
        if (party === null) {
          publishCanton(null);
        } else {
          const snapshot: HostCantonRecipient = {
            party,
            verify: () => verifyCanton(snapshot, generation, handshakeId),
          };
          publishCanton(snapshot);
        }
        return;
      }
      case MESSAGE.peerMetadata: {
        if (peerEpoch === null || Object.keys(raw).length !== 3) return;
        const metadata = asJson(raw, MAX_PEER_METADATA_LENGTH);
        if (!isRecord(metadata) || metadata.handshakeId !== peerEpoch) return;
        const checked = toPeerMetadata(metadata.message);
        if (checked === null) return;
        for (const listener of [...peerMetadataListeners]) listener(checked);
        return;
      }
      case MESSAGE.theme:
        if (!isRecord(message) || Object.keys(raw).length !== 2) return;
        if (!EMBED_THEMES.includes(message.theme as EmbedTheme)) return;
        if (message.theme === hostTheme) return;
        hostTheme = message.theme as EmbedTheme;
        for (const listener of themeListeners) listener(hostTheme);
        return;
      case MESSAGE.preferences: {
        if (!isRecord(message) || Object.keys(raw).length !== 2) return;
        const next = parsePreferences(message.preferences);
        if (
          !isRecord(message.preferences) ||
          Object.keys(message.preferences).length !== 3 ||
          next.country === undefined ||
          next.locale === undefined ||
          next.currency === undefined
        )
          return;
        const { country, locale, currency } = next;
        if (
          hostPreferences?.country === country &&
          hostPreferences.locale === locale &&
          hostPreferences.currency === currency
        )
          return;
        hostPreferences = { country, locale, currency };
        for (const listener of preferencesListeners) listener(hostPreferences);
        return;
      }
      case MESSAGE.viewport: {
        if (
          !isRecord(message) ||
          providerEpoch === null ||
          message.handshakeId !== providerEpoch ||
          Object.keys(raw).length !== (viewportRoomEnabled && "room" in raw ? 5 : 4)
        )
          return;
        const { top, bottom, room } = message;
        const length = (value: unknown): value is number =>
          typeof value === "number" &&
          Number.isFinite(value) &&
          value >= 0 &&
          value <= MAX_FRAME_HEIGHT;
        if (
          !length(top) ||
          !length(bottom) ||
          top + bottom > MAX_FRAME_HEIGHT ||
          (room !== undefined && !length(room))
        )
          return;
        viewport = room === undefined ? { top, bottom } : { top, bottom, room };
        for (const listener of viewportListeners) listener(viewport);
        return;
      }
      case MESSAGE.rpcResult: {
        const id = raw.id;
        if (typeof id !== "number") return;
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        if (!isRecord(message)) {
          entry.reject(
            new HostRpcError({
              code: RPC_ERROR.internal,
              message: `The wallet's answer is not JSON or exceeds ${MAX_MESSAGE_LENGTH} characters`,
            }),
          );
        } else if ("error" in message) {
          entry.reject(new HostRpcError(rpcError(message.error)));
        } else {
          entry.resolve(message.result);
        }
        return;
      }
      case MESSAGE.providerEvent:
        if (!isRecord(message)) return;
        if (message.event === "accountsChanged" && Array.isArray(message.data)) {
          mobileMetaMask = false;
          fire(
            "accountsChanged",
            message.data.filter((a) => typeof a === "string"),
          );
        } else if (message.event === "chainChanged" && typeof message.data === "string") {
          fire("chainChanged", message.data);
        } else if (message.event === "disconnect") {
          mobileMetaMask = false;
          fire("disconnect", new HostRpcError(rpcError(message.data)));
        }
        return;
    }
  };

  win.addEventListener("message", onMessage);
  // `xochi:ready` carries only the public protocol version, and without
  // `hostOrigin` the frame cannot know who framed it, so this one message may
  // name no other targetOrigin.
  parent.postMessage(
    { type: MESSAGE.ready, protocolVersion: WIDGET_PROTOCOL_VERSION } satisfies FrameMessage,
    hostOrigin ?? "*",
  );

  const provider: HostProvider = {
    request({ method, params }) {
      if (
        typeof method !== "string" ||
        !(ALLOWED_RPC_METHODS as readonly string[]).includes(method)
      ) {
        const name = typeof method === "string" ? truncate(method, 64) : typeof method;
        return rejected(RPC_ERROR.unsupportedMethod, `Unsupported method: ${name}`);
      }
      if (params !== undefined && !Array.isArray(params) && !isRecord(params)) {
        return rejected(RPC_ERROR.invalidParams, "params must be an array or an object");
      }
      if (destroyed) return rejected(RPC_ERROR.disconnected, "the frame closed the bridge");
      if (origin === null || !isAvailable) {
        return rejected(RPC_ERROR.disconnected, "no host wallet is attached");
      }
      if (pending.size >= MAX_PENDING_RPC) {
        return rejected(
          RPC_ERROR.limitExceeded,
          `More than ${MAX_PENDING_RPC} wallet requests in flight`,
        );
      }
      const id = nextId;
      // The host reads the request as JSON and refuses one it cannot: refuse it here.
      const request = asJson({
        type: MESSAGE.rpc,
        id,
        method,
        ...(params === undefined ? {} : { params }),
      });
      if (request === null) {
        return rejected(
          RPC_ERROR.invalidRequest,
          `Request is not JSON or exceeds ${MAX_MESSAGE_LENGTH} characters`,
        );
      }
      nextId += 1;
      // Executor form: the frame runs in browsers without the ES2024 `Promise.withResolvers`.
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        post(request as FrameMessage);
      });
    },
    on(event, listener) {
      let set = listeners.get(event);
      if (set === undefined) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
    },
    removeListener(event, listener) {
      listeners.get(event)?.delete(listener);
    },
  };

  const onAvailability = (listener: (available: boolean) => void): (() => void) => {
    availability.add(listener);
    return () => {
      availability.delete(listener);
    };
  };

  return {
    provider,
    available: () => isAvailable,
    autoConnect: () => hostAutoConnect,
    failureEvents: () => origin !== null && hostFailureEvents,
    emitNavigation(selection) {
      if (destroyed || !navigationEnabled || providerEpoch === null) return;
      const navigation = parseTradeNavigation(selection);
      if (!navigation) return;
      hostNavigation = null;
      post({ type: MESSAGE.navigationChange, handshakeId: providerEpoch, navigation });
    },
    onNavigation(listener) {
      navigationListeners.add(listener);
      if (hostNavigation) listener({ ...hostNavigation });
      return () => {
        navigationListeners.delete(listener);
      };
    },
    onAvailability,
    onAutoConnect(connect) {
      let attempted = false;
      const onChange = (available: boolean): void => {
        if (!available) {
          attempted = false;
          return;
        }
        if (attempted || !hostAutoConnect) return;
        attempted = true;
        connect();
      };
      onChange(isAvailable);
      return onAvailability(onChange);
    },
    walletUi: () => hostWalletUi,
    mobileMetaMask: () => !destroyed && mobileMetaMask,
    onWalletUi(listener) {
      walletUiListeners.add(listener);
      return () => {
        walletUiListeners.delete(listener);
      };
    },
    hostProtocol: () => protocol,
    onHostProtocol(listener) {
      protocolListeners.add(listener);
      return () => {
        protocolListeners.delete(listener);
      };
    },
    theme: () => hostTheme,
    onTheme(listener) {
      themeListeners.add(listener);
      return () => {
        themeListeners.delete(listener);
      };
    },
    preferences: () => hostPreferences,
    onPreferences(listener) {
      preferencesListeners.add(listener);
      return () => {
        preferencesListeners.delete(listener);
      };
    },
    onViewport(listener) {
      viewportListeners.add(listener);
      if (viewport) listener(viewport);
      return () => {
        viewportListeners.delete(listener);
      };
    },
    cantonParty: () => cantonRecipient?.party ?? null,
    cantonRecipient: () => cantonRecipient,
    canConnectCanton: () => cantonConnectEnabled && !destroyed,
    peerExtension: () => (destroyed ? null : peerExtension),
    onPeerExtension(listener) {
      peerListeners.add(listener);
      return () => {
        peerListeners.delete(listener);
      };
    },
    connectCanton,
    onCantonParty(listener) {
      cantonPartyListeners.add(listener);
      return () => {
        cantonPartyListeners.delete(listener);
      };
    },
    requestConnect() {
      if (destroyed) return;
      if (origin === null) {
        pendingConnectRequest = true;
        return;
      }
      if (hostWalletUi === "host") post({ type: MESSAGE.connectRequest });
    },
    resize(height) {
      if (destroyed || Number.isNaN(height)) return;
      const h = Math.min(Math.max(0, Math.ceil(height)), MAX_FRAME_HEIGHT);
      if (origin === null) pendingHeight = h;
      else post({ type: MESSAGE.resize, height: h });
    },
    emit(event) {
      const wire = toWireEvent(event);
      if (destroyed) return;
      if (wire.name === "diag:failure") {
        // Never queued: before the handshake no host has asked, and a diag
        // event must not take a slot a trade or ramp event needs.
        if (canPostEvents && hostFailureEvents) post({ type: MESSAGE.event, event: wire });
        return;
      }
      if (canPostEvents) post({ type: MESSAGE.event, event: wire });
      else if (queuedEvents.length < MAX_QUEUED_EVENTS) queuedEvents.push(wire);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      pendingConnectRequest = false;
      win.removeEventListener("message", onMessage);
      rejectPending({ code: RPC_ERROR.disconnected, message: "the frame closed the bridge" });
      listeners.clear();
      availability.clear();
      walletUiListeners.clear();
      themeListeners.clear();
      viewportListeners.clear();
      navigationListeners.clear();
      hostNavigation = null;
      cantonConnectEnabled = false;
      setPeer(null);
      peerListeners.clear();
      publishCanton(null);
      cantonPartyListeners.clear();
      protocolListeners.clear();
    },
  };
}
