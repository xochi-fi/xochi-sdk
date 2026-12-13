/**
 * Live, read-only Trade/Buy check against Peer's production API, for a person or
 * Playwright to drive (docs/ramps.md). Nothing runs without `?live`.
 *
 * The wallet is a throwaway local key generated per page load: it holds no funds,
 * so no transaction can be paid for or broadcast, and it is never persisted. No
 * Peer extension is used: `window.peer` is a stub that reports a connected
 * extension and records `authenticate` calls, so checkout reaches Peer's real
 * `/v3/sign` and stops at payment-account enrollment.
 */
import { createRoot } from "react-dom/client";
import { createPublicClient, createWalletClient, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { RampRails } from "../ramp/availability/RampRails.js";
import { BuyOnramp } from "../ramp/peer/BuyOnramp.js";
import "../index.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = "dark";
const authenticateCalls: unknown[] = [];
Object.assign(window, {
  peer: {
    requestConnection: async () => true,
    checkConnectionStatus: async () => "connected",
    getVersion: async () => "0.7.6",
    authenticate: (input: unknown) => authenticateCalls.push(input),
    onMetadataMessage: () => () => {},
  },
  __peerAuthenticateCalls: authenticateCalls,
});

const account = privateKeyToAccount(generatePrivateKey());
const transport = http("https://mainnet.base.org");
const wallet = createWalletClient({ account, chain: base, transport });
const publicClient = createPublicClient({ chain: base, transport });

function Preview() {
  return (
    <main style={{ maxWidth: 560, margin: "auto", padding: 16 }}>
      <RampRails
        direction="onramp"
        account={account.address}
        active
        draft={{
          amount: params.get("amount") ?? "5",
          currency: "USD",
          rail: params.get("rail") ?? "revolut",
        }}
        renderSelected={(intent, offer, lock) => (
          <BuyOnramp
            key={offer.capability_revision}
            intent={intent}
            offer={offer}
            wallet={wallet}
            publicClient={publicClient as never}
            connected={account.address}
            onSubmit={() => lock()}
            onReset={() => lock(false)}
          />
        )}
      />
    </main>
  );
}
if (params.has("live")) createRoot(document.getElementById("root")!).render(<Preview />);
else document.getElementById("root")!.textContent = "Add ?live to call Peer's production API.";
