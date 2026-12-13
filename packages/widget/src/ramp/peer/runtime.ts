import { useMemo, useRef, useSyncExternalStore } from "react";
import {
  createBrowserRampOperationStore,
  createMemoryRampOperationStore,
  createRampClient,
  type RampClient,
  type RampOperationStore,
} from "@xochi/client";
import { createPeerExtensionSdk } from "@zkp2p/sdk";
import type { HostPeerExtension } from "@xochi/widget-lib";
import { hostBridge } from "../../lib/hostBridge.js";
import type { PublicClient, WalletClient } from "viem";
import { createPeerBuyerDriver } from "./buyerDriver.js";
import {
  createPeerOnrampProvider,
  type PeerBuyerExtension,
  type PeerOnrampRuntime,
} from "./onramp.js";
import { deferredRampStore, type DeferredRampStore } from "../recovery/deferredStore.js";
import { purgeUnsubmittedRampRecords } from "../recovery/purge.js";
import { waitForPeerInitialization } from "./environment.js";
import { PEER_ENVIRONMENT } from "../../config.js";

/**
 * S4's store: an operation stays in memory until it is submitted, then lives
 * in browser storage (sanitized snapshots and receipts under `xochi:ramp/1:`).
 * See ramp/recovery/deferredStore.
 */
export function browserRampStore(): DeferredRampStore {
  purgeUnsubmittedRampRecords();
  try {
    if (navigator.locks && window.localStorage)
      return deferredRampStore(
        createBrowserRampOperationStore({
          storage: window.localStorage,
          locks: navigator.locks,
        }),
      );
  } catch {
    /* In-memory summaries are safe when browser storage is disabled. */
  }
  return deferredRampStore(null, createMemoryRampOperationStore());
}

/**
 * The first-party host's Peer extension, lent over the frame bridge
 * (`xochi:peer`), or null: not framed, a host that did not lend it, or one the
 * widget does not trust as first party.
 */
export function useHostPeerExtension(): HostPeerExtension | null {
  return useSyncExternalStore(
    (notify) => hostBridge?.onPeerExtension(notify) ?? (() => {}),
    () => hostBridge?.peerExtension() ?? null,
    () => null,
  );
}

/**
 * Buy's extension port: the host's when it lent one (the host waits for a
 * late injection itself), else this frame's own after a bounded wait.
 */
export function peerBuyerExtension(bridged: HostPeerExtension | null): PeerBuyerExtension {
  if (bridged)
    return {
      getState: () => bridged.getState(),
      getVersion: () => bridged.getVersion(),
      requestConnection: () => bridged.requestConnection(),
      authenticate: (input) => bridged.authenticate(input),
      onMetadataMessage: (callback) => bridged.onMetadataMessage(callback),
      // Install happens in the host's browser; Buy never opens it from the frame.
      openInstallPage() {},
    };
  const extension = createPeerExtensionSdk();
  return {
    ...extension,
    async getState() {
      await waitForPeerInitialization(extension.isAvailable);
      return extension.getState();
    },
  };
}

/** One provider runtime per connected wallet; pinned once an operation is submitted. */
export function usePeerOnrampRuntime(options: {
  supplied?: PeerOnrampRuntime;
  wallet?: WalletClient;
  publicClient?: PublicClient;
}): { runtime?: PeerOnrampRuntime; pin: () => void; bridged: boolean } {
  const { supplied, wallet, publicClient } = options;
  const bridged = useHostPeerExtension();
  const environment = PEER_ENVIRONMENT;
  const pinned = useRef<PeerOnrampRuntime | undefined>(undefined);
  const runtime = useMemo(() => {
    if (pinned.current) return pinned.current;
    if (supplied) return supplied;
    if (!wallet?.account || !publicClient) return;
    try {
      return createPeerOnrampProvider({
        user: wallet.account.address,
        environment,
        extension: peerBuyerExtension(bridged),
        driver: createPeerBuyerDriver({ wallet, publicClient, environment }),
      });
    } catch {
      return;
    }
  }, [supplied, wallet, publicClient, environment, bridged]);
  return {
    runtime,
    bridged: bridged !== null,
    pin: () => {
      pinned.current = runtime;
    },
  };
}

export function useRampClient(
  runtime: PeerOnrampRuntime | undefined,
  store?: RampOperationStore,
): RampClient | undefined {
  return useMemo(
    () =>
      runtime
        ? createRampClient({
            peer: runtime.provider,
            store: store ?? browserRampStore(),
            commandTimeoutMs: 180_000,
          })
        : undefined,
    [runtime, store],
  );
}
