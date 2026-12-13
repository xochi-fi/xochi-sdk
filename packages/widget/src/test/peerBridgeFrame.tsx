/**
 * The frame side of `peerBridge.browser.test.tsx`: the real frame bridge
 * (`startHostBridge`, first party only for the served `window.firstParty`) and Buy over the
 * deterministic buyer port (`buyerPort.ts`), whose extension is the host's
 * when it lent one and this frame's own (`@zkp2p/sdk`) otherwise. Never shipped.
 */

import { useMemo } from "react";
import { createRoot } from "react-dom/client";
import type { PeerMetadataMessage } from "@zkp2p/sdk";
import type { HostPeerExtension } from "@xochi/widget-lib";
import { hostBridge, startHostBridge } from "../lib/hostBridge.js";
import { BuyOnramp } from "../ramp/peer/BuyOnramp.js";
import { peerBuyerExtension, useHostPeerExtension } from "../ramp/peer/runtime.js";
import { buyerHarness } from "./buyerPort.js";

declare global {
  interface Window {
    firstParty?: string;
    /** The bridged host extension, for the real-extension check (no user gesture). */
    hostPeer(): HostPeerExtension | null;
    buy: { goodCapture(): PeerMetadataMessage; counts(): { signals: number; fulfills: number } };
  }
}

startHostBridge(undefined, window.firstParty ? [window.firstParty] : []);
const h = await buyerHarness(Date.now());
window.buy = { goodCapture: h.goodCapture, counts: h.counts };
window.hostPeer = () => hostBridge?.peerExtension() ?? null;

function App() {
  const bridged = useHostPeerExtension();
  const runtime = useMemo(
    () => h.createRuntime(undefined, false, undefined, peerBuyerExtension(bridged)),
    [bridged],
  );
  return (
    <main className="launch-screen launch-screen--full">
      <BuyOnramp intent={h.intent} offer={h.offer} runtime={runtime} />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
