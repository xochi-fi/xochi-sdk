/**
 * Local visual evidence harness for the account mark: Candidate D's wallet
 * overview (Activity) for any address, read-only, against Ethereum mainnet.
 * `?address=0x...` picks the account (default vitalik.eth's); `?rpc=` the
 * mainnet endpoint. wagmi's `mock` connector reports the address as connected;
 * it cannot sign. Name, avatar and balance lookups are live.
 *
 *   npx vite --port 5179  ->  /preview-account.html?address=0x...
 */
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, type Address } from "viem";
import { mainnet } from "viem/chains";
import { connect } from "@wagmi/core";
import { createConfig, WagmiProvider } from "wagmi";
import { mock } from "wagmi/connectors";

import { AccountOverview } from "../components/AccountOverview.js";
import { ToastProvider } from "../components/Toast.js";
import { applyLook } from "../look.js";
import "../index.css";

const params = new URLSearchParams(location.search);
const address = (params.get("address") ?? "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045") as Address;
const rpc = params.get("rpc") ?? "https://ethereum-rpc.publicnode.com";
document.documentElement.dataset.theme = params.get("theme") ?? "dark";
applyLook("candidate-d");

const config = createConfig({
  chains: [mainnet],
  connectors: [mock({ accounts: [address] })],
  transports: { [mainnet.id]: http(rpc) },
});

// After the provider has hydrated its store, which would otherwise reset it.
function Connect() {
  useEffect(() => {
    connect(config, { connector: config.connectors[0]! }).catch((error: unknown) =>
      console.error("Preview connect failed.", error),
    );
  }, []);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <Connect />
          <main className="launch-screen launch-screen--full">
            <section className="launch-txlog">
              <AccountOverview
                history={null}
                historyCount={0}
                historyLoading={false}
                onRefreshHistory={() => {}}
                onSelectToken={() => {}}
                onShowStealth={() => {}}
                stealthScanned={false}
              />
            </section>
          </main>
        </ToastProvider>
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
);
