/**
 * What Peer needs from the buyer before it can run, in words: what is missing
 * and what to do about it. Checkout shows it before the wallet signs; the
 * payment step shows it as soon as the step opens, before the buyer pays.
 */
import { isPeerMobileWeb } from "./environment.js";
import type { PeerSetupCode } from "./onramp.js";

export const setupCopy: Record<PeerSetupCode, string> = {
  peer_desktop_extension_or_app: "Buy on desktop",
  peer_extension_install: "Peer extension not found. Install or enable it in your browser.",
  peer_extension_unavailable: "Peer extension didn’t answer. Open it once in your browser.",
  peer_extension_connection: "Peer extension not connected. Connect it.",
  peer_extension_update: "Peer extension out of date. Update it in your browser.",
  peer_identity_enrollment: "Verify your account in Peer",
  peer_contract_wallet: "Peer doesn't support smart wallets",
};

/** Mobile web has no extension; a desktop browser without one needs Chrome or Brave. */
export function setupMessage(code: PeerSetupCode): string {
  return code === "peer_desktop_extension_or_app" && !isPeerMobileWeb()
    ? "Use Chrome or Brave"
    : setupCopy[code];
}

/** Setup the buyer can fix in the extension, then check again from the widget. */
export const EXTENSION_SETUP: ReadonlySet<PeerSetupCode> = new Set([
  "peer_extension_install",
  "peer_extension_unavailable",
  "peer_extension_update",
  "peer_extension_connection",
]);
