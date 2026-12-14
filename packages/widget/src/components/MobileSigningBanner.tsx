/**
 * MobileSigningBanner
 *
 * On some mobile browsers -- DuckDuckGo especially -- aggressive storage
 * partitioning breaks the WalletConnect session, so the sign request never
 * reaches the wallet and a swap can never be signed. Safari works, and Coinbase
 * Wallet is relay-free, so this banner points relay-bound mobile users at a path
 * that actually signs. Shown only on a mobile browser that is not already a wallet
 * in-app browser, only once a signature has failed for a reason other than a
 * decline (`lib/signFailure.ts`), and never in Safari itself (it would point
 * Safari at Safari); one line, dismissible and remembered.
 *
 * (An "Open in MetaMask" one-tap deep link is the nicer fix, but MetaMask's in-app
 * browser currently crashes to a blank page; see the mobile signing issue. Until
 * that is fixed we guide to Safari / Coinbase, which work today.)
 */

import { useState } from "react";
import { STORAGE_KEYS } from "../constants.js";
import { isIosUserAgent, isSafariUserAgent, shouldOfferInAppBrowser } from "../lib/mobileWallet.js";
import { useSignFailed } from "../lib/signFailure.js";
import "../styles/mobile-signing-banner.css";

export function MobileSigningBanner() {
  // Seed synchronously so it does not flash in; never render if dismissed or if we
  // are not on a relay-bound mobile browser other than Safari.
  const [eligible, setEligible] = useState(
    () =>
      typeof window !== "undefined" &&
      shouldOfferInAppBrowser() &&
      !isSafariUserAgent() &&
      localStorage.getItem(STORAGE_KEYS.mobileSigningHintDismissed) !== "1",
  );
  const signFailed = useSignFailed();
  const [copied, setCopied] = useState(false);

  if (!eligible || !signFailed) return null;

  const browser = isIosUserAgent() ? "Safari" : "Chrome";
  const dismiss = (): void => {
    localStorage.setItem(STORAGE_KEYS.mobileSigningHintDismissed, "1");
    setEligible(false);
  };

  const copyLink = (): void => {
    // iOS has no reliable "open in Safari" scheme from another browser, so copy the
    // URL for the user to paste into Safari. Never throw on a clipboard rejection.
    void navigator.clipboard
      ?.writeText(window.location.href)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => setCopied(false));
  };

  return (
    <section className="mobile-signing-banner" role="note" aria-label="Mobile signing tip">
      <p className="mobile-signing-banner__text">{`Signing failed here? Try ${browser}.`}</p>
      <button type="button" className="mobile-signing-banner__copy" onClick={copyLink}>
        {copied ? "Copied" : "Copy link"}
      </button>
      <button
        type="button"
        className="mobile-signing-banner__dismiss"
        onClick={dismiss}
        aria-label="Dismiss"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M6 6l12 12M18 6 6 18"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </section>
  );
}
