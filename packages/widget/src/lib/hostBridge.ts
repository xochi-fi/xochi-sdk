import { FIRST_PARTY_HOST_ORIGINS } from "../config.js";
import { watchHostOrigin, type HostOriginWatch } from "./hostOrigin.js";
import { connectToHost, type HostConnection, type HostConnectionOptions } from "@xochi/widget-lib";

/** One iframe owns one bridge. Importing the public package never starts a handshake. */
export let hostBridge: HostConnection | null = null;
let mounted = false;
const origins = new WeakMap<HostConnection, HostOriginWatch>();

export function isFirstPartyHost(bridge: HostConnection): boolean {
  return origins.get(bridge)?.firstParty() === true;
}

/** The first-party host's origin (`HostOriginWatch.firstPartyOrigin`), else null. */
export function firstPartyHostOrigin(bridge: HostConnection): string | null {
  return origins.get(bridge)?.firstPartyOrigin() ?? null;
}

export interface HostBridgeLease {
  readonly bridge: HostConnection | null;
  /** Preserved consumers may restart before React receives the replacement lease. */
  readonly active: boolean;
  stop(): void;
}

export function startHostBridge(
  options?: HostConnectionOptions,
  firstPartyHosts: readonly string[] = FIRST_PARTY_HOST_ORIGINS,
): HostBridgeLease {
  if (mounted) throw new Error("A widget bridge is already mounted in this document.");
  const win = options?.window ?? (typeof window === "undefined" ? undefined : window);
  const originWatch = win && win.parent !== win ? watchHostOrigin(win, firstPartyHosts) : null;
  let bridge: HostConnection | null;
  try {
    bridge = connectToHost({
      navigation: true,
      // Read the visible space below the frame (`useHostResize`).
      viewportRoom: true,
      ...options,
      acceptsCantonPartyFrom: (origin) =>
        firstPartyHosts.includes(origin) && originWatch?.firstParty() === true,
      // Coded failure reports go to first-party hosts only, like Canton recipients.
      acceptsFailureEventsFrom: (origin) =>
        firstPartyHosts.includes(origin) && originWatch?.firstParty() === true,
      // The host's Peer extension serves Buy for first-party hosts only.
      acceptsPeerExtensionFrom: (origin) =>
        firstPartyHosts.includes(origin) && originWatch?.firstParty() === true,
    });
  } catch (error) {
    originWatch?.stop();
    throw error;
  }
  if (bridge && originWatch) origins.set(bridge, originWatch);
  hostBridge = bridge;
  mounted = true;
  let stopped = false;
  return {
    bridge,
    get active() {
      return !stopped;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      originWatch?.stop();
      if (bridge) {
        origins.delete(bridge);
        bridge.destroy();
      }
      hostBridge = null;
      mounted = false;
    },
  };
}
