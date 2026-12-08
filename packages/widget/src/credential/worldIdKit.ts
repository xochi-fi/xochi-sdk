/**
 * The widget's seam onto World ID's IDKit (World ID 4.0, `@worldcoin/idkit-core`
 * 4.x). The real launcher loads IDKit only when a holder connects World ID
 * (a dynamic import, so a deploy without World ID never fetches it) and runs
 * `IDKit.request({ app_id, action, rp_context, allow_legacy_proofs: true,
 * environment }).preset(orbLegacy({ signal: holder }))`: an Orb-verified
 * human (World ID 3.0 proofs, the only kind the issuer takes), bound to the
 * wallet by its signal.
 *
 * The Trust picker takes any `IdkitLauncher`, so tests drive the flow with a
 * double that implements the same contract.
 */

import type { Address } from "viem";

import type { RpContextResponse } from "./request.js";

/** One poll of an IDKit request, as IDKit reports it. */
export interface IdkitPoll {
  type: "waiting_for_connection" | "awaiting_confirmation" | "confirmed" | "failed";
  /** The IDKit result, on `confirmed`; sent to the issuer unchanged. */
  result?: unknown;
  /** IDKit's error code (`IDKitErrorCodes`), on `failed`. */
  error?: string;
}

/** A started IDKit request: the link World App opens, and its status. */
export interface IdkitSession {
  /** Shown as a QR code and a link; empty inside World App (native transport). */
  readonly connectorURI: string;
  poll(signal: AbortSignal): Promise<IdkitPoll>;
}

export interface IdkitLaunch {
  appId: string;
  action: string;
  environment: "production" | "staging";
  rpContext: RpContextResponse["rp_context"];
  /** The holder: the proof's signal, as lowercase hex (the issuer hashes its 20 bytes). */
  holder: Address;
}

export type IdkitLauncher = (launch: IdkitLaunch) => Promise<IdkitSession>;

/** Each poll's own timeout; the request itself expires with its RP context. */
const POLL_TIMEOUT_MS = 30_000;

/** IDKit itself, loaded on first use. */
export const launchIdkit: IdkitLauncher = async (launch) => {
  const { IDKit, orbLegacy } = await import("@worldcoin/idkit-core");
  const request = await IDKit.request({
    app_id: launch.appId as `app_${string}`,
    action: launch.action,
    rp_context: launch.rpContext,
    allow_legacy_proofs: true,
    environment: launch.environment,
  }).preset(orbLegacy({ signal: launch.holder.toLowerCase() }));
  return {
    connectorURI: request.connectorURI,
    poll: async (signal) => {
      const status = await request.pollOnce({ signal, timeout: POLL_TIMEOUT_MS });
      return { type: status.type, result: status.result, error: status.error };
    },
  };
};
