import { EventEmitter } from "node:events";
import type { WalletDetailsParams } from "@rainbow-me/rainbowkit";
import { act } from "@testing-library/react";
import { vi } from "vitest";
import { createConnector } from "wagmi";
import { mock, walletConnect } from "wagmi/connectors";
import { makeTestConfig, TEST_ACCOUNT } from "../pages/trade/harness.js";

// RainbowKit reuses one wagmi factory for several wallet rows. Exercise that
// exact display_uri forwarding logic, replacing only the underlying provider.
export function pairingConfig() {
  const requests: PromiseWithResolvers<void>[] = [];
  const connect = vi.fn(() => {
    const request = Promise.withResolvers<void>();
    requests.push(request);
    return request.promise;
  });
  const provider = Object.assign(new EventEmitter(), {
    connect,
    chainId: 1,
    accounts: [] as string[],
    enable: async () => [TEST_ACCOUNT],
  });
  const shared = walletConnect({ projectId: "offline", showQrModal: false });
  const mobile = [vi.fn((uri: string) => uri), vi.fn(() => "#rainbow"), vi.fn(() => "#ledger")];
  const details = (index: number, id: string, name: string) => ({
    id,
    name,
    index,
    groupIndex: 0,
    groupName: "Recommended",
    iconBackground: "#fff",
    iconUrl: "data:image/svg+xml,<svg/>",
    isRainbowKitConnector: true,
  });
  const row = (index: number, id: string, name: string) =>
    createConnector((options) => ({
      ...shared(options),
      getProvider: async () => provider,
      rkDetails: {
        ...details(index, id, name),
        qrCode: { getUri: (uri) => uri },
        mobile: { getUri: mobile[index] },
      } satisfies WalletDetailsParams["rkDetails"],
    }));
  // Coinbase goes straight to its connector. MetaMask mobile has its own
  // provider and URI emitter, independent of the shared WalletConnect one.
  const native = (index: number, id: string, name: string) => {
    const direct = mock({ accounts: [TEST_ACCOUNT] });
    const events = new EventEmitter();
    const connect = vi.fn(() => new Promise<never>(() => {}));
    const getChainId = vi.fn(async () => 1);
    const connector = createConnector((options) => ({
      ...direct(options),
      id,
      name,
      type: id,
      connect,
      getChainId,
      getProvider: async () => events,
      rkDetails: {
        ...details(index, id, name),
        shortName: id === "coinbase" ? "Coinbase" : undefined,
        mobile: id === "metaMask" ? { getUri: (uri) => uri } : undefined,
      } satisfies WalletDetailsParams["rkDetails"],
    }));
    return { events, connector, connect, getChainId };
  };
  const coinbase = native(3, "coinbase", "Coinbase Wallet");
  const metamask = native(4, "metaMask", "MetaMask");
  const config = makeTestConfig(
    0n,
    false,
    undefined,
    row(0, "walletConnectQr", "WalletConnect"),
    row(1, "rainbow", "Rainbow"),
    row(2, "ledger", "Ledger"),
    coinbase.connector,
    metamask.connector,
  );
  const display = (data: string) => act(() => void provider.emit("display_uri", data));
  return { config, connect, requests, provider, display, mobile, coinbase, metamask };
}
