/** Shared lazy loaders so tests can settle the classic all-surfaces frame. */
export const loadAssetsStrip = () => import("../../components/AssetsStrip.js");
export const loadActivityFeed = () => import("../../components/ActivityFeed.js");
export const loadPrivacyPanel = () => import("../../components/PrivacyPanel.js");
export const loadStealthClaims = () => import("../../components/StealthClaims.js");
export const loadSwapPanel = () => import("./SwapPanel.js");
export const loadPaymentAppSend = () => import("../../ramp/offramp/PaymentAppSend.js");
export const loadBuyPanel = () => import("./BuyPanel.js");
export const loadSendPanel = () => import("../send/SendPanel.js");

/** Test-only settling hook; production never calls this eager path. */
export const preloadTradeSurfaces = async (): Promise<void> => {
  await Promise.all([
    loadAssetsStrip(),
    loadActivityFeed(),
    loadPrivacyPanel(),
    loadStealthClaims(),
    loadSwapPanel(),
    loadPaymentAppSend(),
    loadBuyPanel(),
    loadSendPanel(),
  ]);
};
