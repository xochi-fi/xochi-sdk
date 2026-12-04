import { useMemo, useRef } from "react";
import {
  createBrowserRampOperationStore,
  createMemoryRampOperationStore,
  createRampClient,
  type RampClient,
  type RampOperationStore,
} from "@xochi/client";
import { createPeerExtensionSdk } from "@zkp2p/sdk";
import type { PublicClient, WalletClient } from "viem";
import { createPeerBuyerDriver } from "./buyerDriver.js";
import { createPeerOnrampProvider, type PeerOnrampRuntime } from "./onramp.js";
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

/** One provider runtime per connected wallet; pinned once an operation is submitted. */
export function usePeerOnrampRuntime(options: {
  supplied?: PeerOnrampRuntime;
  wallet?: WalletClient;
  publicClient?: PublicClient;
}): { runtime?: PeerOnrampRuntime; pin: () => void } {
  const { supplied, wallet, publicClient } = options;
  const environment = PEER_ENVIRONMENT;
  const pinned = useRef<PeerOnrampRuntime | undefined>(undefined);
  const runtime = useMemo(() => {
    if (pinned.current) return pinned.current;
    if (supplied) return supplied;
    if (!wallet?.account || !publicClient) return;
    try {
      const extension = createPeerExtensionSdk();
      return createPeerOnrampProvider({
        user: wallet.account.address,
        environment,
        extension: {
          ...extension,
          async getState() {
            await waitForPeerInitialization(extension.isAvailable);
            return extension.getState();
          },
        },
        driver: createPeerBuyerDriver({ wallet, publicClient, environment }),
      });
    } catch {
      return;
    }
  }, [supplied, wallet, publicClient, environment]);
  return {
    runtime,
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
