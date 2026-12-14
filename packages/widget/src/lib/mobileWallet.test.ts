import { describe, it, expect } from "vitest";
import {
  isIosUserAgent,
  isMobileUserAgent,
  isInjectedWalletBrowser,
  isSafariUserAgent,
  shouldOfferInAppBrowser,
  signingBrowserToTry,
} from "./mobileWallet.js";

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) DDG/17.0";
const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120";

describe("isMobileUserAgent", () => {
  it("detects a mobile browser (DuckDuckGo on iPhone)", () => {
    expect(isMobileUserAgent(IPHONE_UA)).toBe(true);
  });
  it("is false for desktop", () => {
    expect(isMobileUserAgent(DESKTOP_UA)).toBe(false);
  });
});

describe("isInjectedWalletBrowser", () => {
  it("true inside MetaMask's in-app browser", () => {
    expect(isInjectedWalletBrowser({ ethereum: { isMetaMask: true } })).toBe(true);
  });
  it("true inside Coinbase Wallet's browser", () => {
    expect(isInjectedWalletBrowser({ ethereum: { isCoinbaseWallet: true } })).toBe(true);
  });
  it("false in a plain mobile browser (no injected provider)", () => {
    expect(isInjectedWalletBrowser({})).toBe(false);
  });
});

describe("shouldOfferInAppBrowser", () => {
  it("offers the hint on a mobile browser with no injected wallet", () => {
    expect(shouldOfferInAppBrowser({}, IPHONE_UA)).toBe(true);
  });
  it("does NOT offer inside a wallet's in-app browser", () => {
    expect(shouldOfferInAppBrowser({ ethereum: { isMetaMask: true } }, IPHONE_UA)).toBe(false);
  });
  it("does NOT offer on desktop", () => {
    expect(shouldOfferInAppBrowser({}, DESKTOP_UA)).toBe(false);
  });
});

describe("isSafariUserAgent", () => {
  const SAFARI_IOS =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const CHROME_IOS =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
  const DDG_IOS =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 DuckDuckGo/7 Safari/605.1.15";
  const CHROME_ANDROID =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";

  it("is Safari itself on iOS", () => {
    expect(isSafariUserAgent(SAFARI_IOS)).toBe(true);
  });
  it("is not a browser that only borrows Safari's words", () => {
    expect(isSafariUserAgent(CHROME_IOS)).toBe(false);
    expect(isSafariUserAgent(DDG_IOS)).toBe(false);
    expect(isSafariUserAgent(CHROME_ANDROID)).toBe(false);
  });
  it("tells iOS from Android, for the browser the tip names", () => {
    expect(isIosUserAgent(SAFARI_IOS)).toBe(true);
    expect(isIosUserAgent(CHROME_ANDROID)).toBe(false);
  });
});

describe("signingBrowserToTry", () => {
  const SAFARI_IOS =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const CHROME_IOS =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
  const CHROME_ANDROID =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
  const SAMSUNG_ANDROID =
    "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36";

  it("never names the browser the user is already in", () => {
    expect(signingBrowserToTry(SAFARI_IOS)).toBeNull();
    expect(signingBrowserToTry(CHROME_ANDROID)).toBeNull();
  });
  it("names Safari on iOS and Chrome on Android otherwise", () => {
    expect(signingBrowserToTry(CHROME_IOS)).toBe("Safari");
    expect(signingBrowserToTry(SAMSUNG_ANDROID)).toBe("Chrome");
  });
});
