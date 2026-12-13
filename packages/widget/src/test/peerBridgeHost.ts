/**
 * The host side of `peerBridge.browser.test.tsx`: the real `createXochiWidget`,
 * lending the real `createPeerExtensionSdk()` (over the page's mock
 * `window.peer`) when `?bridge=1`. Never shipped.
 */

import { createPeerExtensionSdk } from "@zkp2p/sdk";
import { createXochiWidget } from "@xochi/widget-lib";

const query = new URLSearchParams(window.location.search);
createXochiWidget(document.getElementById("host")!, {
  params: { initialTab: "trade", initialMode: "onramp" },
  origin: query.get("frame")!,
  ...(query.get("bridge") === "1" ? { peerExtension: createPeerExtensionSdk() } : {}),
});
