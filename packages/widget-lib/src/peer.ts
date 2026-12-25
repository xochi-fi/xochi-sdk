/**
 * The Peer extension bridge (`xochi:peer`): a first-party host lends the frame
 * the Peer browser extension, which a cross-origin frame cannot reach itself
 * (the extension injects `window.peer` into the top frame only).
 *
 * The surface is the five calls Buy needs, never a passthrough:
 *
 *   getState            "needs_install" | "needs_connection" | "ready"
 *   getVersion          the extension's version string
 *   requestConnection   the extension's connect prompt; boolean
 *   authenticate        open one buyer-TEE capture (fixed shape, below)
 *   watchMetadata /     receive that capture's result as `xochi:peer:metadata`,
 *   unwatchMetadata     only while it is open, only for its platform
 *
 * Both ends rebuild every value from checked fields (`toPeerAuthenticate`,
 * `toPeerMetadata`). Nothing secret crosses: no wallet key or session token,
 * provider error text, or seller credential capture
 * (`sarCredentialCapture` is dropped). The buyer capture's
 * `encryptedSessionMaterial` is ciphertext for Peer's attestation service,
 * which the frame forwards there; it is the reason the bridge exists.
 */

import { isRecord } from "./internal.js";

/** The calls the frame may make. Anything else is refused with 4200. */
export const PEER_EXTENSION_METHODS = [
  "getState",
  "getVersion",
  "requestConnection",
  "authenticate",
  "watchMetadata",
  "unwatchMetadata",
] as const;
export type PeerExtensionMethod = (typeof PEER_EXTENSION_METHODS)[number];

export function isPeerExtensionMethod(value: unknown): value is PeerExtensionMethod {
  return PEER_EXTENSION_METHODS.some((method) => method === value);
}

export const PEER_EXTENSION_STATES = ["needs_install", "needs_connection", "ready"] as const;
export type PeerExtensionState = (typeof PEER_EXTENSION_STATES)[number];

/** How long the frame waits for a read (`getState`, `getVersion`). */
export const PEER_READ_TIMEOUT_MS = 10_000;
/** How long the host waits for the extension's connect prompt (the frame, a read longer). */
export const PEER_CONNECT_TIMEOUT_MS = 180_000;
/**
 * How long a transfer capture stays open on the host after `authenticate`:
 * the extension's own capture deadline (PeerAuth 0.7.15, 15 minutes), since
 * the buyer signs in to their payment app's website inside it first.
 */
export const PEER_CAPTURE_WINDOW_MS = 900_000;
/** Identity enrollment: the buyer signs in the same way, under the same deadline. */
export const PEER_ENROLL_CAPTURE_WINDOW_MS = PEER_CAPTURE_WINDOW_MS;
/** How long the host waits for a late `peer#initialized` before reading state. */
export const PEER_INIT_WAIT_MS = 1_000;
/** Most `xochi:peer` calls the host runs at once for one frame. */
export const MAX_PEER_IN_FLIGHT = 8;
/** Largest `xochi:peer:metadata` accepted, as the length of its JSON text. */
export const MAX_PEER_METADATA_LENGTH = 1024 * 1024;

/** Peer's attestation service origins; `authenticate` names one of them. */
export const PEER_ATTESTATION_ORIGINS = [
  "https://attestation-service.zkp2p.xyz",
  "https://attestation-service-staging.zkp2p.xyz",
] as const;

const PLATFORM = /^[a-z][a-z0-9_]{0,63}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SHORT = 256;
const MAX_ROWS = 100;
const MAX_PARAMS = 32;

/**
 * The standalone identity action Peer's attestation service documents per rail
 * (docs.peer.xyz, v3 attestation service, identity registration). Zelle's is
 * bank-specific, so it has none here.
 */
const IDENTITY_RAILS = new Set([
  "venmo",
  "paypal",
  "wise",
  "cashapp",
  "alipay",
  "revolut",
  "chime",
  "monzo",
  "xmoney",
]);
export function peerIdentityAction(rail: string): string | undefined {
  return IDENTITY_RAILS.has(rail) ? `register_${rail}` : undefined;
}

/** A buyer-TEE transfer or identity capture. */
export interface PeerAuthenticate {
  platform: string;
  actionType: string;
  captureMode: "buyerTee";
  attestationServiceUrl: string;
  callerAddress: string;
}

export function toPeerAuthenticate(value: unknown): PeerAuthenticate | null {
  if (!isRecord(value) || Object.keys(value).length !== 5) return null;
  const { platform, actionType, captureMode, attestationServiceUrl, callerAddress } = value;
  if (
    typeof platform !== "string" ||
    !PLATFORM.test(platform) ||
    typeof actionType !== "string" ||
    (actionType !== `transfer_${platform}` && actionType !== peerIdentityAction(platform)) ||
    captureMode !== "buyerTee" ||
    !PEER_ATTESTATION_ORIGINS.some((origin) => origin === attestationServiceUrl) ||
    typeof callerAddress !== "string" ||
    !ADDRESS.test(callerAddress)
  )
    return null;
  return {
    platform,
    actionType,
    captureMode,
    attestationServiceUrl: attestationServiceUrl as string,
    callerAddress,
  };
}

export type PeerPaymentParams = Record<string, string | number | boolean>;

/** The fields of a capture result Buy reads; nothing else crosses. */
export interface PeerMetadata {
  platform: string;
  requestId: string;
  expiresAt: number;
  /** Set when the extension reported an error; its text never crosses. */
  errorMessage?: "error";
  metadata: {
    hidden: boolean;
    /**
     * The row's place in the payment app's history as the extension read it,
     * hidden rows included: Peer proves a Revolut payment by this index.
     */
    originalIndex?: number;
    /** The app's own state for the row (Revolut: "COMPLETED", "PENDING"). */
    state?: string;
    currency?: string;
    recipient?: string;
    date?: string;
    amount?: string;
    params?: PeerPaymentParams;
  }[];
  buyerTeeCapture?: { encryptedSessionMaterial: string; params?: PeerPaymentParams[] } | null;
}

function toParams(value: unknown): PeerPaymentParams | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_PARAMS) return null;
  const out: PeerPaymentParams = Object.create(null) as PeerPaymentParams;
  for (const [key, item] of entries) {
    // A key JSON.parse made an own property must not reach a prototype setter.
    if (key.length > SHORT || key === "__proto__") return null;
    if (typeof item === "string") {
      if (item.length > SHORT) return null;
    } else if (typeof item === "number") {
      if (!Number.isFinite(item)) return null;
    } else if (typeof item !== "boolean") return null;
    out[key] = item;
  }
  return out;
}

const shortString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length <= SHORT ? value : undefined;

/** A capture result rebuilt from its checked fields, or null when malformed. */
export function toPeerMetadata(value: unknown): PeerMetadata | null {
  if (!isRecord(value)) return null;
  const { platform, requestId, expiresAt, errorMessage, metadata, buyerTeeCapture } = value;
  if (
    typeof platform !== "string" ||
    !PLATFORM.test(platform) ||
    typeof requestId !== "string" ||
    // An error carries no request (the extension sends ""); a result always does.
    (requestId.length === 0 && (typeof errorMessage !== "string" || errorMessage === "")) ||
    requestId.length > SHORT ||
    typeof expiresAt !== "number" ||
    !Number.isFinite(expiresAt) ||
    !Array.isArray(metadata) ||
    metadata.length > MAX_ROWS
  )
    return null;
  const rows: PeerMetadata["metadata"] = [];
  for (const row of metadata) {
    if (!isRecord(row) || typeof row.hidden !== "boolean") return null;
    // Buy reads visible rows only; other transfers' details stay on the host.
    if (row.hidden) continue;
    const out: PeerMetadata["metadata"][number] = { hidden: row.hidden };
    if (row.originalIndex !== undefined) {
      if (
        typeof row.originalIndex !== "number" ||
        !Number.isSafeInteger(row.originalIndex) ||
        row.originalIndex < 0
      )
        return null;
      out.originalIndex = row.originalIndex;
    }
    for (const key of ["state", "currency", "recipient", "date", "amount"] as const) {
      const text = shortString(row[key]);
      if (text !== undefined) out[key] = text;
    }
    if (row.params !== undefined) {
      const params = toParams(row.params);
      if (params === null) return null;
      out.params = params;
    }
    rows.push(out);
  }
  let capture: PeerMetadata["buyerTeeCapture"];
  if (buyerTeeCapture === null) capture = null;
  else if (buyerTeeCapture !== undefined) {
    if (!isRecord(buyerTeeCapture) || typeof buyerTeeCapture.encryptedSessionMaterial !== "string")
      return null;
    capture = { encryptedSessionMaterial: buyerTeeCapture.encryptedSessionMaterial };
    if (buyerTeeCapture.params !== undefined) {
      if (!Array.isArray(buyerTeeCapture.params) || buyerTeeCapture.params.length > MAX_ROWS)
        return null;
      const params: PeerPaymentParams[] = [];
      for (const item of buyerTeeCapture.params) {
        const checked = toParams(item);
        if (checked === null) return null;
        params.push(checked);
      }
      capture.params = params;
    }
  }
  return {
    platform,
    requestId,
    expiresAt,
    ...(errorMessage === undefined || errorMessage === null || errorMessage === ""
      ? {}
      : { errorMessage: "error" as const }),
    metadata: rows,
    ...(capture === undefined ? {} : { buyerTeeCapture: capture }),
  };
}
