/**
 * `createXochiWidget`: mount the Xochi widget frame in a host page and bridge
 * the host's wallet into it over postMessage (protocol in protocol.ts).
 *
 * Trust boundary: a message is handled only when it comes from THIS iframe's
 * window AND carries the configured widget origin, and everything the host
 * posts names that origin as its target, so a frame navigated anywhere else
 * neither drives the wallet nor reads its answers. The frame may call only the
 * allowlisted wallet methods; the wallet's own prompts remain the user's
 * consent for each signature and transaction.
 */

import { parseTradeNavigation, sameTradeNavigation, type TradeNavigation } from "./navigation.js";
import { toDiagFailureEvent } from "./diag.js";
import { toRampWidgetEvent } from "./rampEvents.js";
import type { CantonConnectResult, RampDirection } from "./protocol.js";
import {
  isPeerExtensionMethod,
  MAX_PEER_IN_FLIGHT,
  PEER_CAPTURE_WINDOW_MS,
  PEER_ENROLL_CAPTURE_WINDOW_MS,
  PEER_CONNECT_TIMEOUT_MS,
  PEER_EXTENSION_STATES,
  PEER_INIT_WAIT_MS,
  toPeerAuthenticate,
  toPeerMetadata,
  type PeerAuthenticate,
  type PeerExtensionMethod,
} from "./peer.js";
import { asJson, isRecord, normalizeOrigin, truncate } from "./internal.js";
import { parsePreferences, type Preferences } from "./preferences.js";
import { EMBED_THEMES, encodeEmbedParams, type EmbedParams, type EmbedTheme } from "./params.js";
import {
  ALLOWED_RPC_METHODS,
  DEFAULT_WIDGET_ORIGIN,
  EMBED_FRAME,
  EMBED_PATH,
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_FRAME_HEIGHT,
  MAX_ID_LENGTH,
  MAX_MESSAGE_LENGTH,
  MAX_PENDING_RPC,
  MESSAGE,
  RPC_ERROR,
  TRADE_REF_PATTERN,
  type HostMessage,
  type RpcErrorObject,
  type RpcId,
  WIDGET_PROTOCOL_VERSION,
  type WalletUi,
  type XochiWidgetEvent,
} from "./protocol.js";

/** An EIP-1193 provider: the host's wallet (`window.ethereum`, a wagmi connector's provider, ...). */
export interface Eip1193Provider {
  request(args: {
    method: string;
    params?: readonly unknown[] | Record<string, unknown>;
  }): Promise<unknown>;
  on?(event: string, listener: (arg: unknown) => void): unknown;
  removeListener?(event: string, listener: (arg: unknown) => void): unknown;
}

/** Handlers for the frame's trade lifecycle events, by event name. */
export type XochiWidgetListeners = {
  [E in XochiWidgetEvent as E["name"]]?: (event: E) => void;
};

/** Maximum time a frame gets to acknowledge protocol and wallet UI ownership. */
export const WIDGET_READY_TIMEOUT_MS = 10_000;

/** The bounded host/frame compatibility state reported by `onStatusChange`. */
export type XochiWidgetStatus =
  | { state: "loading" }
  | {
      state: "ready";
      protocolVersion: typeof WIDGET_PROTOCOL_VERSION;
      walletUi: WalletUi;
      cantonRecipients?: true;
    }
  | {
      state: "error";
      code: "timeout" | "load-error" | "protocol-mismatch" | "wallet-ui-mismatch";
      message: string;
    };
export interface XochiWidgetOptions {
  /** What the frame opens on (see params.ts). `{}` for its own defaults. */
  params: EmbedParams;
  /** The host wallet the frame signs with. Omitted or null: the frame has none. */
  provider?: Eip1193Provider | null;
  /**
   * Connect the host wallet in the frame as soon as it loads. Default false:
   * the frame lists the host wallet as an option and connects only when the
   * user picks it, so mounting the widget never opens a wallet prompt or reads
   * accounts on its own. Set true when the host page has already connected the
   * user and the frame should simply follow it.
   */
  autoConnect?: boolean;
  cantonRecipients?: boolean;
  /**
   * Connect the host's Canton wallet when the frame asks (its recipient
   * button), on the host origin. Requires `cantonRecipients` and
   * `walletUi: "host"`. Resolve with the verified party, which the widget then
   * shares as `updateCantonParty` would, or with why there is none.
   */
  onCantonConnect?: () => Promise<CantonConnectOutcome>;
  /**
   * Lend the frame the Peer browser extension, which a cross-origin frame
   * cannot reach, so Buy completes in place (peer.ts): pass
   * `createPeerExtensionSdk()` from `@zkp2p/sdk`, called in this (top) frame.
   * Only the calls Buy needs cross, and only a widget that trusts this origin
   * as first party uses it. Omitted: the frame opens Buy in a new tab instead.
   * A loader (`() => import("@zkp2p/sdk").then((sdk) => sdk.createPeerExtensionSdk())`)
   * keeps the SDK out of the page's bundle until the frame first asks; a
   * rejected load fails that call and is retried on the next.
   */
  peerExtension?: PeerExtensionHost | (() => Promise<PeerExtensionHost>);
  /**
   * Receive `diag:failure` events: coded, identifier-free reports of where a
   * flow failed or stalled (diag.ts). Default false: the frame is not asked
   * for them and the host drops any that arrive.
   */
  failureEvents?: boolean;
  /**
   * Which surface owns persistent wallet and account UI. Default `"widget"`.
   * `"host"` requires `onConnectRequest`.
   */
  walletUi?: WalletUi;
  /** Open the host's wallet UI when a hosted frame asks the user to connect. */
  onConnectRequest?: () => void;
  /** Reports bounded frame compatibility and wallet-ownership readiness. */
  /** Opt in to live navigation and receive distinct user selections from the frame. */
  onNavigationChange?: (navigation: TradeNavigation) => void;
  onStatusChange?: (status: XochiWidgetStatus) => void;
  /** Where the widget is served, an origin only. Default `https://widget.xochi.fi`. */
  origin?: string;
  /**
   * Opt in to overlay viewport bounds. Pass the host header if it can cover
   * the frame. `room: true` also lets a frame that reads it grow into the
   * visible space the page leaves empty below it (README "Overlay viewport"):
   * best effort, so opt in only for a page you have checked.
   */
  viewport?: { header?: HTMLElement; room?: boolean };
  listeners?: XochiWidgetListeners;
}

/**
 * The part of `@zkp2p/sdk`'s `PeerExtensionSdk` the bridge calls. Nothing else
 * of the extension is reachable from the frame.
 */
export interface PeerExtensionHost {
  isAvailable(): boolean;
  getState(): Promise<string>;
  getVersion(): Promise<string>;
  requestConnection(): Promise<boolean>;
  authenticate(params: PeerAuthenticate): void;
  /** The result is untrusted until `toPeerMetadata` rebuilds it. */
  onMetadataMessage(callback: (message: unknown) => void): () => void;
}

/** What `onCantonConnect` resolves with. */
export type CantonConnectOutcome =
  | {
      result: "connected";
      party: string;
      isCurrent?: () => boolean;
      verify?: () => Promise<boolean>;
    }
  | { result: Exclude<CantonConnectResult, "connected"> };

export interface XochiWidget {
  /** Reload the frame on new params. A no-op when they encode identically. */
  updateParams(params: EmbedParams): void;
  /** Apply a theme without reloading or changing wallet or trade state. */
  /** Apply a selection in place. False when the current frame cannot receive it. */
  updateNavigation(navigation: TradeNavigation): boolean;
  updateTheme(theme: EmbedTheme): void;
  /**
   * Share the host's country, language and display currency. The frame
   * follows them in place, without reloading, and keeps them across
   * `updateParams` reloads. Throws a TypeError for an unlisted value.
   */
  updatePreferences(preferences: Preferences): void;
  /** Attach, replace or (with null) detach the host wallet. */
  updateProvider(provider: Eip1193Provider | null, presentation?: { mobileMetaMask?: true }): void;
  /** Share a verified Canton MainNet party for recipient fill, or clear it. */
  updateCantonParty(
    party: string | null,
    isCurrent?: () => boolean,
    verify?: () => Promise<boolean>,
  ): void;
  /** Remove the frame and every listener. Idempotent. */
  destroy(): void;
}

/**
 * The widget origin as `URL.origin` spells it. https only, except http on a
 * loopback host for local development. Throws a TypeError for anything that is
 * not an origin (a path, query, fragment or credentials).
 */
export function normalizeWidgetOrigin(origin: string): string {
  return normalizeOrigin(origin, "widget origin");
}

/** The frame URL for `params` under `origin` (already normalized). */
export function embedUrl(origin: string, params: EmbedParams): string {
  return `${origin}${EMBED_PATH}${encodeEmbedParams(params)}`;
}

const PROVIDER_EVENTS = ["accountsChanged", "chainChanged", "disconnect"] as const;

function isRpcId(value: unknown): value is RpcId {
  return (
    (typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH) ||
    (typeof value === "number" && Number.isSafeInteger(value))
  );
}

function isTradeRef(value: unknown): value is string {
  return typeof value === "string" && TRADE_REF_PATTERN.test(value);
}

/**
 * A provider rejection as an EIP-1193 error object the frame can receive.
 * Total: a throwing accessor or a revoked Proxy yields the generic error.
 */
function toRpcError(err: unknown): RpcErrorObject {
  const internal = { code: RPC_ERROR.internal, message: "Internal error" };
  try {
    if (!isRecord(err)) return internal;
    const rawCode = err.code;
    const rawMessage = err.message;
    const code =
      typeof rawCode === "number" && Number.isSafeInteger(rawCode) ? rawCode : RPC_ERROR.internal;
    const message =
      typeof rawMessage === "string" && rawMessage !== ""
        ? truncate(rawMessage, MAX_ERROR_MESSAGE_LENGTH)
        : "Internal error";
    // Error `data` (revert details, ...) only as JSON within the size cap.
    const rawData = err.data;
    const data = rawData === undefined ? null : asJson(rawData);
    return data === null ? { code, message } : { code, message, data };
  } catch {
    return internal;
  }
}

/** The frame's event, rebuilt from validated fields only, or null when malformed. */
function toWidgetEvent(value: unknown): XochiWidgetEvent | null {
  if (!isRecord(value)) return null;
  if (value.name === "diag:failure") return toDiagFailureEvent(value);
  if (typeof value.name === "string" && value.name.startsWith("ramp:"))
    return toRampWidgetEvent(value);
  switch (value.name) {
    case "trade:started":
    case "trade:quoted":
    case "trade:signed":
    case "trade:submitted":
    case "trade:completed":
      return isTradeRef(value.tradeRef) ? { name: value.name, tradeRef: value.tradeRef } : null;
    case "trade:failed": {
      const { tradeRef, error } = value;
      if (!isTradeRef(tradeRef)) return null;
      if (typeof error !== "string" || error.length > MAX_ERROR_MESSAGE_LENGTH) return null;
      return { name: "trade:failed", tradeRef, error };
    }
    default:
      return null;
  }
}

/**
 * With `ground: "host"` the frame's page is transparent (README "Ground"), and
 * a browser paints an opaque canvas behind a framed document whose root
 * color-scheme differs from its iframe's. The frame keeps its root at
 * `normal` in every theme, so the iframe is pinned to `normal` too, whatever
 * the host page declares: the two always match, so the host page shows
 * through and a theme change never flips either side. Without it the
 * iframe's color-scheme is left as the host page sets it.
 */
function applyGround(iframe: HTMLIFrameElement, params: EmbedParams): void {
  if (params.ground === "host") iframe.style.colorScheme = "normal";
  else iframe.style.removeProperty("color-scheme");
}

/** Siblings `contentBelow` reads at most per report; past it, no room. */
const MAX_ROOM_SIBLINGS = 500;

/** Columns (px apart) and rows (px above the visible bottom) `pinnedBottom` probes. */
const PIN_PROBE_STEP = 32;
const PIN_PROBE_ROWS = [1, 24, 52, 80] as const;

/**
 * Where the host page's own content under `element` ends, in viewport px:
 * walking up to <html> (through a shadow root to its host), at each level the
 * lowest in-flow sibling laid out below the chain so far, then the parent's
 * bottom padding and border. Height the layout only stretches to fill (a
 * `min-height: 100vh` page) is not content and never counts: only what would
 * move down if the frame grew. Stops at `limit` (the visible bottom): past it
 * there is no room, whatever follows.
 */
function contentBelow(element: Element, bottom: number, limit: number): number {
  const view = element.ownerDocument.defaultView;
  if (view === null) return limit;
  const px = (value: string): number => Number.parseFloat(value) || 0;
  let end = bottom;
  let visited = 0;
  let current: Element = element;
  for (;;) {
    const root = current.getRootNode();
    const parent = current.parentElement ?? (root instanceof view.ShadowRoot ? root.host : null);
    if (parent === null) return end;
    end += px(view.getComputedStyle(current).marginBottom);
    for (let sibling = current.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
      // The early exit fires only once in-flow content reaches the limit;
      // out-of-flow siblings never move `end`, so they are counted and a page
      // with too many to read reports no room rather than a slow one.
      if (end >= limit || ++visited > MAX_ROOM_SIBLINGS) return limit;
      const style = view.getComputedStyle(sibling);
      if (style.display === "none" || style.position === "absolute" || style.position === "fixed")
        continue;
      const box = sibling.getBoundingClientRect();
      // Beside the chain (a row), not under it: it would not move down.
      if (box.top < bottom - 0.5) continue;
      end = Math.max(end, box.bottom + px(style.marginBottom));
    }
    const own = view.getComputedStyle(parent);
    end += px(own.paddingBottom) + px(own.borderBottomWidth);
    if (end >= limit) return end;
    current = parent;
  }
}

/**
 * The top of whatever the host pins over the bottom of its viewport (a fixed
 * or sticky bar, banner or launcher in its lower half), probed every
 * `PIN_PROBE_STEP` px across the frame's columns on the bottom row and a band
 * above it (`PIN_PROBE_ROWS`), into open shadow roots: the frame is not grown
 * under it. `visibleBottom` when nothing is found. Best effort: it cannot see
 * an element hit testing skips (`pointer-events: none`), a closed shadow
 * root, or anything above the band (README "Overlay viewport").
 */
function pinnedBottom(
  iframe: HTMLIFrameElement,
  rect: DOMRect,
  visibleTop: number,
  visibleBottom: number,
): number {
  const doc = iframe.ownerDocument;
  const view = doc.defaultView;
  if (view === null || typeof doc.elementsFromPoint !== "function") return visibleBottom;
  const half = visibleTop + (visibleBottom - visibleTop) / 2;
  let top = visibleBottom;
  /** A pinned ancestor of `hit` (crossing shadow roots), else null. */
  const pinned = (hit: Element): Element | null => {
    for (let node: Element | null = hit; node !== null; ) {
      if (node === iframe || node === doc.documentElement || node === doc.body) return null;
      const position = view.getComputedStyle(node).position;
      if (position === "fixed" || position === "sticky") return node;
      const root = node.getRootNode();
      node = node.parentElement ?? (root instanceof view.ShadowRoot ? root.host : null);
    }
    return null;
  };
  const probe = (scope: DocumentOrShadowRoot, x: number, y: number, depth: number): void => {
    for (const hit of scope.elementsFromPoint(x, y)) {
      // Into an open shadow root: its own fixed bar hit-tests as its host.
      if (hit.shadowRoot && depth < 4) probe(hit.shadowRoot, x, y, depth + 1);
      const node = pinned(hit);
      if (node === null) continue;
      // A bar in the viewport's lower half, not a full-page layer behind it.
      const box = node.getBoundingClientRect();
      if (box.top > half) top = Math.min(top, box.top);
    }
  };
  const columns: number[] = [];
  for (let x = rect.left + 1; x < rect.right - 1; x += PIN_PROBE_STEP) columns.push(x);
  columns.push(rect.right - 1);
  for (const row of PIN_PROBE_ROWS) {
    const y = visibleBottom - row;
    // Every row of the band, also over the frame and the content under it: a
    // bar there already covers the frame's foot, and must zero the room.
    if (y <= half) break;
    for (const x of columns) probe(doc, x, y, 0);
  }
  return top;
}

/**
 * Mount the widget frame as the last child of `container` and bridge
 * `provider` into it. Throws a TypeError for a bad origin or params before
 * touching the page.
 */
export function createXochiWidget(
  container: HTMLElement,
  options: XochiWidgetOptions,
): XochiWidget {
  const origin = normalizeWidgetOrigin(options.origin ?? DEFAULT_WIDGET_ORIGIN);
  let src = embedUrl(origin, options.params);
  let theme: EmbedTheme | null = options.params.theme ?? null;
  let preferences: Preferences | null = null;
  const walletUi = options.walletUi ?? "widget";
  if (walletUi !== "widget" && walletUi !== "host") {
    throw new TypeError('walletUi must be "widget" or "host"');
  }
  const onConnectRequest = options.onConnectRequest;
  if (walletUi === "host" && typeof onConnectRequest !== "function") {
    throw new TypeError('onConnectRequest must be a function when walletUi is "host"');
  }
  const onStatusChange = options.onStatusChange;
  if (onStatusChange !== undefined && typeof onStatusChange !== "function") {
    throw new TypeError("onStatusChange must be a function");
  }
  const listeners: XochiWidgetListeners = { ...options.listeners };
  const ownerWindow = container.ownerDocument.defaultView;
  if (ownerWindow === null) throw new TypeError("container is not in a document with a window");
  const host: Window = ownerWindow;
  const hostWindow: Window & typeof globalThis = ownerWindow;
  const iframe = container.ownerDocument.createElement("iframe");
  iframe.src = src;
  iframe.title = EMBED_FRAME.title;
  iframe.width = String(EMBED_FRAME.width);
  // A fixed-height frame (`height`) lays out at the iframe's height, so the
  // iframe starts at it; the frame's own resize reports then hold it there.
  iframe.height = String(options.params.height ?? EMBED_FRAME.height);
  iframe.allow = "clipboard-write";
  iframe.style.border = "0";
  iframe.style.maxWidth = "100%";
  iframe.hidden = walletUi === "host";
  let hostGround = options.params.ground === "host";
  /**
   * With `ground: "host"` the iframe stays invisible (laid out, so the page
   * does not move) from each load until the frame is ready. The frame marks
   * its document for the host's ground from its entry, which may run after
   * its stylesheet's first paint, and the ready handshake only comes once its
   * trading chunk runs, after that mark: so no paint of the frame's own ground
   * ever shows. A frame that never gets ready is shown as it is on the
   * failure. Only a veil set here is ever lifted: a `visibility` the host set
   * itself, with or without the opt-in, is left alone.
   */
  let veiled = false;
  const veil = (hidden: boolean): void => {
    if (hidden) {
      iframe.style.visibility = "hidden";
      veiled = true;
    } else if (veiled) {
      iframe.style.removeProperty("visibility");
      veiled = false;
    }
  };
  applyGround(iframe, options.params);
  veil(hostGround);

  let provider: Eip1193Provider | null = null;
  let mobileMetaMask = false;
  let cantonParty: string | null = null;
  let cantonGeneration = 0;
  let cantonNegotiated = false;
  let cantonConnectNegotiated = false;
  let cantonConnecting = false;
  const onCantonConnect = options.onCantonConnect;
  const peerExtension = options.peerExtension;
  if (
    peerExtension !== undefined &&
    !isRecord(peerExtension) &&
    typeof peerExtension !== "function"
  ) {
    throw new TypeError(
      "peerExtension must be what createPeerExtensionSdk() returns, or a loader of it",
    );
  }
  let peerLoad: Promise<PeerExtensionHost> | null = null;
  /** The extension, loading it once on first use. */
  function loadPeer(): Promise<PeerExtensionHost> {
    const source = peerExtension!;
    if (typeof source !== "function") return Promise.resolve(source);
    peerLoad ??= Promise.resolve()
      .then(source)
      .then((ext) => {
        if (!isRecord(ext)) throw new TypeError("the peerExtension loader returned no extension");
        return ext;
      })
      .catch((error: unknown) => {
        peerLoad = null;
        throw error;
      });
    return peerLoad;
  }
  let peerNegotiated = false;
  /** The extension's connect prompt in flight, if any; cleared on timeout or reload. */
  let peerConnecting: object | null = null;
  /** `xochi:peer` ids the host is running for the current document. */
  const peerInFlight = new Set<number>();
  /** The open capture: its platform and deadline, set by the frame's `authenticate`. */
  let peerCapture: { platform: string; until: number } | null = null;
  /** The extension subscription while the frame watches, with the epoch it serves. */
  let peerWatch: { epoch: number; stop: () => void } | null = null;
  let navigationNegotiated = false;
  let navigation: TradeNavigation | null = null;
  const onNavigationChange = options.onNavigationChange;
  let verifyCantonParty: (() => Promise<boolean>) | undefined;
  let cantonPartyIsCurrent: (() => boolean) | undefined;
  const autoConnect = options.autoConnect === true;
  let destroyed = false;
  /** The frame has acknowledged this host's protocol and wallet UI ownership. */
  let ready = false;
  const viewport = options.viewport;
  const visualViewport = viewport ? host.visualViewport : null;
  let viewportRequest: number | null = null;
  let reportedInsets: { top: number; bottom: number; room?: number } | null = null;
  /** The frame reads `room` on `xochi:viewport` (it acknowledged `viewportRoom`). */
  let viewportRoomNegotiated = false;
  /** The host opted in to room (`viewport: { room: true }`); otherwise it is never offered. */
  const roomOptIn = options.viewport?.room === true;
  /** A compatible frame announced itself and is awaiting the ownership acknowledgement. */
  let handshakeStarted = false;
  let failed = false;
  let readyTimer: number | null = null;
  /** Bumped on every frame (re)load, so an answer never reaches a later document. */
  let session = 0;
  /** Bumped for every load/ready handshake; acknowledgements must echo it. */
  let handshakeId = 0;
  /** Bumped on provider replacement, so the prior wallet can no longer answer the frame. */
  let authority = 0;
  /** Request ids in flight for the current session and provider authority. */
  const pending = new Set<RpcId>();
  /**
   * Wallet requests still unsettled at the current provider authority. A frame
   * reload keeps those slots occupied; replacing the provider invalidates and
   * frees them because its answers can no longer cross the bridge.
   */
  let inFlight = 0;
  /**
   * The frame has connected the host wallet this session: it asked for accounts
   * itself (`eth_requestAccounts` / `eth_accounts`) and got some, or the host
   * opted into `autoConnect`. Until then provider events are not forwarded, so a
   * frame the user never connected learns no accounts or chain from the host.
   */
  let connected = autoConnect;

  function reportStatus(status: XochiWidgetStatus): void {
    if (!destroyed) onStatusChange?.(status);
  }

  function clearReadyTimer(): void {
    if (readyTimer === null) return;
    host.clearTimeout(readyTimer);
    readyTimer = null;
  }

  function failReady(
    code: Extract<XochiWidgetStatus, { state: "error" }>["code"],
    message: string,
  ): void {
    if (destroyed || failed || ready) return;
    failed = true;
    handshakeStarted = false;
    clearReadyTimer();
    if (walletUi === "host") iframe.hidden = true;
    veil(false);
    reportStatus({ state: "error", code, message });
  }

  function armReadyTimer(): void {
    clearReadyTimer();
    readyTimer = host.setTimeout(() => {
      failReady("timeout", "The trade widget did not become ready. Retry.");
    }, WIDGET_READY_TIMEOUT_MS);
  }

  function beginLoading(notify = true): void {
    ready = false;
    reportedInsets = null;
    viewportRoomNegotiated = false;
    unwatchPage();
    cantonNegotiated = false;
    cantonConnectNegotiated = false;
    stopPeer();
    navigationNegotiated = false;
    handshakeStarted = false;
    failed = false;
    if (walletUi === "host") iframe.hidden = true;
    veil(hostGround);
    if (notify) reportStatus({ state: "loading" });
    armReadyTimer();
  }

  const onFrameError = (): void => {
    failReady("load-error", "The trade widget could not be loaded. Retry.");
  };

  const onFrameLoad = (): void => {
    const notifyLoading = ready || handshakeStarted;
    session += 1;
    handshakeId += 1;
    pending.clear();
    connected = autoConnect;
    beginLoading(notifyLoading);
    handshakeStarted = true;
    postProvider();
  };

  /** Post to the frame, naming the widget origin as the only acceptable recipient. */
  function post(message: HostMessage): void {
    iframe.contentWindow?.postMessage(message, origin);
  }

  function scheduleViewport(): void {
    if (!viewport || !ready || destroyed || viewportRequest !== null) return;
    viewportRequest = host.requestAnimationFrame(() => {
      viewportRequest = null;
      if (!ready || destroyed) return;
      const rect = iframe.getBoundingClientRect();
      const height = iframe.clientHeight;
      if (rect.height <= 0 || !height) return;
      const scale = height / rect.height;
      const visibleTop = visualViewport?.offsetTop ?? 0;
      const visibleBottom = visibleTop + (visualViewport?.height ?? host.innerHeight);
      const headerBottom = viewport.header?.getBoundingClientRect().bottom ?? visibleTop;
      const top = Math.min(
        height,
        Math.max(0, Math.ceil((Math.max(visibleTop, headerBottom) - rect.top) * scale)),
      );
      const bottom = Math.min(
        height - top,
        Math.max(0, Math.ceil((rect.bottom - visibleBottom) * scale)),
      );
      // The visible space below the frame that the page leaves empty, for a
      // frame that reads it: it may grow into that space while an overlay
      // needs it. Measured below the page's own content under the frame
      // (`contentBelow`), so that content stays on screen and the page never
      // becomes scrollable because the frame grew.
      // A bar the host pins at its viewport's foot (fixed or sticky) is not
      // room either (`pinnedBottom`).
      // The content walk goes first: when the page's content already reaches
      // the fold there is no room, and nothing needs probing.
      let room: number | undefined;
      if (viewportRoomNegotiated) {
        const contentEnd = contentBelow(iframe, rect.bottom, visibleBottom);
        const roomBottom =
          contentEnd >= visibleBottom
            ? visibleBottom
            : pinnedBottom(iframe, rect, visibleTop, visibleBottom);
        room = Math.min(
          MAX_FRAME_HEIGHT,
          Math.max(0, Math.floor((roomBottom - contentEnd) * scale)),
        );
      }
      if (
        reportedInsets?.top === top &&
        reportedInsets.bottom === bottom &&
        reportedInsets.room === room
      )
        return;
      reportedInsets = { top, bottom, ...(room === undefined ? {} : { room }) };
      post({ type: MESSAGE.viewport, handshakeId, ...reportedInsets });
    });
  }

  /**
   * While room is negotiated, the page's own layout changing (content added
   * or removed below the frame, a fixed bar or banner added to <body>) changes
   * the room: report it again. Armed only then, so a host that has not opted
   * in, or a frame that does not read room, is watched exactly as before.
   */
  let pageObservers: { resize: ResizeObserver | null; mutation: MutationObserver | null } | null =
    null;
  function watchPage(): void {
    const body = host.document.body;
    if (pageObservers !== null || !body) return;
    const resize =
      typeof hostWindow.ResizeObserver === "function"
        ? new hostWindow.ResizeObserver(scheduleViewport)
        : null;
    const mutation =
      typeof hostWindow.MutationObserver === "function"
        ? new hostWindow.MutationObserver(scheduleViewport)
        : null;
    resize?.observe(body);
    mutation?.observe(body, { childList: true });
    pageObservers = { resize, mutation };
  }
  function unwatchPage(): void {
    pageObservers?.resize?.disconnect();
    pageObservers?.mutation?.disconnect();
    pageObservers = null;
  }

  function postProvider(available = provider !== null): void {
    post({
      type: MESSAGE.provider,
      protocolVersion: WIDGET_PROTOCOL_VERSION,
      handshakeId,
      available,
      autoConnect,
      walletUi,
      ...(available && walletUi === "host" && mobileMetaMask ? { mobileMetaMask: true } : {}),
      ...(options.cantonRecipients && walletUi === "host" ? { cantonRecipients: true } : {}),
      ...(options.cantonRecipients && walletUi === "host" && onCantonConnect
        ? { cantonConnect: true }
        : {}),
      ...(peerExtension ? { peerExtension: true } : {}),
      ...(onNavigationChange ? { navigation: true } : {}),
      ...(options.failureEvents === true ? { failureEvents: true } : {}),
      ...(roomOptIn ? { viewportRoom: true } : {}),
    });
  }

  function postCantonParty(): void {
    if (cantonPartyIsCurrent?.() === false) cantonParty = null;
    post({
      type: MESSAGE.cantonParty,
      party: cantonParty,
      generation: cantonGeneration,
      handshakeId,
    });
  }

  function postTheme(): void {
    if (theme !== null) post({ type: MESSAGE.theme, theme });
  }

  function postPreferences(): void {
    if (preferences !== null) post({ type: MESSAGE.preferences, preferences: { ...preferences } });
  }

  function reply(id: RpcId, outcome: { result: unknown } | { error: RpcErrorObject }): void {
    try {
      post({ type: MESSAGE.rpcResult, id, ...outcome });
    } catch {
      // The provider's result could not be structured-cloned.
      post({
        type: MESSAGE.rpcResult,
        id,
        error: { code: RPC_ERROR.internal, message: "The wallet's answer could not be sent" },
      });
    }
  }

  function clearMobileMetaMask(): void {
    if (!mobileMetaMask) return;
    mobileMetaMask = false;
    // A provider packet may already be in the frame. If the event cannot be
    // forwarded yet, refresh just the presentation without disclosing accounts.
    if (!destroyed && (ready || handshakeStarted) && (!ready || !connected)) postProvider();
  }

  const providerHandlers: Record<(typeof PROVIDER_EVENTS)[number], (arg: unknown) => void> = {
    accountsChanged: (accounts) => {
      if (!Array.isArray(accounts) || !accounts.every((a) => typeof a === "string")) return;
      clearMobileMetaMask();
      if (!ready || destroyed || !connected) return;
      post({ type: MESSAGE.providerEvent, event: "accountsChanged", data: [...accounts] });
    },
    chainChanged: (chainId) => {
      if (!ready || destroyed || !connected || typeof chainId !== "string") return;
      post({ type: MESSAGE.providerEvent, event: "chainChanged", data: chainId });
    },
    disconnect: (error) => {
      clearMobileMetaMask();
      if (!ready || destroyed || !connected) return;
      post({ type: MESSAGE.providerEvent, event: "disconnect", data: toRpcError(error) });
    },
  };

  function attach(next: Eip1193Provider | null): void {
    if (provider !== null && typeof provider.removeListener === "function") {
      for (const name of PROVIDER_EVENTS) provider.removeListener(name, providerHandlers[name]);
    }
    provider = next;
    if (provider !== null && typeof provider.on === "function") {
      for (const name of PROVIDER_EVENTS) provider.on(name, providerHandlers[name]);
    }
  }

  function handleRpc(raw: Record<string, unknown>, message: unknown): void {
    const id = raw.id;
    if (!isRpcId(id) || pending.has(id)) return;
    if (!isRecord(message)) {
      reply(id, {
        error: {
          code: RPC_ERROR.invalidRequest,
          message: `Request is not JSON or exceeds ${MAX_MESSAGE_LENGTH} characters`,
        },
      });
      return;
    }
    const { method, params } = message;
    if (
      typeof method !== "string" ||
      !(ALLOWED_RPC_METHODS as readonly string[]).includes(method)
    ) {
      const name = typeof method === "string" ? truncate(method, 64) : typeof method;
      reply(id, {
        error: { code: RPC_ERROR.unsupportedMethod, message: `Unsupported method: ${name}` },
      });
      return;
    }
    if (params !== undefined && !Array.isArray(params) && !isRecord(params)) {
      reply(id, {
        error: { code: RPC_ERROR.invalidParams, message: "params must be an array or an object" },
      });
      return;
    }
    if (provider === null) {
      reply(id, {
        error: { code: RPC_ERROR.disconnected, message: "No wallet is attached to the widget" },
      });
      return;
    }
    if (inFlight >= MAX_PENDING_RPC) {
      reply(id, {
        error: {
          code: RPC_ERROR.limitExceeded,
          message: `More than ${MAX_PENDING_RPC} wallet requests in flight`,
        },
      });
      return;
    }
    // Capture both the document and wallet authority. A later frame or provider
    // must never receive this wallet's answer.
    const wallet = provider;
    const requestSession = session;
    const requestAuthority = authority;
    pending.add(id);
    inFlight += 1;
    const args = params === undefined ? { method } : { method, params };
    Promise.resolve()
      .then(() => wallet.request(args))
      .then(
        (result): { result: unknown } | { error: RpcErrorObject } => ({ result }),
        (err: unknown) => ({ error: toRpcError(err) }),
      )
      .catch((): { error: RpcErrorObject } => ({
        error: { code: RPC_ERROR.internal, message: "Internal error" },
      }))
      .then((outcome) => {
        if (destroyed || requestAuthority !== authority) return;
        inFlight -= 1;
        if (requestSession !== session) return;
        pending.delete(id);
        try {
          if (
            (method === "eth_requestAccounts" || method === "eth_accounts") &&
            "result" in outcome &&
            Array.isArray(outcome.result) &&
            outcome.result.length > 0
          ) {
            connected = true;
          }
        } catch {
          // A revoked Proxy result: not a connect signal.
        }
        reply(id, outcome);
      });
  }

  function stopPeer(): void {
    peerNegotiated = false;
    peerConnecting = null;
    peerInFlight.clear();
    peerCapture = null;
    peerWatch?.stop();
    peerWatch = null;
  }

  /** A late `peer#initialized` in this frame, bounded: the extension injects after load. */
  function peerInitialized(ext: PeerExtensionHost): Promise<void> {
    if (ext.isAvailable()) return Promise.resolve();
    return new Promise((resolve) => {
      const check = (): void => {
        if (ext.isAvailable()) finish();
      };
      const finish = (): void => {
        host.clearTimeout(timer);
        host.removeEventListener("peer#initialized", check);
        resolve();
      };
      const timer = host.setTimeout(finish, PEER_INIT_WAIT_MS);
      host.addEventListener("peer#initialized", check);
    });
  }

  /** Run one checked call. Rejections carry only the bridge's own code and text. */
  async function callPeer(
    ext: PeerExtensionHost,
    method: PeerExtensionMethod,
    params: unknown,
    epoch: number,
  ): Promise<unknown> {
    const invalid = { code: RPC_ERROR.invalidParams, message: "Invalid Peer request" };
    const busy = { code: RPC_ERROR.limitExceeded, message: "A Peer capture is already open" };
    if (method !== "authenticate" && params !== undefined) throw invalid;
    switch (method) {
      case "getState": {
        await peerInitialized(ext);
        const state = await ext.getState();
        if (!PEER_EXTENSION_STATES.some((known) => known === state)) throw new Error("state");
        return state;
      }
      case "getVersion": {
        const version = await ext.getVersion();
        if (typeof version !== "string" || version.length > 64) throw new Error("version");
        return version;
      }
      case "requestConnection": {
        // One extension prompt at a time, bounded: a prompt that never settles
        // must not refuse every later connect until the host page reloads.
        if (peerConnecting !== null) return false;
        const prompt = {};
        peerConnecting = prompt;
        let timer: number | undefined;
        try {
          return await Promise.race([
            Promise.resolve()
              .then(() => ext.requestConnection())
              .then((approved) => approved === true),
            new Promise<boolean>((resolve) => {
              timer = host.setTimeout(() => resolve(false), PEER_CONNECT_TIMEOUT_MS);
            }),
          ]);
        } finally {
          host.clearTimeout(timer);
          if (peerConnecting === prompt) peerConnecting = null;
        }
      }
      case "authenticate": {
        const request = toPeerAuthenticate(params);
        if (request === null) throw invalid;
        // One open capture at a time: a frame cannot stack extension flows.
        if (peerCapture !== null && Date.now() <= peerCapture.until) throw busy;
        const windowMs =
          request.actionType === `transfer_${request.platform}`
            ? PEER_CAPTURE_WINDOW_MS
            : PEER_ENROLL_CAPTURE_WINDOW_MS;
        peerCapture = { platform: request.platform, until: Date.now() + windowMs };
        ext.authenticate(request);
        return null;
      }
      case "watchMetadata": {
        if (peerWatch !== null) return null;
        const unsubscribe = ext.onMetadataMessage((value) => {
          // Only the open capture's result, for its platform, to this document.
          const capture = peerCapture;
          if (!peerNegotiated || epoch !== handshakeId || capture === null) return;
          if (Date.now() > capture.until) return;
          const metadata = toPeerMetadata(value);
          if (metadata === null || metadata.platform !== capture.platform) return;
          try {
            post({ type: MESSAGE.peerMetadata, handshakeId: epoch, message: metadata });
          } catch {
            // Not cloneable: dropped; the frame's capture times out.
          }
        });
        peerWatch = { epoch, stop: unsubscribe };
        return null;
      }
      case "unwatchMetadata":
        peerWatch?.stop();
        peerWatch = null;
        peerCapture = null;
        return null;
    }
  }

  function handlePeer(raw: Record<string, unknown>, message: unknown): void {
    if (
      !ready ||
      !peerNegotiated ||
      peerExtension === undefined ||
      !isRecord(message) ||
      typeof message.id !== "number" ||
      !Number.isSafeInteger(message.id) ||
      message.handshakeId !== handshakeId ||
      Object.keys(raw).length !== ("params" in raw ? 5 : 4)
    )
      return;
    const { id, method, params } = message;
    if (peerInFlight.has(id)) return;
    const epoch = handshakeId;
    const answer = (outcome: { result: unknown } | { error: RpcErrorObject }): void => {
      if (!destroyed && ready && peerNegotiated && epoch === handshakeId) reply(id, outcome);
    };
    if (peerInFlight.size >= MAX_PEER_IN_FLIGHT) {
      answer({
        error: {
          code: RPC_ERROR.limitExceeded,
          message: `More than ${MAX_PEER_IN_FLIGHT} Peer requests in flight`,
        },
      });
      return;
    }
    if (!isPeerExtensionMethod(method)) {
      const name = typeof method === "string" ? truncate(method, 64) : typeof method;
      answer({
        error: { code: RPC_ERROR.unsupportedMethod, message: `Unsupported method: ${name}` },
      });
      return;
    }
    peerInFlight.add(id);
    void Promise.resolve()
      .then(loadPeer)
      .then((loaded) => callPeer(loaded, method, params, epoch))
      .then(
        (result) => ({ result }),
        (err: unknown) => ({
          // Only the bridge's own codes and text; never the extension's.
          error:
            isRecord(err) && err.code === RPC_ERROR.invalidParams
              ? { code: RPC_ERROR.invalidParams, message: "Invalid Peer request" }
              : isRecord(err) && err.code === RPC_ERROR.limitExceeded
                ? { code: RPC_ERROR.limitExceeded, message: "A Peer capture is already open" }
                : { code: RPC_ERROR.internal, message: "Peer extension request failed" },
        }),
      )
      .then((outcome) => {
        if (epoch === handshakeId) peerInFlight.delete(id);
        answer(outcome);
      });
  }

  function emit(event: XochiWidgetEvent): void {
    switch (event.name) {
      case "ramp:started":
        listeners["ramp:started"]?.(event);
        return;
      case "ramp:status":
        listeners["ramp:status"]?.(event);
        return;
      case "ramp:terminal":
        listeners["ramp:terminal"]?.(event);
        return;
      case "ramp:recovery-required":
        listeners["ramp:recovery-required"]?.(event);
        return;
      case "trade:started":
        listeners["trade:started"]?.(event);
        return;
      case "trade:quoted":
        listeners["trade:quoted"]?.(event);
        return;
      case "trade:signed":
        listeners["trade:signed"]?.(event);
        return;
      case "trade:submitted":
        listeners["trade:submitted"]?.(event);
        return;
      case "trade:completed":
        listeners["trade:completed"]?.(event);
        return;
      case "trade:failed":
        listeners["trade:failed"]?.(event);
        return;
      case "diag:failure":
        if (options.failureEvents === true) listeners["diag:failure"]?.(event);
        return;
    }
  }

  function onMessage(event: MessageEvent): void {
    if (destroyed) return;
    if (event.source === null || event.source !== iframe.contentWindow) return;
    if (event.origin !== origin) return;
    const raw: unknown = event.data;
    if (!isRecord(raw) || typeof raw.type !== "string") return;
    const message = asJson(raw);
    if (failed) return;

    switch (raw.type) {
      case MESSAGE.ready: {
        const notifyLoading = ready || handshakeStarted;
        session += 1;
        handshakeId += 1;
        pending.clear();
        connected = autoConnect;
        beginLoading(notifyLoading);
        if (
          !isRecord(message) ||
          message.protocolVersion !== WIDGET_PROTOCOL_VERSION ||
          Object.keys(raw).length !== 2
        ) {
          failReady("protocol-mismatch", "The trade widget version is incompatible. Retry.");
          return;
        }
        handshakeStarted = true;
        postProvider();
        return;
      }
      case MESSAGE.providerAck:
        if (!handshakeStarted || !isRecord(message)) return;
        if (
          message.protocolVersion !== WIDGET_PROTOCOL_VERSION ||
          typeof message.handshakeId !== "number" ||
          !Number.isSafeInteger(message.handshakeId) ||
          message.handshakeId < 0 ||
          (message.cantonConnect === true && message.cantonRecipients !== true) ||
          (message.viewportRoom === true && !roomOptIn) ||
          (message.peerExtension === true && !peerExtension) ||
          Object.keys(raw).length !==
            4 +
              Number(message.cantonRecipients === true) +
              Number(message.cantonConnect === true) +
              Number(message.navigation === true) +
              Number(message.peerExtension === true) +
              Number(message.viewportRoom === true)
        ) {
          failReady("protocol-mismatch", "The trade widget version is incompatible. Retry.");
          return;
        }
        if (message.handshakeId < handshakeId) return;
        if (message.handshakeId !== handshakeId) {
          failReady("protocol-mismatch", "The trade widget version is incompatible. Retry.");
          return;
        }
        if (message.walletUi !== walletUi) {
          failReady(
            "wallet-ui-mismatch",
            "The trade widget could not confirm wallet ownership. Retry.",
          );
          return;
        }
        handshakeStarted = false;
        ready = true;
        clearReadyTimer();
        iframe.hidden = false;
        veil(false);
        viewportRoomNegotiated = roomOptIn && message.viewportRoom === true;
        if (viewportRoomNegotiated) watchPage();
        scheduleViewport();
        postTheme();
        postPreferences();
        cantonNegotiated =
          options.cantonRecipients === true &&
          walletUi === "host" &&
          message.cantonRecipients === true;
        cantonConnectNegotiated =
          cantonNegotiated && onCantonConnect !== undefined && message.cantonConnect === true;
        if (cantonNegotiated) postCantonParty();
        peerNegotiated = peerExtension !== undefined && message.peerExtension === true;
        navigationNegotiated = onNavigationChange !== undefined && message.navigation === true;
        if (navigationNegotiated && navigation) {
          post({ type: MESSAGE.navigation, handshakeId, navigation });
        }
        reportStatus({
          state: "ready",
          protocolVersion: WIDGET_PROTOCOL_VERSION,
          walletUi,
          ...(cantonNegotiated ? { cantonRecipients: true } : {}),
        });
        return;
      case MESSAGE.navigationChange: {
        if (
          !ready ||
          !navigationNegotiated ||
          !isRecord(message) ||
          message.handshakeId !== handshakeId ||
          Object.keys(raw).length !== 3
        )
          return;
        const next = parseTradeNavigation(message.navigation);
        if (!next || sameTradeNavigation(next, navigation)) return;
        navigation = next;
        onNavigationChange?.({ ...next });
        return;
      }
      case MESSAGE.cantonVerify: {
        if (
          !ready ||
          !cantonNegotiated ||
          !isRecord(message) ||
          typeof message.id !== "number" ||
          !Number.isSafeInteger(message.id)
        )
          return;
        const { id, generation, handshakeId: epoch } = message;
        const current = () =>
          !destroyed &&
          ready &&
          epoch === handshakeId &&
          generation === cantonGeneration &&
          cantonParty !== null &&
          cantonPartyIsCurrent?.() === true;
        const verifier = verifyCantonParty;
        if (!current() || !verifier) {
          post({ type: MESSAGE.rpcResult, id, result: false });
          return;
        }
        const reply = (verified: boolean) => {
          if (!destroyed && epoch === handshakeId) {
            post({ type: MESSAGE.rpcResult, id, result: verified && current() });
          }
        };
        void Promise.resolve()
          .then(verifier)
          .then(reply, () => reply(false));
        return;
      }
      case MESSAGE.cantonConnect: {
        if (
          !ready ||
          !cantonConnectNegotiated ||
          !onCantonConnect ||
          !isRecord(message) ||
          Object.keys(raw).length !== 3 ||
          typeof message.id !== "number" ||
          !Number.isSafeInteger(message.id) ||
          message.handshakeId !== handshakeId
        )
          return;
        const { id } = message;
        const epoch = handshakeId;
        const answer = (result: CantonConnectResult) => {
          if (!destroyed && ready && epoch === handshakeId) {
            post({ type: MESSAGE.rpcResult, id, result });
          }
        };
        // One wallet prompt at a time; the frame shows its own busy state.
        if (cantonConnecting) {
          answer("failed");
          return;
        }
        cantonConnecting = true;
        void Promise.resolve()
          .then(onCantonConnect)
          .then(
            (outcome): CantonConnectResult => {
              if (outcome.result !== "connected") return outcome.result;
              if (destroyed) return "failed";
              api.updateCantonParty(outcome.party, outcome.isCurrent, outcome.verify);
              return "connected";
            },
            (): CantonConnectResult => "failed",
          )
          .then(answer)
          .finally(() => {
            cantonConnecting = false;
          });
        return;
      }
      case MESSAGE.peer:
        handlePeer(raw, message);
        return;
      case MESSAGE.rpc:
        if (walletUi === "host" && !ready) return;
        handleRpc(raw, message);
        return;
      case MESSAGE.connectRequest:
        if (!ready || walletUi !== "host" || !isRecord(message)) return;
        if (Object.keys(raw).length !== 1) return;
        onConnectRequest?.();
        return;
      case MESSAGE.resize: {
        if ((walletUi === "host" && !ready) || !isRecord(message)) return;
        const { height } = message;
        if (typeof height !== "number" || !Number.isFinite(height)) return;
        if (height <= 0 || height > MAX_FRAME_HEIGHT) return;
        iframe.style.height = `${Math.ceil(height)}px`;
        scheduleViewport();
        return;
      }
      case MESSAGE.event: {
        if ((walletUi === "host" && !ready) || !isRecord(message)) return;
        const widgetEvent = toWidgetEvent(message.event);
        if (widgetEvent !== null && (ready || widgetEvent.name !== "trade:signed")) {
          emit(widgetEvent);
        }
        return;
      }
    }
  }

  attach(options.provider ?? null);
  iframe.addEventListener("error", onFrameError);
  iframe.addEventListener("load", onFrameLoad);
  host.addEventListener("message", onMessage);
  container.appendChild(iframe);
  const viewportObserver =
    viewport && typeof ownerWindow.ResizeObserver === "function"
      ? new ownerWindow.ResizeObserver(scheduleViewport)
      : null;
  if (viewport) {
    host.addEventListener("scroll", scheduleViewport, { capture: true, passive: true });
    host.addEventListener("resize", scheduleViewport);
    visualViewport?.addEventListener("scroll", scheduleViewport);
    visualViewport?.addEventListener("resize", scheduleViewport);
    viewportObserver?.observe(iframe);
    if (viewport.header) viewportObserver?.observe(viewport.header);
  }
  armReadyTimer();
  host.queueMicrotask(() => reportStatus({ state: "loading" }));

  const api: XochiWidget = {
    updateParams(params) {
      if (destroyed) throw new Error("the Xochi widget was destroyed");
      const next = embedUrl(origin, params);
      if (next === src) return;
      src = next;
      navigation = null;
      theme = params.theme ?? null;
      session += 1;
      pending.clear();
      connected = autoConnect;
      iframe.height = String(params.height ?? EMBED_FRAME.height);
      // The style height an earlier document reported would override it.
      if (params.height !== undefined) iframe.style.height = `${params.height}px`;
      hostGround = params.ground === "host";
      applyGround(iframe, params);
      beginLoading();
      iframe.src = next;
    },
    updateNavigation(request) {
      if (destroyed || !ready || !navigationNegotiated) return false;
      const next = parseTradeNavigation(request);
      if (!next) return false;
      navigation = next;
      post({ type: MESSAGE.navigation, handshakeId, navigation: next });
      return true;
    },
    updateTheme(next) {
      if (destroyed) throw new Error("the Xochi widget was destroyed");
      if (!EMBED_THEMES.includes(next)) {
        throw new TypeError(`theme must be one of ${EMBED_THEMES.join(", ")}`);
      }
      if (next === theme) return;
      theme = next;
      if (ready) postTheme();
    },
    updatePreferences(next) {
      if (destroyed) throw new Error("the Xochi widget was destroyed");
      const valid = parsePreferences(next);
      if (
        valid.country === undefined ||
        valid.locale === undefined ||
        valid.currency === undefined
      ) {
        throw new TypeError(
          "preferences must carry a listed country, locale and currency (PREFERENCE_*)",
        );
      }
      const { country, locale, currency } = valid;
      if (
        preferences?.country === country &&
        preferences.locale === locale &&
        preferences.currency === currency
      )
        return;
      preferences = { country, locale, currency };
      if (ready) postPreferences();
    },
    updateProvider(next, presentation) {
      if (destroyed) throw new Error("the Xochi widget was destroyed");
      if (next === provider) return;
      const replacing = provider !== null && next !== null;
      if (replacing && (ready || handshakeStarted)) postProvider(false);
      authority += 1;
      session += 1;
      pending.clear();
      inFlight = 0;
      connected = autoConnect;
      mobileMetaMask =
        walletUi === "host" && next !== null && presentation?.mobileMetaMask === true;
      attach(next);
      if (ready || handshakeStarted) postProvider();
    },
    updateCantonParty(party, isCurrent, verify) {
      if (destroyed) throw new Error("the Xochi widget was destroyed");
      if (
        walletUi !== "host" ||
        (cantonParty === party &&
          cantonPartyIsCurrent === isCurrent &&
          verifyCantonParty === verify)
      )
        return;
      cantonGeneration += 1;
      cantonParty = party;
      cantonPartyIsCurrent = isCurrent;
      verifyCantonParty = verify;
      if (ready && cantonNegotiated) postCantonParty();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearReadyTimer();
      iframe.removeEventListener("error", onFrameError);
      iframe.removeEventListener("load", onFrameLoad);
      host.removeEventListener("message", onMessage);
      if (viewport) {
        host.removeEventListener("scroll", scheduleViewport, true);
        host.removeEventListener("resize", scheduleViewport);
        visualViewport?.removeEventListener("scroll", scheduleViewport);
        visualViewport?.removeEventListener("resize", scheduleViewport);
        viewportObserver?.disconnect();
        unwatchPage();
        if (viewportRequest !== null) host.cancelAnimationFrame(viewportRequest);
      }
      attach(null);
      stopPeer();
      pending.clear();
      iframe.remove();
    },
  };
  return api;
}

export interface XochiRampWidgetOptions extends Omit<XochiWidgetOptions, "params" | "listeners"> {
  readonly direction?: RampDirection;
  readonly listeners?: XochiWidgetListeners;
}

/** Open Trade in Buy or Cash out mode. */
export function createXochiRampWidget(
  container: HTMLElement,
  options?: XochiRampWidgetOptions,
): XochiWidget {
  const { direction = "onramp", ...rest } = options ?? {};
  if (direction !== "onramp" && direction !== "offramp")
    throw new TypeError("unknown ramp direction");
  return createXochiWidget(container, {
    ...rest,
    params: { initialTab: "trade", initialMode: direction },
  });
}
