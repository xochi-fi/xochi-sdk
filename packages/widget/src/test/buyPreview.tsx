/**
 * Local visual evidence harness for Trade/Buy. Discovery reads the recorded
 * Peer response re-dated to now; the buyer driver is in memory. `?guest` shows
 * Candidate D's unchecked catalog stack, and `?enroll` makes Peer's intent
 * signing require payment-account enrollment (curator 403
 * `intent_identity_required`). No network, wallet or extension.
 */
import { createRoot } from "react-dom/client";
import type { PeerExtensionSdk } from "@zkp2p/sdk";
import type { RampPreview } from "@xochi/client";
import recorded from "../ramp/peer/fixtures/usd-best-by-platform.json";
import { RampRails } from "../ramp/availability/RampRails.js";
import {
  RampDiscoveryContext,
  type RampDiscoveryPort,
} from "../ramp/availability/useRampDiscovery.js";
import { BuyOnramp } from "../ramp/peer/BuyOnramp.js";
import { fetchPeerCapabilities, peerConfiguration } from "../ramp/peer/discovery.js";
import { digest } from "../ramp/peer/normalization.js";
import { createPeerOnrampProvider, PeerIdentityRequired } from "../ramp/peer/onramp.js";
import { configureWidget } from "../config.js";
import { applyLook } from "../look.js";
import "../index.css";

const ACCOUNT = "0x109100000000000000000000000000000000b4c8";
const LIFETIME_MS = 20_000;
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = "dark";
if (params.has("guest")) {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    look: "candidate-d",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
  applyLook("candidate-d");
}

function reads() {
  const raw = structuredClone(recorded);
  raw.responseObject.quoteExpiresAt = new Date(Date.now() + LIFETIME_MS).toISOString();
  for (const row of raw.responseObject.platformQuotes) {
    if (row.bestQuote) row.bestQuote.intent.toAddress = ACCOUNT;
  }
  return { bestByPlatform: async () => raw, quote: async () => raw };
}

const port: RampDiscoveryPort = {
  discover: (intent, user) => fetchPeerCapabilities(intent, { user, reads: reads() }),
  settlement: () => peerConfiguration().settlement,
  now: Date.now,
  debounceMs: 0,
};

const extension: PeerExtensionSdk = {
  requestConnection: async () => true,
  checkConnectionStatus: async () => "connected",
  getVersion: async () => "0.7.6",
  getState: async () => "ready",
  isAvailable: () => true,
  openInstallPage() {},
  authenticate() {},
  onMetadataMessage: () => () => {},
};

const runtime = createPeerOnrampProvider({
  extension,
  desktop: true,
  reads: reads(),
  driver: {
    async quote(intent, offer) {
      const result = await fetchPeerCapabilities(intent, { reads: reads() });
      const economics = result.estimates.find((row) => row.offerId === offer.offer_id)!;
      const preview: RampPreview = {
        contract_version: "ramp/1",
        kind: "preview",
        operation_id: crypto.randomUUID(),
        quote_id: crypto.randomUUID(),
        offer_id: offer.offer_id,
        capability_revision: offer.capability_revision,
        request_digest: digest(intent),
        pay: economics.pay,
        receive: economics.receive,
        fees: [...economics.fees],
        expires_at: new Date(Date.now() + LIFETIME_MS).toISOString(),
        leg_order: ["peer"],
        disclosures: offer.disclosures,
      };
      return {
        preview,
        paymentRecipient: "",
        async signal() {
          if (params.has("enroll")) throw new PeerIdentityRequired();
          return new Promise<never>(() => {});
        },
      };
    },
    async enroll() {},
    async fulfill() {},
    async status() {
      return "pending";
    },
  },
});

function Preview() {
  return (
    <main style={{ maxWidth: 560, margin: "auto", padding: 16 }}>
      <RampDiscoveryContext value={port}>
        <RampRails
          direction="onramp"
          account={params.has("guest") ? undefined : ACCOUNT}
          active
          draft={{ amount: "25", currency: "USD", rail: "revolut" }}
          onConnectRequest={params.has("guest") ? () => undefined : undefined}
          renderSelected={(intent, offer, lock) => (
            <BuyOnramp
              key={offer.capability_revision}
              intent={intent}
              offer={offer}
              runtime={runtime}
              connected={ACCOUNT}
              onSubmit={() => lock()}
              onReset={() => lock(false)}
            />
          )}
        />
      </RampDiscoveryContext>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);
