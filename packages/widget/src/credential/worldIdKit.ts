/**
 * The widget's seam onto World ID's IDKit (World ID 4.0, `@worldcoin/idkit-core`
 * 4.x). The widget itself never imports IDKit: it is an optional peer, and a
 * host that turns World ID on installs it and passes the launcher from
 * `@xochi/widget/world-id` (`src/world-id.ts`) as `worldIdLauncher`. Without
 * one, World ID is not connectable. The Trust picker takes any
 * `IdkitLauncher`, so tests drive the flow with a double that implements the
 * same contract.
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
