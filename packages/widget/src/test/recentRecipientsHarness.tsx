import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { WagmiProvider, createConfig, http } from "wagmi";
import { mainnet } from "wagmi/chains";
import { RecentRecipients } from "../pages/send/RecentRecipients.js";

const root = document.getElementById("root");
if (root === null) throw new Error("missing recents harness root");

const config = createConfig({ chains: [mainnet], transports: { [mainnet.id]: http() } });
createRoot(root).render(
  <WagmiProvider config={config}>
    <QueryClientProvider client={new QueryClient()}>
      <RecentRecipients
        onSelect={(input) => {
          document.title = input;
        }}
      />
    </QueryClientProvider>
  </WagmiProvider>,
);
