import type { TradeNavigation } from "./navigation.js";
/**
 * The postMessage protocol between a host page and the Xochi widget frame.
 *
 * Every message is a plain JSON object with a `type` starting `xochi:`. The
 * host side is `createXochiWidget` (widget.ts); the frame side is
 * `connectToHost` (frame.ts).
 *
 *   frame -> host   xochi:ready            the frame loaded and listens
 *                   xochi:provider:ack     ownership was applied for protocol v1
 *                   xochi:rpc              an EIP-1193 request for the host wallet
 *                   xochi:connect:request  ask the host to open its wallet UI
 *                   xochi:canton-connect   ask a first-party host to connect its
 *                                          Canton wallet; answered by xochi:rpc:result
 *                   xochi:peer             a Peer extension call (peer.ts) to a host
 *                                          that lent it; answered by xochi:rpc:result
 *                   xochi:resize           the frame's content height, in CSS px
 *                   xochi:event            a trade lifecycle event, or a coded
 *                                          failure (`diag:failure`) when asked
 *   host -> frame   xochi:provider         wallet availability, connection policy,
 *                                          wallet UI ownership and protocol version
 *                   xochi:rpc:result       the answer to one xochi:rpc, by id
 *                   xochi:provider:event   accountsChanged / chainChanged / disconnect
 *                   xochi:canton-party     verified recipient from a first-party host
 *                   xochi:peer:metadata    an open Peer capture's result (peer.ts)
 *                   xochi:theme            runtime theme, independent of wallet state
 *                   xochi:preferences      the host's country, language and currency
 *                   xochi:viewport         visible vertical insets within the frame
 */

import type { DiagFailureEvent } from "./diag.js";
import type { PeerExtensionMethod, PeerMetadata } from "./peer.js";
import type { EmbedTheme } from "./params.js";
import type { Preferences } from "./preferences.js";

/** Where the widget is served. */
export const DEFAULT_WIDGET_ORIGIN = "https://widget.xochi.fi";

/** The frame's path under the widget origin. */
export const EMBED_PATH = "/embed";

/** The frame's initial size and accessible name (the configurator's snippet uses the same). */
export const EMBED_FRAME = { width: 460, height: 760, title: "Xochi swap" } as const;

/** Current host/frame handshake version. Ownership acknowledgement was added in v1. */
export const WIDGET_PROTOCOL_VERSION = 1 as const;
/** The message `type` strings. */
export const MESSAGE = {
  ready: "xochi:ready",
  navigation: "xochi:navigation",
  navigationChange: "xochi:navigation:change",
  providerAck: "xochi:provider:ack",
  rpc: "xochi:rpc",
  connectRequest: "xochi:connect:request",
  resize: "xochi:resize",
  event: "xochi:event",
  provider: "xochi:provider",
  theme: "xochi:theme",
  preferences: "xochi:preferences",
  viewport: "xochi:viewport",
  cantonParty: "xochi:canton-party",
  cantonVerify: "xochi:canton-verify",
  cantonConnect: "xochi:canton-connect",
  peer: "xochi:peer",
  peerMetadata: "xochi:peer:metadata",
  rpcResult: "xochi:rpc:result",
  providerEvent: "xochi:provider:event",
} as const;

/**
 * The wallet methods the frame may call through the host's provider. Anything
 * else is refused with 4200 before the provider sees it.
 *
 * This is what the widget's wallet stack (wagmi's injected connector + viem's
 * wallet actions) sends for the calls the widget makes: connect, read account
 * and chain, switch chain (adding it when the wallet answers 4902), sign typed
 * data (pull authorizations), personal_sign (wallet session, stealth key
 * derivation) and send a transaction (Permit2 approve, WETH wrap, ERC-6538
 * registration), and the EIP-5792 batch trio: `wallet_getCapabilities` (does
 * the wallet batch atomically on this chain), `wallet_sendCalls` (one prompt
 * for an approval and the call that spends it) and `wallet_getCallsStatus`
 * (the batch's receipts). The batch's calls still prompt like the
 * transactions they replace; the widget falls back to separate prompts when
 * the wallet does not batch. Chain READS go through the widget's own RPC transports, never
 * the wallet. wagmi also tries `wallet_requestPermissions` on connect and
 * `wallet_revokePermissions` on disconnect and tolerates a refusal of either,
 * and viem retries a failed `eth_sendTransaction` as `wallet_sendTransaction`
 * only for wallets that do not support the former; all three stay refused.
 */
export const ALLOWED_RPC_METHODS = [
  "eth_requestAccounts",
  "eth_accounts",
  "eth_chainId",
  "wallet_switchEthereumChain",
  "wallet_addEthereumChain",
  "eth_signTypedData_v4",
  "personal_sign",
  "eth_sendTransaction",
  "wallet_getCapabilities",
  "wallet_sendCalls",
  "wallet_getCallsStatus",
] as const;

export type AllowedRpcMethod = (typeof ALLOWED_RPC_METHODS)[number];

/**
 * How a host-run Canton wallet connection ended (`xochi:canton-connect`).
 * `connected`: the host verified a party and shares it as `xochi:canton-party`.
 * The rest leave the frame without a party: the user `declined`, the wallet is
 * `locked` or has no Canton account, it is on another `network`, it has no
 * single allocated `party`, the wallet `changed` mid-read, it is `unavailable`
 * (not installed or unreachable), or the read `failed` otherwise.
 */
export const CANTON_CONNECT_RESULTS = [
  "connected",
  "declined",
  "locked",
  "network",
  "party",
  "changed",
  "unavailable",
  "failed",
] as const;

export type CantonConnectResult = (typeof CANTON_CONNECT_RESULTS)[number];

export function isCantonConnectResult(value: unknown): value is CantonConnectResult {
  return CANTON_CONNECT_RESULTS.some((result) => result === value);
}

/** How long the frame waits for the host's Canton wallet, prompt included. */
export const CANTON_CONNECT_TIMEOUT_MS = 180_000;

/** Largest inbound message accepted, as the length of its JSON text. */
export const MAX_MESSAGE_LENGTH = 128 * 1024;

/** Most wallet requests in flight at once from one frame. */
export const MAX_PENDING_RPC = 16;

/** Largest height (CSS px) a resize may set. */
export const MAX_FRAME_HEIGHT = 10_000;

/** Longest request id and error message accepted or forwarded. */
export const MAX_ID_LENGTH = 128;

/**
 * A trade reference as the frame mints it: `tr_` and 128 random bits in
 * lowercase hex, fresh per trade and the same on every event of that trade.
 * Opaque by design: it is not the Worker's intent id and means nothing to the
 * API, so the events alone let a host correlate a trade but not look it up.
 * It does not hide the intent id from a host that supplies the wallet
 * provider: the frame forwards `eth_signTypedData_v4` to that provider, and
 * the signed `XochiIntent` carries `intentId`.
 */
export const TRADE_REF_PATTERN = /^tr_[0-9a-f]{32}$/;
export const MAX_ERROR_MESSAGE_LENGTH = 1_000;

/** The EIP-1193 / EIP-1474 error codes the bridge produces itself. */
export const RPC_ERROR = {
  /** EIP-1193: the method is not on the allowlist. */
  unsupportedMethod: 4200,
  /** EIP-1193: no host wallet is attached. */
  disconnected: 4900,
  /** EIP-1474: malformed or oversized request. */
  invalidRequest: -32600,
  /** EIP-1474: `params` is neither an array nor an object. */
  invalidParams: -32602,
  /** EIP-1474: the provider failed without a usable error, or the answer could not be sent. */
  internal: -32603,
  /** EIP-1474: too many requests in flight. */
  limitExceeded: -32005,
} as const;

/** A JSON-RPC request id: a non-empty string or a safe integer. */
export type RpcId = string | number;

/** Which surface owns persistent wallet and account UI. */
export type WalletUi = "widget" | "host";

export interface RpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

/**
 * Ramp/1 public vocabulary, kept dependency-free. Mirrors `@xochi/client`'s ramp/1
 * `RampLegStateSchema` / `RampErrorCodeSchema`; the test comparing them returns
 * with the client contract (xochi-sdk#228).
 */
export type RampDirection = "onramp" | "offramp";
export type RampLegName = "peer" | "xochi";
export const RAMP_LEG_STATES = [
  "not_started",
  "quoted",
  "approval_required",
  "action_required",
  "processing",
  "completed",
  "failed",
  "in_doubt",
  "refunded",
  "skipped",
] as const;
export type RampLegState = (typeof RAMP_LEG_STATES)[number];
/** Only normalized ramp/1 errors cross the bridge, never provider text. */
export const RAMP_RECOVERY_CODES = [
  "invalid_request",
  "capabilities_unavailable",
  "capability_unavailable",
  "quote_expired",
  "quote_changed",
  "approval_rejected",
  "provider_declined",
  "provider_timeout",
  "proof_failed",
  "peer_in_doubt",
  "xochi_in_doubt",
  "route_failed",
  "session_conflict",
  "unsupported_version",
  "internal",
] as const;
export const RAMP_REF_PATTERN = /^ramp_[0-9a-f]{32}$(?![\s\S])/;
export type RampWidgetEvent =
  | { readonly name: "ramp:started"; readonly rampRef: string; readonly direction: RampDirection }
  | {
      readonly name: "ramp:status";
      readonly rampRef: string;
      readonly peer: RampLegState;
      readonly xochi?: RampLegState;
    }
  | {
      readonly name: "ramp:terminal";
      readonly rampRef: string;
      readonly peer: RampLegState;
      readonly xochi?: RampLegState;
      /**
       * `cancelled`: the user cancelled the order (its `peer` is `failed`, and no
       * failure report follows). Absent for every other ending.
       */
      readonly outcome?: "cancelled";
    }
  | {
      readonly name: "ramp:recovery-required";
      readonly rampRef: string;
      readonly leg: RampLegName;
      readonly code: string;
    };

/** Public lifecycle events carried by the existing xochi:event channel. */
export type XochiWidgetEvent =
  | RampWidgetEvent
  /** A swap attempt requested its first quote. */
  | { name: "trade:started"; tradeRef: string }
  /** The swap attempt received its first usable quote. */
  | { name: "trade:quoted"; tradeRef: string }
  /** The quoted swap received its final wallet signature for execution. */
  | { name: "trade:signed"; tradeRef: string }
  /** The trade was signed and accepted by the API. */
  | { name: "trade:submitted"; tradeRef: string }
  /** The trade settled. */
  | { name: "trade:completed"; tradeRef: string }
  /** The trade failed or was refunded. */
  | { name: "trade:failed"; tradeRef: string; error: string }
  /** A coded flow failure or dead end; only to a host that set `failureEvents` (diag.ts). */
  | DiagFailureEvent;

export type XochiWidgetEventName = XochiWidgetEvent["name"];

/** Messages the frame sends to the host. */
export type FrameMessage =
  | { type: typeof MESSAGE.ready; protocolVersion: typeof WIDGET_PROTOCOL_VERSION }
  | {
      type: typeof MESSAGE.providerAck;
      protocolVersion: typeof WIDGET_PROTOCOL_VERSION;
      handshakeId: number;
      walletUi: WalletUi;
      cantonRecipients?: true;
      cantonConnect?: true;
      /** The frame uses the host's Peer extension (`xochi:peer`). */
      peerExtension?: true;
      navigation?: true;
      /** The frame reads `room` on `xochi:viewport` (the host offered it). */
      viewportRoom?: true;
    }
  | {
      type: typeof MESSAGE.rpc;
      id: RpcId;
      method: string;
      params?: readonly unknown[] | Record<string, unknown>;
    }
  | { type: typeof MESSAGE.cantonVerify; id: number; generation: number; handshakeId: number }
  | { type: typeof MESSAGE.cantonConnect; id: number; handshakeId: number }
  | {
      type: typeof MESSAGE.peer;
      id: number;
      handshakeId: number;
      method: PeerExtensionMethod;
      params?: Record<string, unknown>;
    }
  | { type: typeof MESSAGE.navigationChange; handshakeId: number; navigation: TradeNavigation }
  | { type: typeof MESSAGE.connectRequest }
  | { type: typeof MESSAGE.resize; height: number }
  | { type: typeof MESSAGE.event; event: XochiWidgetEvent };

/** Messages the host sends to the frame. */
export type HostMessage =
  | {
      type: typeof MESSAGE.provider;
      protocolVersion: typeof WIDGET_PROTOCOL_VERSION;
      /** Host-generated handshake generation; the frame echoes it in its acknowledgement. */
      handshakeId: number;
      available: boolean;
      /**
       * The host's `autoConnect` option. False (the default): the frame offers
       * the host wallet as an option and connects only on the user's click.
       * True: the frame connects it on load.
       */
      autoConnect: boolean;
      /** Which surface owns persistent wallet and account UI. */
      walletUi: WalletUi;
      cantonRecipients?: true;
      /** Display only. Never used to authorize a wallet or select a transport. */
      mobileMetaMask?: true;
      /** The host can connect its Canton wallet for the frame (`xochi:canton-connect`). */
      cantonConnect?: true;
      /** The host lends its Peer extension (`xochi:peer`). */
      peerExtension?: true;
      navigation?: true;
      /** The host's `failureEvents` option: the frame may post `diag:failure` events. */
      failureEvents?: true;
      /** The host's `viewport` option: it can report `room` on `xochi:viewport`. */
      viewportRoom?: true;
    }
  | {
      type: typeof MESSAGE.cantonParty;
      party: string | null;
      generation: number;
      handshakeId: number;
    }
  | { type: typeof MESSAGE.navigation; handshakeId: number; navigation: TradeNavigation }
  | { type: typeof MESSAGE.peerMetadata; handshakeId: number; message: PeerMetadata }
  | { type: typeof MESSAGE.theme; theme: EmbedTheme }
  | { type: typeof MESSAGE.preferences; preferences: Preferences }
  | {
      type: typeof MESSAGE.viewport;
      handshakeId: number;
      top: number;
      bottom: number;
      /**
       * The visible space below the frame, px: only once the frame
       * acknowledged `viewportRoom`; an older frame never receives it.
       */
      room?: number;
    }
  | { type: typeof MESSAGE.rpcResult; id: RpcId; result: unknown }
  | { type: typeof MESSAGE.rpcResult; id: RpcId; error: RpcErrorObject }
  | { type: typeof MESSAGE.providerEvent; event: "accountsChanged"; data: string[] }
  | { type: typeof MESSAGE.providerEvent; event: "chainChanged"; data: string }
  | { type: typeof MESSAGE.providerEvent; event: "disconnect"; data: RpcErrorObject };
