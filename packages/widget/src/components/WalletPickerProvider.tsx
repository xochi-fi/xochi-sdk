import { useLayoutEffect, useMemo, type ComponentProps } from "react";
import {
  RainbowKitProvider,
  useConnectModal,
  type WalletDetailsParams,
} from "@rainbow-me/rainbowkit";
import { useConfig, WagmiContext, type Config, type Connector } from "wagmi";
import { pairWallet } from "../lib/walletPairing.js";

type Opening = { open: boolean; request?: AbortController };
type Link = (uri: string) => void;

function OpeningLifetime({ opening }: { opening: Opening }) {
  const { connectModalOpen } = useConnectModal();
  useLayoutEffect(() => {
    if (!connectModalOpen) return;
    opening.open = true;
    return () => {
      opening.open = false;
      opening.request?.abort();
      delete opening.request;
    };
  }, [connectModalOpen, opening]);
  return null;
}

// RainbowKit calls getMobileUri (when present) and connect synchronously
// on the same row. The former asks for a one-shot provider listener and
// the latter starts with getChainId. Revoke the prior link on selection,
// even if the new row has no mobile link or its chain lookup stalls.
function mobileRow(
  connector: Connector & Partial<WalletDetailsParams>,
  opening: Opening,
): Connector {
  if (!connector.rkDetails?.isRainbowKitConnector) return connector;
  const hasLink = Boolean(connector.rkDetails.mobile?.getUri);
  type Request = { signal: AbortSignal; display?: Link };
  const waiting = new WeakMap<Connector, Request>();
  const connected = new WeakSet<Connector>();
  const isPickerRow = (row: Connector) =>
    "isRainbowKitConnector" in row && row.isRainbowKitConnector === true && !connected.has(row);

  const select = (row: Connector): Request => {
    opening.request?.abort();
    opening.request = new AbortController();
    const request = { signal: opening.request.signal };
    waiting.set(row, request);
    return request;
  };

  return {
    ...connector,
    async getChainId(this: Connector) {
      if (!opening.open || !isPickerRow(this)) return connector.getChainId();
      const request = hasLink ? waiting.get(this) : select(this);
      const chainId = await connector.getChainId();
      // Stop before RainbowKit starts a stale wagmi mutation.
      request?.signal.throwIfAborted();
      return chainId;
    },
    getProvider(this: Connector, parameters) {
      if (!hasLink || !opening.open || !isPickerRow(this)) return connector.getProvider(parameters);
      const request = select(this);
      return Promise.resolve({
        once: (event: string, display: Link) => {
          if (event === "display_uri") request.display = display;
        },
      });
    },
    async connect(this: Connector, parameters) {
      if (!isPickerRow(this) || parameters?.isReconnecting) return connector.connect(parameters);
      const request = waiting.get(this);
      waiting.delete(this);
      if (!request || request.signal.aborted || (hasLink && !request.display)) {
        throw new Error("Connection failed. Try again.");
      }
      const connect = () => connector.connect(parameters);
      const result = request.display
        ? await pairWallet(await connector.getProvider(), request.signal, request.display, connect)
        : await connect();
      connected.add(this);
      return result;
    },
  };
}

function mobileConfig(config: Config, opening: Opening): Config {
  let previous: readonly Connector[] | undefined;
  let rows: Connector[];
  // wagmi reads a stable snapshot until discovery replaces the connector list.
  return {
    ...config,
    get state() {
      return config.state;
    },
    get chains() {
      return config.chains;
    },
    get connectors() {
      if (previous !== config.connectors) {
        previous = config.connectors;
        rows = previous.map((connector) => mobileRow(connector, opening));
      }
      return rows;
    },
  };
}

// Preserve RainbowKit's desktop flow, including desktop download links.
// Match its iPad detection even when Safari reports a desktop user agent.
function mobileSheet() {
  return (
    typeof navigator !== "undefined" &&
    (/android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1))
  );
}

export function WalletPickerProvider({
  children,
  ...props
}: ComponentProps<typeof RainbowKitProvider>) {
  const config = useConfig();
  const picker = useMemo(() => {
    if (!mobileSheet()) return null;
    const opening: Opening = { open: false };
    return { opening, config: mobileConfig(config, opening) };
  }, [config]);
  if (!picker) return <RainbowKitProvider {...props}>{children}</RainbowKitProvider>;
  // Only RainbowKit sees the adapted rows. No second wagmi store, discovery,
  // reconnect, or changes to the provider used by Trade and Candidate D.
  return (
    <WagmiContext.Provider value={picker.config}>
      <RainbowKitProvider {...props}>
        <OpeningLifetime opening={picker.opening} />
        <WagmiContext.Provider value={config}>{children}</WagmiContext.Provider>
      </RainbowKitProvider>
    </WagmiContext.Provider>
  );
}
