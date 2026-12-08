/**
 * `@xochi/widget/world-id`: IDKit for the Trust picker's World ID row, kept
 * apart so a consumer that does not turn World ID on never loads, bundles or
 * installs `@worldcoin/idkit-core` (an optional peer, exact 4.6.0). A host
 * that turns it on (staging) installs the peer and passes this launcher:
 *
 *     import { launchIdkit } from "@xochi/widget/world-id";
 *     configureWidget({ ...settings, worldIdLauncher: launchIdkit });
 *
 * The launcher loads IDKit when a holder connects World ID (a dynamic import)
 * and runs `IDKit.request({ app_id, action, rp_context, allow_legacy_proofs:
 * true, environment }).preset(orbLegacy({ signal: holder }))`: an
 * Orb-verified human (World ID 3.0 proofs, the only kind the issuer takes),
 * bound to the wallet by its signal.
 */

import type { IdkitLauncher } from "./credential/worldIdKit.js";

export type {
  IdkitLaunch,
  IdkitLauncher,
  IdkitPoll,
  IdkitSession,
} from "./credential/worldIdKit.js";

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
