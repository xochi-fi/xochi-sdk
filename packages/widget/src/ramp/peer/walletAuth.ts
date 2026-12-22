/**
 * Peer's wallet-signed API requests, per
 * https://docs.peer.xyz/developer/server-side-integration ("Auth headers").
 *
 * Each request carries `X-Peer-Wallet-Address`, `X-Peer-Wallet-Expires` and
 * `X-Peer-Wallet-Signature`: an EIP-191 `personal_sign` of a seven-line message
 * binding the audience, wallet, method, exact target, body SHA-256 and expiry.
 * Peer accepts each signature once and at most 300 s ahead, so every request
 * (retries included) is signed anew: there is no session to reuse. Callers keep
 * prompts down by making as few authenticated requests as possible.
 *
 * No `Authorization` header is ever sent (a Bearer token selects Peer's browser
 * login instead). Smart-contract wallets are not supported by Peer.
 */
import type { Hex } from "viem";
import type { PeerDiscoveryOptions } from "./types.js";

type Environment = NonNullable<PeerDiscoveryOptions["environment"]>;

/** Only production's audience is documented; other environments fail closed. */
const AUDIENCES: Partial<Record<Environment, string>> = { production: "peer-prod" };
/** The docs' example: inside Peer's 300 s ceiling with room for clock skew. */
export const PEER_WALLET_EXPIRY_S = 240;

export function peerWalletAudience(environment: Environment): string | undefined {
  return AUDIENCES[environment];
}

/** A bounded Peer refusal: the HTTP status and Peer's `errorCode`, never its message. */
export class PeerApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
  ) {
    super(code ?? `peer_http_${status}`);
  }
}

export function peerWalletMessage(input: {
  audience: string;
  wallet: string;
  method: "GET" | "POST";
  target: string;
  bodySha256: string;
  expires: string;
}): string {
  return [
    "Peer API request v1",
    `Audience: ${input.audience}`,
    `Wallet: ${input.wallet.toLowerCase()}`,
    `Method: ${input.method}`,
    `Target: ${input.target}`,
    `Body SHA-256: ${input.bodySha256}`,
    `Expires: ${input.expires}`,
  ].join("\n");
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;

type PeerWalletRequest = {
  baseUrl: string;
  audience: string;
  address: string;
  signMessage(message: string): Promise<Hex>;
  method: "GET" | "POST";
  /** Path plus query string, exactly as sent. */
  target: string;
  payload?: unknown;
  now?: () => number;
  timeoutMs?: number;
};

/**
 * Sign one request (one wallet prompt) and return a sender for it. Each send
 * repeats the same signed request until its expiry, with no new prompt. The body
 * is serialized once, and that exact string is both hashed and sent. A send
 * resolves with Peer's parsed JSON; a non-2xx response rejects with a bounded
 * `PeerApiError`.
 */
export async function peerWalletSign(input: PeerWalletRequest): Promise<() => Promise<unknown>> {
  const body = input.payload === undefined ? "" : JSON.stringify(input.payload);
  const expires = String(Math.floor((input.now ?? Date.now)() / 1000) + PEER_WALLET_EXPIRY_S);
  const signature = await input.signMessage(
    peerWalletMessage({
      audience: input.audience,
      wallet: input.address,
      method: input.method,
      target: input.target,
      bodySha256: await sha256Hex(body),
      expires,
    }),
  );
  return async () => {
    const response = await fetch(`${input.baseUrl}${input.target}`, {
      method: input.method,
      headers: {
        "X-Peer-Wallet-Address": input.address,
        "X-Peer-Wallet-Expires": expires,
        "X-Peer-Wallet-Signature": signature,
        ...(input.payload === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(input.payload === undefined ? {} : { body }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 10_000),
    });
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      json = undefined;
    }
    if (!response.ok) {
      const code = (json as { errorCode?: unknown } | undefined)?.errorCode;
      throw new PeerApiError(
        response.status,
        typeof code === "string" && ERROR_CODE.test(code) ? code : undefined,
      );
    }
    return json;
  };
}

/** One wallet-signed request, sent once: one wallet prompt. */
export async function peerWalletFetch(input: PeerWalletRequest): Promise<unknown> {
  return (await peerWalletSign(input))();
}

/**
 * The fields of curator's `/v3/sign` response the widget reads (the SDK's
 * `SignIntentV3ResponseObject`, kept local so published declarations name no
 * Peer SDK type).
 */
export interface PeerSignedIntent {
  offchainId?: string | null;
  signedIntent: Hex;
  signatureExpiration?: string | number;
  referralFees?: readonly unknown[];
  /** The intent Peer signed; `signalIntent` must carry these values. */
  intentData?: {
    signatureExpiration?: string | number;
    payerCommitment?: string;
    /** Peer's service fee (split with any referrer), each `fee` an 18-decimal fraction. */
    referralFees?: readonly unknown[];
    /** Unsigned integers; Peer may send a JSON number. */
    amount?: string | number;
    conversionRate?: string | number;
    depositId?: string | number;
    recipientAddress?: string;
  };
}

/** What a wallet-signed request needs: one signature per call. */
export interface PeerWalletSigner {
  baseUrl: string;
  audience: string;
  address: string;
  signMessage(message: string): Promise<Hex>;
  now?: () => number;
}

/** `POST /v3/sign` with wallet-signature auth; `apiSignIntentV3Raw`'s request and result shape. */
export async function peerSignIntentV3(
  request: Readonly<Record<string, unknown>>,
  signer: PeerWalletSigner,
): Promise<PeerSignedIntent> {
  const json = (await peerWalletFetch({
    ...signer,
    method: "POST",
    target: "/v3/sign",
    payload: request,
  })) as { responseObject?: PeerSignedIntent } | undefined;
  if (!json?.responseObject) throw new PeerApiError(200, undefined);
  return json.responseObject;
}

/**
 * Enroll the signing wallet's payment account: the attestation service's signed
 * identity output, submitted unchanged (`POST /v3/identity`). One signature.
 */
export async function peerEnrollIdentity(
  identityAttestation: unknown,
  signer: PeerWalletSigner,
): Promise<void> {
  await peerWalletFetch({
    ...signer,
    method: "POST",
    target: "/v3/identity",
    payload: { identityAttestation },
  });
}
